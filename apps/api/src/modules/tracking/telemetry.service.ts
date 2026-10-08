import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { GPS_PROVIDERS, type GpsProvider, type WebhookResponse } from "@vms/contracts";
import { deviceAssignments, devices, fuelEvents, geofenceEvents, geofences, gpsAccounts, tenants, type Transaction, tripStops, trips, telemetryPoints, vehicles, vehicleStates } from "@vms/db";
import { allHold, assessPosition, detectFuelChange, distanceToPathKm, haversineKm, holdFor, localHour, motionOf, type NormalizedPosition, numParam, uuidv7 } from "@vms/domain";
import { Queue } from "bullmq";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { runAsSystem } from "../../common/context/system-context";
import { sha256Hex } from "../../common/crypto";
import { AppError, Errors } from "../../common/errors";
import { DatabaseService } from "../../infra/database/database.service";
import { RedisService } from "../../infra/redis/redis.service";
import { AlertEngine, displayRegistration, type RuleSet } from "../alerts/alert-engine";
import { EventsService } from "../events/events.service";
import { matchRefill, tankCapacity } from "../fuel/fuel.service";
import { lockTrip, TripsService } from "../trips/trips.service";
import { ADAPTERS } from "./adapters";
import { GpsService } from "./gps.service";
import { type LiveEnvelope, LiveBus } from "./live-bus.service";

export const TELEMETRY_QUEUE = "telemetry";

export interface TelemetryJob {
  tenantId: string;
  accountId: string;
  provider: GpsProvider;
  receivedAt: string;
  positions: (Omit<NormalizedPosition, "timestamp"> & { timestamp: string })[];
}

/**
 * Receives provider webhooks: authenticates the account by its token, normalizes the body with
 * the provider's adapter, drops unknown devices and queues the positions for the worker.
 */
@Injectable()
export class TelemetryIngest implements OnModuleDestroy {
  private readonly queue: Queue<TelemetryJob>;

  constructor(
    private readonly db: DatabaseService,
    redis: RedisService,
  ) {
    this.queue = new Queue<TelemetryJob>(TELEMETRY_QUEUE, {
      connection: redis.createQueueConnection(),
      prefix: "vms:bull",
      defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 1000 }, removeOnComplete: 1000, removeOnFail: 5000 },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  async receive(provider: string, token: string | undefined, body: unknown): Promise<WebhookResponse> {
    if (!(GPS_PROVIDERS as readonly string[]).includes(provider)) throw Errors.notFound("GPS provider");
    if (!token) throw Errors.unauthenticated("Send the account token in the X-VMS-Token header.");
    const account = await this.db.global(async (tx) => {
      const rows = await tx.execute<{ id: string; tenant_id: string; provider: string; status: string }>(sql`select * from gps_account_by_token(${sha256Hex(token)})`);
      return rows.rows[0];
    });
    if (!account || account.provider !== provider) throw Errors.unauthenticated("Unknown GPS account token.");
    if (account.status !== "active") throw Errors.forbidden("This GPS account is disabled.");

    return runAsSystem(account.tenant_id, "GPS", async () => {
      let positions: NormalizedPosition[];
      try {
        positions = ADAPTERS[provider as GpsProvider].parse(body);
      } catch (err) {
        await this.db.tx((tx) =>
          tx.update(gpsAccounts).set({ lastError: err instanceof AppError ? (err.detail ?? err.title) : "Unreadable body", lastErrorAt: new Date() }).where(eq(gpsAccounts.id, account.id)),
        );
        throw err;
      }
      const identifiers = [...new Set(positions.map((p) => p.deviceIdentifier))];
      const known = await this.db.tx(async (tx) => {
        const rows = await tx
          .select({ identifier: devices.identifier })
          .from(devices)
          .where(and(inArray(devices.identifier, identifiers), eq(devices.kind, "gps"), isNull(devices.deletedAt)));
        await tx.update(gpsAccounts).set({ lastSeenAt: new Date() }).where(eq(gpsAccounts.id, account.id));
        return new Set(rows.map((r) => r.identifier));
      });
      const accepted = positions.filter((p) => known.has(p.deviceIdentifier));
      if (accepted.length) {
        await this.queue.add("positions", {
          tenantId: account.tenant_id,
          accountId: account.id,
          provider: provider as GpsProvider,
          receivedAt: new Date().toISOString(),
          positions: accepted.map((p) => ({ ...p, timestamp: p.timestamp.toISOString() })),
        });
      }
      return { accepted: accepted.length, rejected: positions.length - accepted.length, unknownDevices: identifiers.filter((i) => !known.has(i)) };
    });
  }
}

type StateRow = typeof vehicleStates.$inferSelect;
type Inside = Record<string, { enteredAt: string; dwellNotified?: boolean }>;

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
}

const DRIVER_EVENT_LABELS: Record<string, string> = {
  sos: "SOS pressed",
  harsh_braking: "Harsh braking",
  harsh_acceleration: "Harsh acceleration",
  harsh_cornering: "Harsh cornering",
  tamper: "Tracker tampering",
  power_cut: "Tracker power cut",
};

/**
 * The telemetry pipeline (specification 07): validate → store → vehicle state → geofence engine →
 * trip engine → live updates. One transaction per vehicle, with the vehicle's state row locked, so
 * concurrent batches for the same vehicle apply in order. Runs in the worker.
 */
@Injectable()
export class TelemetryProcessor {
  private readonly logger = new Logger(TelemetryProcessor.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly trips: TripsService,
    private readonly gps: GpsService,
    private readonly live: LiveBus,
    private readonly alerts: AlertEngine,
  ) {}

  async process(job: TelemetryJob): Promise<{ stored: number; invalid: number; duplicates: number }> {
    return runAsSystem(job.tenantId, "GPS", async () => {
      const positions = job.positions.map((p) => ({ ...p, timestamp: new Date(p.timestamp) })).sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
      const identifiers = [...new Set(positions.map((p) => p.deviceIdentifier))];
      const targets = await this.db.tx((tx) =>
        tx
          .select({ deviceId: devices.id, identifier: devices.identifier, vehicleId: deviceAssignments.vehicleId, vendorId: deviceAssignments.vendorId })
          .from(devices)
          .innerJoin(deviceAssignments, and(eq(deviceAssignments.deviceId, devices.id), isNull(deviceAssignments.endsAt)))
          .where(and(inArray(devices.identifier, identifiers), eq(devices.kind, "gps"), isNull(devices.deletedAt))),
      );
      const totals = { stored: 0, invalid: 0, duplicates: 0 };
      for (const target of targets) {
        const mine = positions.filter((p) => p.deviceIdentifier === target.identifier);
        const outbox: LiveEnvelope[] = [];
        const result = await this.db.tx((tx) => this.processVehicle(tx, job, target, mine, outbox));
        totals.stored += result.stored;
        totals.invalid += result.invalid;
        totals.duplicates += result.duplicates;
        for (const message of outbox) await this.live.publish(message);
      }
      if (totals.stored) {
        await this.db.tx((tx) =>
          tx
            .update(gpsAccounts)
            .set({ pointsReceived: sql`${gpsAccounts.pointsReceived} + ${totals.stored}` })
            .where(eq(gpsAccounts.id, job.accountId)),
        );
      }
      return totals;
    });
  }

  private async processVehicle(
    tx: Transaction,
    job: TelemetryJob,
    target: { deviceId: string; vehicleId: string; vendorId: string },
    positions: NormalizedPosition[],
    outbox: LiveEnvelope[],
  ) {
    const now = new Date();
    const counts = { stored: 0, invalid: 0, duplicates: 0 };
    const existing = (await tx.select().from(vehicleStates).where(eq(vehicleStates.vehicleId, target.vehicleId)).for("update"))[0];
    let state: StateRow | undefined = existing ? { ...existing } : undefined;
    let changed = false;
    const wasOffline = existing && existing.connectivity !== "online";
    const capacity = positions.some((p) => p.fuelLevelPct !== null) ? await tankCapacity(tx, target.vehicleId) : null;
    const [info] = await tx
      .select({ registration: vehicles.registrationNumber, timezone: tenants.timezone })
      .from(vehicles)
      .innerJoin(tenants, eq(tenants.id, vehicles.tenantId))
      .where(eq(vehicles.id, target.vehicleId));
    const ctx: AlertContext = {
      tenantId: job.tenantId,
      vendorId: target.vendorId,
      vehicleId: target.vehicleId,
      vehicle: displayRegistration(info?.registration ?? ""),
      timezone: info?.timezone ?? "Asia/Kolkata",
      rules: await this.alerts.rulesFor(tx, job.tenantId, target.vendorId, target.vehicleId),
      stops: new Map(),
    };

    for (const p of positions) {
      const previous = state ? { timestamp: state.lastAt, latitude: state.latitude, longitude: state.longitude } : null;
      const verdict = assessPosition(p, previous, now);
      if (!verdict.accept) {
        counts.invalid += 1;
        if (state) Object.assign(state, { lastInvalidAt: now, lastInvalidReason: verdict.reason });
        changed = true;
        continue;
      }
      const inserted = await tx
        .insert(telemetryPoints)
        .values({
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
        })
        .onConflictDoNothing()
        .returning({ ts: telemetryPoints.ts });
      if (!inserted.length) {
        counts.duplicates += 1;
        continue;
      }
      counts.stored += 1;
      if (verdict.quality === "jump" && state) {
        Object.assign(state, { lastInvalidAt: now, lastInvalidReason: "jump" });
        changed = true;
      }
      if (verdict.quality !== "ok") continue;

      const before = state;
      state = this.nextState(state, p, target, job, now);
      changed = true;
      if (capacity && before) await this.fuelStep(tx, before, p, target, capacity);
      await this.geofenceStep(tx, state, p, target, outbox, ctx);
      await this.tripStep(tx, target.vehicleId, before ?? null, p, outbox, job.tenantId, target.vendorId);
      await this.alertStep(tx, state, p, ctx);
    }

    if (state && changed) {
      const values = { ...state, updatedAt: now };
      await tx
        .insert(vehicleStates)
        .values(values)
        .onConflictDoUpdate({ target: vehicleStates.vehicleId, set: values });
      if (wasOffline && state.connectivity === "online") {
        await this.events.emit(tx, {
          type: "gps.device_online",
          aggregateType: "vehicle",
          aggregateId: target.vehicleId,
          vendorId: target.vendorId,
          payload: { vehicleId: target.vehicleId, offlineSince: existing!.lastAt.toISOString() },
        });
      }
      const [vehicle] = await this.gps.liveItems(tx, [target.vehicleId]);
      if (vehicle) outbox.unshift({ tenantId: job.tenantId, vendorId: target.vendorId, message: { type: "position", vehicle } });
    }
    return counts;
  }

  private nextState(
    state: StateRow | undefined,
    p: NormalizedPosition,
    target: { deviceId: string; vehicleId: string; vendorId: string },
    job: TelemetryJob,
    now: Date,
  ): StateRow {
    const motion = motionOf(p.speedKph, p.ignition);
    return {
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
  private async fuelStep(tx: Transaction, before: StateRow, p: NormalizedPosition, target: { vehicleId: string; vendorId: string }, capacity: number): Promise<void> {
    if (p.fuelLevelPct === null || before.fuelLevelPct === null) return;
    const toLitres = (pct: number) => (pct * capacity) / 100;
    const change = detectFuelChange(
      { at: before.lastAt, litres: toLitres(before.fuelLevelPct), speedKph: before.speedKph },
      { at: p.timestamp, litres: toLitres(p.fuelLevelPct), speedKph: p.speedKph },
      capacity,
    );
    if (!change) return;
    const id = uuidv7();
    const tripId = await this.currentTripId(tx, target.vehicleId);
    await tx.insert(fuelEvents).values({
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
      const matched = await matchRefill(tx, target.vehicleId, p.timestamp, change.litres, { eventId: id });
      await this.events.emit(tx, { type: "fuel.refill", aggregateType: "vehicle", aggregateId: target.vehicleId, vendorId: target.vendorId, payload: { eventId: id, litres: change.litres, transactionId: matched } });
    } else {
      await this.events.emit(tx, {
        type: "fuel.anomaly",
        aggregateType: "vehicle",
        aggregateId: target.vehicleId,
        vendorId: target.vendorId,
        payload: { kind: "drop", eventId: id, litres: change.litres, stationary: change.stationary, tripId },
      });
    }
  }

  /** Enter / exit / dwell / unauthorized entry for the geofences that apply to the vehicle's vendor. */
  private async geofenceStep(tx: Transaction, state: StateRow, p: NormalizedPosition, target: { vehicleId: string; vendorId: string }, outbox: LiveEnvelope[], ctx: AlertContext): Promise<void> {
    const covering = await tx.execute<{ id: string; name: string; restricted: boolean; dwell_minutes: number | null }>(sql`
      select id, name, restricted, dwell_minutes from geofences
      where status = 'active' and deleted_at is null and (vendor_id is null or vendor_id = ${target.vendorId})
        and ST_Covers(area, ST_SetSRID(ST_MakePoint(${p.longitude}, ${p.latitude}), 4326)::geography)`);
    const now = covering.rows;
    const inside: Inside = { ...((state.insideGeofences as Inside) ?? {}) };
    const tripId = await this.currentTripId(tx, target.vehicleId);
    const record = async (geofenceId: string, type: "enter" | "exit" | "dwell" | "unauthorized_entry", durationS: number | null) => {
      await tx.insert(geofenceEvents).values({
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
      await this.events.emit(tx, {
        type: type === "unauthorized_entry" ? "geofence.unauthorized_entry" : `geofence.${type}`,
        aggregateType: "vehicle",
        aggregateId: target.vehicleId,
        vendorId: target.vendorId,
        payload: { geofenceId, vehicleId: target.vehicleId, tripId, at: p.timestamp.toISOString(), durationS },
      });
      outbox.push({ tenantId: state.tenantId, vendorId: target.vendorId, message: { type: "geofence", vehicleId: target.vehicleId, geofenceId, event: type, at: p.timestamp.toISOString() } });
      await this.geofenceAlert(tx, ctx, p, geofenceId, type, durationS, tripId, now.find((g) => g.id === geofenceId));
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
    tx: Transaction,
    ctx: AlertContext,
    p: NormalizedPosition,
    geofenceId: string,
    type: "enter" | "exit" | "dwell" | "unauthorized_entry",
    durationS: number | null,
    tripId: string | null,
    fence: { name: string; restricted: boolean } | undefined,
  ): Promise<void> {
    const name = fence?.name ?? (await tx.select({ name: geofences.name }).from(geofences).where(eq(geofences.id, geofenceId)))[0]?.name ?? "geofence";
    const key = `${ctx.vehicleId}:${geofenceId}`;
    const base = { key, vendorId: ctx.vendorId, vehicleId: ctx.vehicleId, tripId, at: p.timestamp, latitude: p.latitude, longitude: p.longitude, data: { geofenceId, geofence: name } };
    const entry = ctx.rules.builtIn.geofence_entry;
    const minutes = Math.round((durationS ?? 0) / 60);
    if (type === "unauthorized_entry") {
      await this.alerts.raise(tx, ctx.tenantId, { ...base, type: "geofence_entry", rule: entry, severity: "critical", title: `${ctx.vehicle} entered restricted zone ${name}`, message: `Unauthorized entry into ${name}.` });
    } else if (type === "enter") {
      if (entry.params.restrictedOnly !== true) await this.alerts.raise(tx, ctx.tenantId, { ...base, type: "geofence_entry", rule: entry, title: `${ctx.vehicle} entered ${name}`, message: `Entered geofence ${name}.` });
    } else if (type === "exit") {
      await this.alerts.autoResolve(tx, ctx.tenantId, "geofence_entry", key, `Left ${name}`);
      await this.alerts.autoResolve(tx, ctx.tenantId, "geofence_dwell", key, `Left ${name}`);
      await this.alerts.raise(tx, ctx.tenantId, { ...base, type: "geofence_exit", rule: ctx.rules.builtIn.geofence_exit, title: `${ctx.vehicle} left ${name}`, message: `Left geofence ${name} after ${minutes} min.`, data: { ...base.data, durationS } });
    } else {
      await this.alerts.raise(tx, ctx.tenantId, { ...base, type: "geofence_dwell", rule: ctx.rules.builtIn.geofence_dwell, title: `${ctx.vehicle} waiting at ${name}`, message: `Inside ${name} for ${minutes} min.`, data: { ...base.data, durationS } });
    }
  }

  /**
   * Position-based alerts: overspeed held for the rule's seconds, low fuel, route deviation,
   * tracker events (SOS, harsh driving, tampering) and custom rules. Each raises once per episode
   * and resolves itself when the condition clears.
   */
  private async alertStep(tx: Transaction, state: StateRow, p: NormalizedPosition, ctx: AlertContext): Promise<void> {
    const memory: AlertMemory = { ...((state.alertState as AlertMemory | null) ?? {}) };
    const { rules, tenantId } = ctx;
    const trip = (
      await tx
        .select({ id: trips.id, code: trips.code, status: trips.status, driverId: trips.driverId })
        .from(trips)
        .where(and(eq(trips.vehicleId, ctx.vehicleId), isNull(trips.deletedAt), inArray(trips.status, ["dispatched", "running", "arrived", "on_hold"])))
    )[0];
    const onTrip = trip ? ` on trip ${trip.code}` : "";
    const base = { vendorId: ctx.vendorId, vehicleId: ctx.vehicleId, driverId: trip?.driverId ?? null, tripId: trip?.id ?? null, at: p.timestamp, latitude: p.latitude, longitude: p.longitude };

    // Overspeed: above the limit for the whole duration.
    const os = rules.builtIn.overspeed;
    if (os.enabled && p.speedKph !== null) {
      const limit = numParam(os.params, "speedKph", 80);
      const seconds = numParam(os.params, "durationS", 30);
      const h = holdFor(memory.overspeedSince, p.speedKph > limit, p.timestamp, seconds);
      memory.overspeedMax = h.since ? Math.max(memory.overspeedMax ?? 0, p.speedKph) : null;
      if (h.due && !memory.overspeedRaised) {
        const raised = await this.alerts.raise(tx, tenantId, {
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
        await this.alerts.autoResolve(tx, tenantId, "overspeed", ctx.vehicleId, "Back under the speed limit");
        memory.overspeedRaised = false;
      }
      memory.overspeedSince = h.since;
    }

    // Low fuel, with a margin before it clears.
    const lf = rules.builtIn.low_fuel;
    if (lf.enabled && p.fuelLevelPct !== null) {
      const pct = numParam(lf.params, "pct", 15);
      if (p.fuelLevelPct < pct && !memory.lowFuel) {
        const raised = await this.alerts.raise(tx, tenantId, { ...base, type: "low_fuel", key: ctx.vehicleId, rule: lf, title: `Low fuel: ${ctx.vehicle} at ${Math.round(p.fuelLevelPct)}%`, message: `Tank below ${pct}%${onTrip}.`, data: { fuelLevelPct: p.fuelLevelPct } });
        memory.lowFuel = !!raised;
      } else if (p.fuelLevelPct > pct + 5 && memory.lowFuel) {
        await this.alerts.autoResolve(tx, tenantId, "low_fuel", ctx.vehicleId, "Refuelled");
        memory.lowFuel = false;
      }
    }

    // Route deviation: distance from the legs between the trip's stops.
    const dev = rules.builtIn.trip_deviation;
    if (dev.enabled && trip?.status === "running") {
      let path = ctx.stops.get(trip.id);
      if (!path) {
        const rows = await tx.select({ lat: tripStops.latitude, lng: tripStops.longitude }).from(tripStops).where(eq(tripStops.tripId, trip.id)).orderBy(asc(tripStops.seq));
        path = rows.filter((r) => r.lat !== null && r.lng !== null).map((r) => ({ lat: r.lat!, lng: r.lng! }));
        ctx.stops.set(trip.id, path);
      }
      const km = numParam(dev.params, "km", 15);
      const off = path.length >= 2 ? distanceToPathKm({ lat: p.latitude, lng: p.longitude }, path) : null;
      if (off !== null && off > km && memory.deviationTripId !== trip.id) {
        const raised = await this.alerts.raise(tx, tenantId, { ...base, type: "trip_deviation", key: trip.id, rule: dev, title: `${ctx.vehicle} off route on ${trip.code}`, message: `${off.toFixed(1)} km away from the planned route (limit ${km} km).`, data: { offRouteKm: Math.round(off * 10) / 10 } });
        if (raised) memory.deviationTripId = trip.id;
      } else if (off !== null && off < km * 0.6 && memory.deviationTripId === trip.id) {
        await this.alerts.autoResolve(tx, tenantId, "trip_deviation", trip.id, "Back on route");
        memory.deviationTripId = null;
      }
    } else if (memory.deviationTripId && trip?.id !== memory.deviationTripId) {
      await this.alerts.autoResolve(tx, tenantId, "trip_deviation", memory.deviationTripId, "Trip no longer running");
      memory.deviationTripId = null;
    }

    // Tracker events.
    const de = rules.builtIn.driver_event;
    const watched = Array.isArray(de.params.events) ? (de.params.events as string[]) : [];
    if (p.event && de.enabled && watched.includes(p.event)) {
      const label = DRIVER_EVENT_LABELS[p.event] ?? p.event;
      await this.alerts.raise(tx, tenantId, {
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
        const h = holdFor(prev.since, allHold(r.conditions, facts), p.timestamp, r.forSeconds);
        let raised = prev.raised ?? false;
        if (h.due && !raised) {
          const alert = await this.alerts.raise(tx, tenantId, {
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
          await this.alerts.autoResolve(tx, tenantId, "custom", ctx.vehicleId, "Condition cleared", r.ruleId);
          raised = false;
        }
        mem[r.ruleId] = { since: h.since, raised };
      }
      memory.custom = mem;
    }
    state.alertState = memory;
  }

  private async currentTripId(tx: Transaction, vehicleId: string): Promise<string | null> {
    const t = (
      await tx
        .select({ id: trips.id })
        .from(trips)
        .where(and(eq(trips.vehicleId, vehicleId), isNull(trips.deletedAt), inArray(trips.status, ["dispatched", "running", "arrived", "on_hold"])))
    )[0];
    return t?.id ?? null;
  }

  /**
   * Trip engine: a dispatched trip starts when the vehicle leaves the pickup; a running trip records
   * arrival at and departure from its stops, and arrives when the vehicle reaches the drop.
   */
  private async tripStep(
    tx: Transaction,
    vehicleId: string,
    before: StateRow | null,
    p: NormalizedPosition,
    outbox: LiveEnvelope[],
    tenantId: string,
    vendorId: string,
  ): Promise<void> {
    const candidate = (
      await tx
        .select({ id: trips.id })
        .from(trips)
        .where(and(eq(trips.vehicleId, vehicleId), isNull(trips.deletedAt), or(eq(trips.status, "dispatched"), eq(trips.status, "running"))))
    )[0];
    if (!candidate) return;
    try {
      // A savepoint: a change the engine cannot make must not undo the positions.
      await tx.transaction((sp) => this.advanceTrip(sp, candidate.id, before, p, outbox, tenantId, vendorId));
    } catch (err) {
      if (err instanceof AppError) this.logger.warn({ tripId: candidate.id, err: err.message }, "Trip engine skipped a change");
      else throw err;
    }
  }

  private async advanceTrip(
    tx: Transaction,
    tripId: string,
    before: StateRow | null,
    p: NormalizedPosition,
    outbox: LiveEnvelope[],
    tenantId: string,
    vendorId: string,
  ): Promise<void> {
    let trip = await lockTrip(tx, tripId);
    const stops = await tx.select().from(tripStops).where(eq(tripStops.tripId, trip.id)).orderBy(asc(tripStops.seq));
    const here = { lat: p.latitude, lng: p.longitude };
    const distanceTo = (s: (typeof stops)[number]) => (s.latitude === null || s.longitude === null ? null : haversineKm(here, { lat: s.latitude, lng: s.longitude }) * 1000);

    {
      if (trip.status === "dispatched") {
        const pickup = stops[0];
        const prevDistance =
          pickup && before && pickup.latitude !== null && pickup.longitude !== null ? haversineKm({ lat: before.latitude, lng: before.longitude }, { lat: pickup.latitude, lng: pickup.longitude }) * 1000 : null;
        const d = pickup ? distanceTo(pickup) : null;
        if (pickup && d !== null && prevDistance !== null && prevDistance <= pickup.radiusM && d > pickup.radiusM && (p.speedKph ?? 0) >= 5) {
          trip = await this.trips.actTx(tx, trip, "start", { at: p.timestamp, source: "gps", details: { detectedBy: "left pickup" } });
          outbox.push({ tenantId, vendorId, message: { type: "trip", tripId: trip.id, status: trip.status } });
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
              trip = await this.trips.actTx(tx, trip, "arrive", { at: p.timestamp, source: "gps", details: { detectedBy: "reached drop", stop: stop.name } });
              outbox.push({ tenantId, vendorId, message: { type: "trip", tripId: trip.id, status: trip.status } });
            } else {
              await this.trips.stopActionTx(tx, trip, stop.id, "arrive", p.timestamp, "gps");
            }
          }
          return; // stops are reached in order
        }
        if (!stop.departedAt && stop.kind === "waypoint") {
          if (d > stop.radiusM * 1.5) await this.trips.stopActionTx(tx, trip, stop.id, "depart", p.timestamp, "gps");
          else return;
        }
      }
    }
  }
}
