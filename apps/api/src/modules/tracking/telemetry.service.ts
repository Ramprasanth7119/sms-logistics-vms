import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { GPS_PROVIDERS, type GpsProvider, type WebhookResponse } from "@vms/contracts";
import { deviceAssignments, devices, fuelEvents, geofenceEvents, gpsAccounts, type Transaction, tripStops, trips, telemetryPoints, vehicleStates } from "@vms/db";
import { assessPosition, detectFuelChange, haversineKm, motionOf, type NormalizedPosition, uuidv7 } from "@vms/domain";
import { Queue } from "bullmq";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { runAsSystem } from "../../common/context/system-context";
import { sha256Hex } from "../../common/crypto";
import { AppError, Errors } from "../../common/errors";
import { DatabaseService } from "../../infra/database/database.service";
import { RedisService } from "../../infra/redis/redis.service";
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
      await this.geofenceStep(tx, state, p, target, outbox);
      await this.tripStep(tx, target.vehicleId, before ?? null, p, outbox, job.tenantId, target.vendorId);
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
  private async geofenceStep(tx: Transaction, state: StateRow, p: NormalizedPosition, target: { vehicleId: string; vendorId: string }, outbox: LiveEnvelope[]): Promise<void> {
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
