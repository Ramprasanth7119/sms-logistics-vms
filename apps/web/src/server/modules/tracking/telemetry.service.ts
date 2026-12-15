import "server-only";
import { GPS_PROVIDERS, type GpsProvider, type WebhookResponse } from "@vms/contracts";
import { allHold, assessPosition, detectFuelChange, distanceToPathKm, haversineKm, holdFor, localHour, motionOf, type NormalizedPosition, numParam, uuidv7 } from "@vms/domain";
import { type DataMode, requestContext, runAsSystem, runUnauthenticated } from "@/server/core/context";
import { sha256Hex } from "@/server/core/crypto";
import { AppError, Errors } from "@/server/core/errors";
import { eventsService } from "@/server/core/events";
import { col, type Doc, sys, tx } from "@/server/core/mongo";
import { alertEngine, displayRegistration, type RuleSet } from "@/server/modules/alerts/alert-engine";
import { matchRefill, tankCapacity } from "@/server/modules/fuel/fuel.service";
import { lockTrip, tripsService } from "@/server/modules/trips/trips.service";
import { ADAPTERS } from "./adapters";
import { keepSegmentDistance } from "./distance";
import { geofenceCovers } from "./geometry";
import { gpsService } from "./gps.service";
import { type LiveEnvelope, liveBus } from "./live-bus.service";

// Port of apps/api/src/modules/tracking/telemetry.service.ts. The BullMQ "telemetry" queue is
// replaced by the telemetry_jobs collection: the webhook stores the batch and starts processing it
// in the background; the "telemetry-queue" job (jobs.ts) retries failed or abandoned batches.

export const TELEMETRY_QUEUE = "telemetry";

export interface TelemetryJob {
  tenantId: string;
  accountId: string;
  provider: GpsProvider;
  receivedAt: string;
  positions: (Omit<NormalizedPosition, "timestamp"> & { timestamp: string })[];
}

const currentMode = (): DataMode => requestContext.get()?.dataMode ?? "live";

/**
 * Receives provider webhooks: authenticates the account by its token, normalizes the body with
 * the provider's adapter, drops unknown devices and queues the positions for the worker.
 */
export class TelemetryIngest {
  async receive(provider: string, token: string | undefined, body: unknown): Promise<WebhookResponse> {
    if (!(GPS_PROVIDERS as readonly string[]).includes(provider)) throw Errors.notFound("GPS provider");
    if (!token) throw Errors.unauthenticated("Send the account token in the X-VMS-Token header.");
    // gps_account_by_token(): the account of an active tenant with this token hash.
    const found = await sys("gps_accounts").findOne({ tokenHash: sha256Hex(token) }, { projection: { _id: 1, tenantId: 1, provider: 1, status: 1 } });
    const tenant = found ? await sys("tenants").findOne({ _id: String(found.tenantId), status: "active" }, { projection: { _id: 1 } }) : null;
    const account = found && tenant ? { id: String(found._id), tenant_id: String(found.tenantId), provider: String(found.provider), status: String(found.status) } : undefined;
    if (!account || account.provider !== provider) throw Errors.unauthenticated("Unknown GPS account token.");
    if (account.status !== "active") throw Errors.forbidden("This GPS account is disabled.");

    const mode = currentMode();
    return runAsSystem(
      account.tenant_id,
      "GPS",
      async () => {
        let positions: NormalizedPosition[];
        try {
          positions = ADAPTERS[provider as GpsProvider].parse(body);
        } catch (err) {
          await tx(() =>
            col("gps_accounts").updateOne({ _id: account.id }, { $set: { lastError: err instanceof AppError ? (err.detail ?? err.title) : "Unreadable body", lastErrorAt: new Date() } }),
          );
          throw err;
        }
        const identifiers = [...new Set(positions.map((p) => p.deviceIdentifier))];
        const known = await tx(async () => {
          const rows = await col("devices").find({ identifier: { $in: identifiers }, kind: "gps", deletedAt: null }, { projection: { identifier: 1 } }).toArray();
          await col("gps_accounts").updateOne({ _id: account.id }, { $set: { lastSeenAt: new Date() } });
          return new Set(rows.map((r) => String(r.identifier)));
        });
        const accepted = positions.filter((p) => known.has(p.deviceIdentifier));
        if (accepted.length) {
          await enqueueTelemetry(
            {
              tenantId: account.tenant_id,
              accountId: account.id,
              provider: provider as GpsProvider,
              receivedAt: new Date().toISOString(),
              positions: accepted.map((p) => ({ ...p, timestamp: p.timestamp.toISOString() })),
            },
            mode,
          );
        }
        return { accepted: accepted.length, rejected: positions.length - accepted.length, unknownDevices: identifiers.filter((i) => !known.has(i)) };
      },
      mode,
    );
  }
}

export const telemetryIngest = new TelemetryIngest();

// ── Queue (port of the BullMQ queue + TelemetryConsumer) ─────────────────────────────────────

/** Old job options: attempts 5, exponential backoff from 1 s; consumer concurrency 4. */
const MAX_ATTEMPTS = 5;
const BACKOFF_MS = 1000;
const CONCURRENCY = 4;
/** A batch claimed this long ago by a process that died is picked up again. */
const STALLED_MS = 5 * 60_000;
/** Failed batches are kept for inspection, like removeOnFail. */
const KEEP_FAILED_MS = 7 * 86_400_000;

const g = globalThis as unknown as { _vmsTelemetryWorkers?: Map<DataMode, number> };
const workers = () => (g._vmsTelemetryWorkers ??= new Map());

const consumerDisabled = () => process.env.TELEMETRY_CONSUMER_DISABLED === "true";

async function enqueueTelemetry(job: TelemetryJob, mode: DataMode): Promise<void> {
  const now = new Date();
  await sys("telemetry_jobs").insertOne({ _id: uuidv7(), name: "positions", ...job, status: "pending", attempts: 0, runAt: now, lockedAt: null, lastError: null, expireAt: null, createdAt: now });
  kickTelemetryQueue(mode);
}

/** Start a background drain of the queue (up to CONCURRENCY per process and data mode). */
export function kickTelemetryQueue(mode: DataMode): void {
  if (consumerDisabled()) return;
  const active = workers().get(mode) ?? 0;
  if (active >= CONCURRENCY) return;
  workers().set(mode, active + 1);
  void runUnauthenticated(() => drainTelemetryQueue(mode), mode)
    .catch((err) => console.error("Telemetry queue drain failed", err))
    .finally(() => workers().set(mode, Math.max(0, (workers().get(mode) ?? 1) - 1)));
}

/** Process queued batches until none is due. Each batch is claimed atomically, so it runs once at a time. */
export async function drainTelemetryQueue(mode: DataMode, deadline = Infinity): Promise<number> {
  if (consumerDisabled()) return 0;
  const queue = await sys("telemetry_jobs").raw();
  let processed = 0;
  for (;;) {
    if (Date.now() >= deadline) return processed; // the rest waits for the next run
    const now = new Date();
    const job = await queue.findOneAndUpdate(
      { $or: [{ status: "pending", runAt: { $lte: now } }, { status: "processing", lockedAt: { $lt: new Date(now.getTime() - STALLED_MS) } }] },
      { $set: { status: "processing", lockedAt: now }, $inc: { attempts: 1 } },
      { sort: { runAt: 1 }, returnDocument: "after" },
    );
    if (!job) return processed;
    processed += 1;
    try {
      await telemetryProcessor.process(
        { tenantId: job.tenantId, accountId: job.accountId, provider: job.provider, receivedAt: job.receivedAt, positions: job.positions },
        mode,
      );
      await queue.deleteOne({ _id: job._id });
    } catch (err) {
      console.error(`Telemetry batch failed (job ${job._id}, attempt ${job.attempts})`, err);
      const message = err instanceof Error ? err.message : String(err);
      await queue.updateOne(
        { _id: job._id },
        job.attempts >= MAX_ATTEMPTS
          ? { $set: { status: "failed", lockedAt: null, lastError: message, expireAt: new Date(Date.now() + KEEP_FAILED_MS) } }
          : { $set: { status: "pending", lockedAt: null, lastError: message, runAt: new Date(Date.now() + BACKOFF_MS * 2 ** (job.attempts - 1)) } },
      );
    }
  }
}

// ── Processor ────────────────────────────────────────────────────────────────────────────────

type StateRow = Doc & {
  vehicleId: string;
  tenantId: string;
  vendorId: string;
  lastAt: Date;
  latitude: number;
  longitude: number;
  speedKph: number | null;
  fuelLevelPct: number | null;
  motion: string;
  motionSince: Date;
  connectivity: string;
  insideGeofences: unknown;
  alertState: unknown;
};
type Inside = Record<string, { enteredAt: string; dwellNotified?: boolean }>;
type Target = { deviceId: string; identifier: string; vehicleId: string; vendorId: string };
type Fence = { id: string; name: string; restricted: boolean; dwell_minutes: number | null; shape: string; centerLat: number; centerLng: number; radiusM: number | null; polygon: unknown };

/** What the alert step remembers between positions (vehicle_states.alert_state). */
interface AlertMemory {
  overspeedSince?: string | null;
  overspeedMax?: number | null;
  overspeedRaised?: boolean;
  lowFuel?: boolean;
  deviationTripId?: string | null;
  custom?: Record<string, { since: string | null; raised?: boolean }>;
}

/** Per-vehicle context for the alert step, loaded once per batch. */
interface AlertContext {
  tenantId: string;
  vendorId: string;
  vehicleId: string;
  vehicle: string;
  timezone: string;
  rules: RuleSet;
  stops: Map<string, { lat: number; lng: number }[]>;
  /** Active geofences that apply to the vehicle's vendor (the ST_Covers candidates), loaded once per batch. */
  fences?: Fence[];
}

const DRIVER_EVENT_LABELS: Record<string, string> = {
  sos: "SOS pressed",
  harsh_braking: "Harsh braking",
  harsh_acceleration: "Harsh acceleration",
  harsh_cornering: "Harsh cornering",
  tamper: "Tracker tampering",
  power_cut: "Tracker power cut",
};

const UNDERWAY = ["dispatched", "running", "arrived", "on_hold"];

/**
 * The telemetry pipeline (specification 07): validate → store → vehicle state → geofence engine →
 * trip engine → live updates. One transaction per vehicle; concurrent batches for the same vehicle
 * conflict on its state document and MongoDB retries the later one, so they apply in order.
 */
export class TelemetryProcessor {
  async process(job: TelemetryJob, mode: DataMode = currentMode()): Promise<{ stored: number; invalid: number; duplicates: number }> {
    return runAsSystem(
      job.tenantId,
      "GPS",
      async () => {
        const positions = job.positions.map((p) => ({ ...p, timestamp: new Date(p.timestamp) })).sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
        const identifiers = [...new Set(positions.map((p) => p.deviceIdentifier))];
        // devices ⋈ device_assignments (open)
        const deviceRows = await col("devices").find({ identifier: { $in: identifiers }, kind: "gps", deletedAt: null }, { projection: { _id: 1, identifier: 1 } }).toArray();
        const assignmentRows = deviceRows.length
          ? await col("device_assignments").find({ deviceId: { $in: deviceRows.map((d) => String(d._id)) }, endsAt: null }, { projection: { deviceId: 1, vehicleId: 1, vendorId: 1 } }).toArray()
          : [];
        const targets: Target[] = assignmentRows.map((a) => ({
          deviceId: String(a.deviceId),
          identifier: String(deviceRows.find((d) => String(d._id) === String(a.deviceId))!.identifier),
          vehicleId: String(a.vehicleId),
          vendorId: String(a.vendorId),
        }));
        const totals = { stored: 0, invalid: 0, duplicates: 0 };
        for (const target of targets) {
          const mine = positions.filter((p) => p.deviceIdentifier === target.identifier);
          // The outbox is rebuilt on every attempt: MongoDB may retry the transaction callback.
          const { result, outbox } = await tx(async () => {
            const outbox: LiveEnvelope[] = [];
            return { result: await this.processVehicle(job, target, mine, outbox), outbox };
          });
          totals.stored += result.stored;
          totals.invalid += result.invalid;
          totals.duplicates += result.duplicates;
          for (const message of outbox) await liveBus.publish(message, mode);
        }
        if (totals.stored) {
          await tx(() => col("gps_accounts").updateOne({ _id: job.accountId }, { $inc: { pointsReceived: totals.stored } }));
        }
        return totals;
      },
      mode,
    );
  }

  private async processVehicle(job: TelemetryJob, target: Target, positions: NormalizedPosition[], outbox: LiveEnvelope[]) {
    const now = new Date();
    const counts = { stored: 0, invalid: 0, duplicates: 0 };
    const existing = (await col("vehicle_states").findOne({ _id: target.vehicleId })) as StateRow | null;
    let state: StateRow | undefined = existing ? { ...existing } : undefined;
    let changed = false;
    const wasOffline = existing && existing.connectivity !== "online";
    const capacity = positions.some((p) => p.fuelLevelPct !== null) ? await tankCapacity(target.vehicleId) : null;
    const vehicle = await col("vehicles").findOne({ _id: target.vehicleId }, { projection: { registrationNumber: 1, tenantId: 1 } });
    const tenant = vehicle ? await sys("tenants").findOne({ _id: String(vehicle.tenantId) }, { projection: { timezone: 1 } }) : null;
    const ctx: AlertContext = {
      tenantId: job.tenantId,
      vendorId: target.vendorId,
      vehicleId: target.vehicleId,
      vehicle: displayRegistration(vehicle?.registrationNumber ?? ""),
      timezone: tenant?.timezone ?? "Asia/Kolkata",
      rules: await alertEngine.rulesFor(job.tenantId, target.vendorId, target.vehicleId),
      stops: new Map(),
    };

    const counted: { latitude: number; longitude: number; timestamp: Date; speedKph: number | null }[] = [];
    for (const p of positions) {
      const previous = state ? { timestamp: state.lastAt, latitude: state.latitude, longitude: state.longitude } : null;
      const verdict = assessPosition(p, previous, now);
      if (!verdict.accept) {
        counts.invalid += 1;
        if (state) Object.assign(state, { lastInvalidAt: now, lastInvalidReason: verdict.reason });
        changed = true;
        continue;
      }
      // INSERT … ON CONFLICT DO NOTHING on (vehicle_id, ts). Checked by reading first: a duplicate-key
      // error would abort the whole MongoDB transaction.
      const pointId = `${target.vehicleId}:${p.timestamp.toISOString()}`;
      const duplicate = await col("telemetry_points").findOne({ _id: pointId }, { projection: { _id: 1 } });
      if (duplicate) {
        counts.duplicates += 1;
        continue;
      }
      await col("telemetry_points").insertOne({
        _id: pointId,
        tenantId: job.tenantId,
        vendorId: target.vendorId,
        vehicleId: target.vehicleId,
        deviceId: target.deviceId,
        ts: p.timestamp,
        receivedAt: new Date(job.receivedAt),
        latitude: p.latitude,
        longitude: p.longitude,
        speedKph: p.speedKph,
        heading: p.heading,
        ignition: p.ignition,
        odometerKm: p.odometerKm === null ? null : p.odometerKm.toFixed(1),
        fuelLevelPct: p.fuelLevelPct,
        provider: job.provider,
        quality: verdict.quality,
      });
      counts.stored += 1;
      if (verdict.quality === "jump" && state) {
        Object.assign(state, { lastInvalidAt: now, lastInvalidReason: "jump" });
        changed = true;
      }
      if (verdict.quality !== "ok") continue;
      counted.push({ latitude: p.latitude, longitude: p.longitude, timestamp: p.timestamp, speedKph: p.speedKph });

      const before = state;
      state = this.nextState(state, p, target, job, now);
      changed = true;
      if (capacity && before) await this.fuelStep(before, p, target, capacity);
      await this.geofenceStep(state, p, target, outbox, ctx);
      await this.tripStep(target.vehicleId, before ?? null, p, outbox, job.tenantId, target.vendorId);
      await this.alertStep(state, p, ctx);
    }
    await keepSegmentDistance(job.tenantId, target.vehicleId, counted);

    if (state && changed) {
      const { _id: _ignored, id: _id2, ...values } = { ...state, updatedAt: now } as StateRow & { id?: unknown };
      await col("vehicle_states").updateOne({ _id: target.vehicleId }, { $set: values }, { upsert: true });
      if (wasOffline && state.connectivity === "online") {
        await eventsService.emit({
          type: "gps.device_online",
          aggregateType: "vehicle",
          aggregateId: target.vehicleId,
          vendorId: target.vendorId,
          payload: { vehicleId: target.vehicleId, offlineSince: existing!.lastAt.toISOString() },
        });
      }
      const [live] = await gpsService.liveItems([target.vehicleId]);
      if (live) outbox.unshift({ tenantId: job.tenantId, vendorId: target.vendorId, message: { type: "position", vehicle: live } });
    }
    return counts;
  }

  private nextState(state: StateRow | undefined, p: NormalizedPosition, target: Target, job: TelemetryJob, now: Date): StateRow {
    const motion = motionOf(p.speedKph, p.ignition);
    return {
      _id: target.vehicleId,
      vehicleId: target.vehicleId,
      tenantId: job.tenantId,
      vendorId: target.vendorId,
      deviceId: target.deviceId,
      provider: job.provider,
      lastAt: p.timestamp,
      receivedAt: now,
      latitude: p.latitude,
      longitude: p.longitude,
      speedKph: p.speedKph,
      heading: p.heading ?? state?.heading ?? null,
      ignition: p.ignition,
      odometerKm: p.odometerKm !== null ? p.odometerKm.toFixed(1) : (state?.odometerKm ?? null),
      fuelLevelPct: p.fuelLevelPct ?? state?.fuelLevelPct ?? null,
      motion,
      motionSince: state && state.motion === motion ? state.motionSince : p.timestamp,
      connectivity: "online",
      insideGeofences: state?.insideGeofences ?? {},
      alertState: state?.alertState ?? {},
      lastInvalidAt: state?.lastInvalidAt ?? null,
      lastInvalidReason: state?.lastInvalidReason ?? null,
      updatedAt: now,
    };
  }

  /**
   * Fuel engine: a large rise in tank level is a refill (matched to a bill when one exists); a
   * sudden fall is an anomaly, flagged as stationary when the vehicle stood still.
   */
  private async fuelStep(before: StateRow, p: NormalizedPosition, target: { vehicleId: string; vendorId: string }, capacity: number): Promise<void> {
    if (p.fuelLevelPct === null || before.fuelLevelPct === null) return;
    const toLitres = (pct: number) => (pct * capacity) / 100;
    const change = detectFuelChange(
      { at: before.lastAt, litres: toLitres(before.fuelLevelPct), speedKph: before.speedKph },
      { at: p.timestamp, litres: toLitres(p.fuelLevelPct), speedKph: p.speedKph },
      capacity,
    );
    if (!change) return;
    const id = uuidv7();
    const tripId = await this.currentTripId(target.vehicleId);
    await col("fuel_events").insertOne({
      id,
      tenantId: before.tenantId,
      vendorId: target.vendorId,
      vehicleId: target.vehicleId,
      tripId,
      type: change.kind,
      detectedAt: p.timestamp,
      litresBefore: toLitres(before.fuelLevelPct).toFixed(1),
      litresAfter: toLitres(p.fuelLevelPct).toFixed(1),
      deltaLitres: (change.kind === "refill" ? change.litres : -change.litres).toFixed(1),
      stationary: change.stationary,
      latitude: p.latitude,
      longitude: p.longitude,
    });
    if (change.kind === "refill") {
      const matched = await matchRefill(target.vehicleId, p.timestamp, change.litres, { eventId: id });
      await eventsService.emit({ type: "fuel.refill", aggregateType: "vehicle", aggregateId: target.vehicleId, vendorId: target.vendorId, payload: { eventId: id, litres: change.litres, transactionId: matched } });
    } else {
      await eventsService.emit({
        type: "fuel.anomaly",
        aggregateType: "vehicle",
        aggregateId: target.vehicleId,
        vendorId: target.vendorId,
        payload: { kind: "drop", eventId: id, litres: change.litres, stationary: change.stationary, tripId },
      });
    }
  }

  /** Enter / exit / dwell / unauthorized entry for the geofences that apply to the vehicle's vendor. */
  private async geofenceStep(state: StateRow, p: NormalizedPosition, target: { vehicleId: string; vendorId: string }, outbox: LiveEnvelope[], ctx: AlertContext): Promise<void> {
    // Was: ST_Covers(area, point) over active geofences of the vendor or tenant-wide.
    ctx.fences ??= (
      await col("geofences")
        .find({ status: "active", deletedAt: null, $or: [{ vendorId: null }, { vendorId: target.vendorId }] }, { projection: { _id: 1, name: 1, restricted: 1, dwellMinutes: 1, shape: 1, centerLat: 1, centerLng: 1, radiusM: 1, polygon: 1 } })
        .toArray()
    ).map((f) => ({
      id: String(f._id),
      name: String(f.name),
      restricted: !!f.restricted,
      dwell_minutes: (f.dwellMinutes as number | null) ?? null,
      shape: String(f.shape),
      centerLat: f.centerLat as number,
      centerLng: f.centerLng as number,
      radiusM: (f.radiusM as number | null) ?? null,
      polygon: f.polygon,
    }));
    const now = ctx.fences.filter((f) => geofenceCovers(f, { lat: p.latitude, lng: p.longitude }));
    const inside: Inside = { ...((state.insideGeofences as Inside) ?? {}) };
    const tripId = await this.currentTripId(target.vehicleId);
    const record = async (geofenceId: string, type: "enter" | "exit" | "dwell" | "unauthorized_entry", durationS: number | null) => {
      await col("geofence_events").insertOne({
        id: uuidv7(),
        tenantId: state.tenantId,
        vendorId: target.vendorId,
        geofenceId,
        vehicleId: target.vehicleId,
        tripId,
        type,
        at: p.timestamp,
        latitude: p.latitude,
        longitude: p.longitude,
        durationS,
      });
      await eventsService.emit({
        type: type === "unauthorized_entry" ? "geofence.unauthorized_entry" : `geofence.${type}`,
        aggregateType: "vehicle",
        aggregateId: target.vehicleId,
        vendorId: target.vendorId,
        payload: { geofenceId, vehicleId: target.vehicleId, tripId, at: p.timestamp.toISOString(), durationS },
      });
      outbox.push({ tenantId: state.tenantId, vendorId: target.vendorId, message: { type: "geofence", vehicleId: target.vehicleId, geofenceId, event: type, at: p.timestamp.toISOString() } });
      await this.geofenceAlert(ctx, p, geofenceId, type, durationS, tripId, now.find((g) => g.id === geofenceId));
    };
    for (const g of now) {
      if (!inside[g.id]) {
        inside[g.id] = { enteredAt: p.timestamp.toISOString() };
        await record(g.id, "enter", null);
        if (g.restricted) await record(g.id, "unauthorized_entry", null);
      } else if (g.dwell_minutes && !inside[g.id]!.dwellNotified) {
        const seconds = Math.round((p.timestamp.getTime() - Date.parse(inside[g.id]!.enteredAt)) / 1000);
        if (seconds >= g.dwell_minutes * 60) {
          inside[g.id]!.dwellNotified = true;
          await record(g.id, "dwell", seconds);
        }
      }
    }
    for (const id of Object.keys(inside)) {
      if (now.some((g) => g.id === id)) continue;
      const seconds = Math.max(0, Math.round((p.timestamp.getTime() - Date.parse(inside[id]!.enteredAt)) / 1000));
      delete inside[id];
      await record(id, "exit", seconds);
    }
    state.insideGeofences = inside;
  }

  /** Geofence alerts: restricted-zone entries (critical), other entries if wanted, exits and dwell. */
  private async geofenceAlert(
    ctx: AlertContext,
    p: NormalizedPosition,
    geofenceId: string,
    type: "enter" | "exit" | "dwell" | "unauthorized_entry",
    durationS: number | null,
    tripId: string | null,
    fence: { name: string; restricted: boolean } | undefined,
  ): Promise<void> {
    const name = fence?.name ?? ((await col("geofences").findOne({ _id: geofenceId }, { projection: { name: 1 } }))?.name as string | undefined) ?? "geofence";
    const key = `${ctx.vehicleId}:${geofenceId}`;
    const base = { key, vendorId: ctx.vendorId, vehicleId: ctx.vehicleId, tripId, at: p.timestamp, latitude: p.latitude, longitude: p.longitude, data: { geofenceId, geofence: name } };
    const entry = ctx.rules.builtIn.geofence_entry;
    const minutes = Math.round((durationS ?? 0) / 60);
    if (type === "unauthorized_entry") {
      await alertEngine.raise(ctx.tenantId, { ...base, type: "geofence_entry", rule: entry, severity: "critical", title: `${ctx.vehicle} entered restricted zone ${name}`, message: `Unauthorized entry into ${name}.` });
    } else if (type === "enter") {
      if (entry.params.restrictedOnly !== true) await alertEngine.raise(ctx.tenantId, { ...base, type: "geofence_entry", rule: entry, title: `${ctx.vehicle} entered ${name}`, message: `Entered geofence ${name}.` });
    } else if (type === "exit") {
      await alertEngine.autoResolve(ctx.tenantId, "geofence_entry", key, `Left ${name}`);
      await alertEngine.autoResolve(ctx.tenantId, "geofence_dwell", key, `Left ${name}`);
      await alertEngine.raise(ctx.tenantId, { ...base, type: "geofence_exit", rule: ctx.rules.builtIn.geofence_exit, title: `${ctx.vehicle} left ${name}`, message: `Left geofence ${name} after ${minutes} min.`, data: { ...base.data, durationS } });
    } else {
      await alertEngine.raise(ctx.tenantId, { ...base, type: "geofence_dwell", rule: ctx.rules.builtIn.geofence_dwell, title: `${ctx.vehicle} waiting at ${name}`, message: `Inside ${name} for ${minutes} min.`, data: { ...base.data, durationS } });
    }
  }

  /**
   * Position-based alerts: overspeed held for the rule's seconds, low fuel, route deviation,
   * tracker events (SOS, harsh driving, tampering) and custom rules. Each raises once per episode
   * and resolves itself when the condition clears.
   */
  private async alertStep(state: StateRow, p: NormalizedPosition, ctx: AlertContext): Promise<void> {
    const memory: AlertMemory = { ...((state.alertState as AlertMemory | null) ?? {}) };
    const { rules, tenantId } = ctx;
    const trip = await col("trips").findOne(
      { vehicleId: ctx.vehicleId, deletedAt: null, status: { $in: UNDERWAY } },
      { projection: { _id: 1, code: 1, status: 1, driverId: 1 } },
    );
    const tripIdOf = trip ? String(trip._id) : null;
    const onTrip = trip ? ` on trip ${trip.code}` : "";
    const base = { vendorId: ctx.vendorId, vehicleId: ctx.vehicleId, driverId: (trip?.driverId as string | null | undefined) ?? null, tripId: tripIdOf, at: p.timestamp, latitude: p.latitude, longitude: p.longitude };

    // Overspeed: above the limit for the whole duration.
    const os = rules.builtIn.overspeed;
    if (os.enabled && p.speedKph !== null) {
      const limit = numParam(os.params, "speedKph", 80);
      const seconds = numParam(os.params, "durationS", 30);
      const h = holdFor(memory.overspeedSince, p.speedKph > limit, p.timestamp, seconds);
      memory.overspeedMax = h.since ? Math.max(memory.overspeedMax ?? 0, p.speedKph) : null;
      if (h.due && !memory.overspeedRaised) {
        const raised = await alertEngine.raise(tenantId, {
          ...base,
          type: "overspeed",
          key: ctx.vehicleId,
          rule: os,
          title: `Overspeed: ${ctx.vehicle} at ${Math.round(memory.overspeedMax ?? p.speedKph)} km/h`,
          message: `Above ${limit} km/h for ${seconds} s or more${onTrip}.`,
          data: { limitKph: limit, maxSpeedKph: memory.overspeedMax },
        });
        memory.overspeedRaised = !!raised;
      } else if (!h.since && memory.overspeedRaised) {
        await alertEngine.autoResolve(tenantId, "overspeed", ctx.vehicleId, "Back under the speed limit");
        memory.overspeedRaised = false;
      }
      memory.overspeedSince = h.since;
    }

    // Low fuel, with a margin before it clears.
    const lf = rules.builtIn.low_fuel;
    if (lf.enabled && p.fuelLevelPct !== null) {
      const pct = numParam(lf.params, "pct", 15);
      if (p.fuelLevelPct < pct && !memory.lowFuel) {
        const raised = await alertEngine.raise(tenantId, { ...base, type: "low_fuel", key: ctx.vehicleId, rule: lf, title: `Low fuel: ${ctx.vehicle} at ${Math.round(p.fuelLevelPct)}%`, message: `Tank below ${pct}%${onTrip}.`, data: { fuelLevelPct: p.fuelLevelPct } });
        memory.lowFuel = !!raised;
      } else if (p.fuelLevelPct > pct + 5 && memory.lowFuel) {
        await alertEngine.autoResolve(tenantId, "low_fuel", ctx.vehicleId, "Refuelled");
        memory.lowFuel = false;
      }
    }

    // Route deviation: distance from the legs between the trip's stops.
    const dev = rules.builtIn.trip_deviation;
    if (dev.enabled && trip?.status === "running") {
      let path = ctx.stops.get(tripIdOf!);
      if (!path) {
        const rows = await col("trip_stops").find({ tripId: tripIdOf }, { sort: { seq: 1 }, projection: { latitude: 1, longitude: 1 } }).toArray();
        path = rows.filter((r) => r.latitude != null && r.longitude != null).map((r) => ({ lat: r.latitude as number, lng: r.longitude as number }));
        ctx.stops.set(tripIdOf!, path);
      }
      const km = numParam(dev.params, "km", 15);
      const off = path.length >= 2 ? distanceToPathKm({ lat: p.latitude, lng: p.longitude }, path) : null;
      if (off !== null && off > km && memory.deviationTripId !== tripIdOf) {
        const raised = await alertEngine.raise(tenantId, { ...base, type: "trip_deviation", key: tripIdOf!, rule: dev, title: `${ctx.vehicle} off route on ${trip.code}`, message: `${off.toFixed(1)} km away from the planned route (limit ${km} km).`, data: { offRouteKm: Math.round(off * 10) / 10 } });
        if (raised) memory.deviationTripId = tripIdOf;
      } else if (off !== null && off < km * 0.6 && memory.deviationTripId === tripIdOf) {
        await alertEngine.autoResolve(tenantId, "trip_deviation", tripIdOf!, "Back on route");
        memory.deviationTripId = null;
      }
    } else if (memory.deviationTripId && tripIdOf !== memory.deviationTripId) {
      await alertEngine.autoResolve(tenantId, "trip_deviation", memory.deviationTripId, "Trip no longer running");
      memory.deviationTripId = null;
    }

    // Tracker events.
    const de = rules.builtIn.driver_event;
    const watched = Array.isArray(de.params.events) ? (de.params.events as string[]) : [];
    if (p.event && de.enabled && watched.includes(p.event)) {
      const label = DRIVER_EVENT_LABELS[p.event] ?? p.event;
      await alertEngine.raise(tenantId, {
        ...base,
        type: "driver_event",
        key: `${ctx.vehicleId}:${p.event}`,
        rule: de,
        severity: p.event === "sos" ? "critical" : p.event === "tamper" || p.event === "power_cut" ? "serious" : undefined,
        title: `${label}: ${ctx.vehicle}`,
        message: `${label} at ${Math.round(p.speedKph ?? 0)} km/h${onTrip}.`,
        data: { event: p.event, speedKph: p.speedKph },
      });
    }

    // Custom rules.
    if (rules.custom.length) {
      const facts = { speedKph: p.speedKph, fuelLevelPct: state.fuelLevelPct, ignition: p.ignition, tripActive: !!trip && trip.status !== "on_hold", motion: state.motion, localHour: localHour(p.timestamp, ctx.timezone) };
      const mem = { ...(memory.custom ?? {}) };
      for (const r of rules.custom) {
        if (!r.enabled) continue;
        const prev = mem[r.ruleId] ?? { since: null };
        const h = holdFor(prev.since, allHold(r.conditions, facts as never), p.timestamp, r.forSeconds);
        let raised = prev.raised ?? false;
        if (h.due && !raised) {
          const alert = await alertEngine.raise(tenantId, {
            ...base,
            type: "custom",
            key: ctx.vehicleId,
            rule: r,
            title: `${r.name}: ${ctx.vehicle}`,
            message: `Rule "${r.name}" held for ${r.forSeconds} s${onTrip}.`,
            data: { ruleId: r.ruleId, speedKph: p.speedKph, fuelLevelPct: state.fuelLevelPct },
          });
          raised = !!alert;
        } else if (!h.since && raised) {
          await alertEngine.autoResolve(tenantId, "custom", ctx.vehicleId, "Condition cleared", r.ruleId);
          raised = false;
        }
        mem[r.ruleId] = { since: h.since, raised };
      }
      memory.custom = mem;
    }
    state.alertState = memory;
  }

  private async currentTripId(vehicleId: string): Promise<string | null> {
    const t = await col("trips").findOne({ vehicleId, deletedAt: null, status: { $in: UNDERWAY } }, { projection: { _id: 1 } });
    return t ? String(t._id) : null;
  }

  /**
   * Trip engine: a dispatched trip starts when the vehicle leaves the pickup; a running trip records
   * arrival at and departure from its stops, and arrives when the vehicle reaches the drop.
   */
  private async tripStep(vehicleId: string, before: StateRow | null, p: NormalizedPosition, outbox: LiveEnvelope[], tenantId: string, vendorId: string): Promise<void> {
    const candidate = await col("trips").findOne({ vehicleId, deletedAt: null, status: { $in: ["dispatched", "running"] } }, { projection: { _id: 1 } });
    if (!candidate) return;
    try {
      // Was a savepoint: a change the engine cannot make must not undo the positions. MongoDB has no
      // savepoints, so the error is caught here; the trip service validates before it writes.
      await this.advanceTrip(String(candidate._id), before, p, outbox, tenantId, vendorId);
    } catch (err) {
      if (err instanceof AppError) console.warn(`Trip engine skipped a change (trip ${String(candidate._id)}): ${err.message}`);
      else throw err;
    }
  }

  private async advanceTrip(tripId: string, before: StateRow | null, p: NormalizedPosition, outbox: LiveEnvelope[], tenantId: string, vendorId: string): Promise<void> {
    let trip = await lockTrip(tripId);
    const stops = await col("trip_stops").find({ tripId: String(trip._id ?? trip.id) }, { sort: { seq: 1 } }).toArray();
    const here = { lat: p.latitude, lng: p.longitude };
    const distanceTo = (s: Doc) => (s.latitude == null || s.longitude == null ? null : haversineKm(here, { lat: s.latitude, lng: s.longitude }) * 1000);
    const tripIdOf = (t: Doc) => String(t.id ?? t._id);

    {
      if (trip.status === "dispatched") {
        const pickup = stops[0];
        const prevDistance =
          pickup && before && pickup.latitude != null && pickup.longitude != null ? haversineKm({ lat: before.latitude, lng: before.longitude }, { lat: pickup.latitude, lng: pickup.longitude }) * 1000 : null;
        const d = pickup ? distanceTo(pickup) : null;
        if (pickup && d !== null && prevDistance !== null && prevDistance <= pickup.radiusM && d > pickup.radiusM && (p.speedKph ?? 0) >= 5) {
          trip = await tripsService.actTx(trip, "start", { at: p.timestamp, source: "gps", details: { detectedBy: "left pickup" } });
          outbox.push({ tenantId, vendorId, message: { type: "trip", tripId: tripIdOf(trip), status: trip.status } });
        }
        return;
      }
      // running
      for (const stop of stops) {
        if (stop.kind === "pickup") continue;
        const d = distanceTo(stop);
        if (d === null) continue;
        if (!stop.arrivedAt) {
          if (d <= stop.radiusM) {
            if (stop.kind === "drop") {
              trip = await tripsService.actTx(trip, "arrive", { at: p.timestamp, source: "gps", details: { detectedBy: "reached drop", stop: stop.name } });
              outbox.push({ tenantId, vendorId, message: { type: "trip", tripId: tripIdOf(trip), status: trip.status } });
            } else {
              await tripsService.stopActionTx(trip, String(stop._id), "arrive", p.timestamp, "gps");
            }
          }
          return; // stops are reached in order
        }
        if (!stop.departedAt && stop.kind === "waypoint") {
          if (d > stop.radiusM * 1.5) await tripsService.stopActionTx(trip, String(stop._id), "depart", p.timestamp, "gps");
          else return;
        }
      }
    }
  }
}

export const telemetryProcessor = new TelemetryProcessor();
