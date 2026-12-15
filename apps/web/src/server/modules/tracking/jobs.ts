import "server-only";
import { type DataMode, runAsSystem, runUnauthenticated } from "@/server/core/context";
import { eventsService } from "@/server/core/events";
import { sys, tx } from "@/server/core/mongo";
import { registerJob } from "@/server/core/scheduler";
import { liveBus } from "./live-bus.service";
import { drainTelemetryQueue } from "./telemetry.service";

// Port of apps/api/src/worker/telemetry.consumer.ts (TelemetryConsumer + ConnectivityMonitor).

const CONNECTIVITY_INTERVAL_MS = 60_000;
const PARTITION_INTERVAL_MS = 6 * 3600_000;

const housekeepingDisabled = () => process.env.HOUSEKEEPING_DISABLED === "true";

/**
 * Processes queued GPS positions (see TelemetryProcessor). New batches start processing as soon as
 * the webhook stores them; this picks up retries (exponential backoff) and batches whose process died.
 */
registerJob({
  name: "telemetry-queue",
  everyMs: 10_000,
  run: (mode, deadline) => runUnauthenticated(() => drainTelemetryQueue(mode, deadline), mode),
});

/**
 * GPS health over time: marks vehicles stale / offline when positions stop (per-tenant
 * thresholds), publishes gps.device_offline events and live updates. Not run for the demo
 * database: providers and the simulator post to the live database only, so every demo vehicle
 * would turn offline an hour after the sample data was loaded.
 */
registerJob({
  name: "gps-connectivity",
  everyMs: CONNECTIVITY_INTERVAL_MS,
  run: (mode) => (housekeepingDisabled() ? Promise.resolve(0) : runUnauthenticated(() => checkConnectivity(mode), mode)),
});

/** Sensor refills still without a bill after 6 hours become anomalies. */
registerJob({
  name: "fuel-unbilled-refills",
  everyMs: CONNECTIVITY_INTERVAL_MS,
  run: (mode) => (housekeepingDisabled() ? Promise.resolve() : runUnauthenticated(() => flagUnbilledRefills(), mode)),
});

/** Telemetry retention (was: monthly partitions dropped past TELEMETRY_RETENTION_MONTHS). */
registerJob({
  name: "telemetry-retention",
  everyMs: PARTITION_INTERVAL_MS,
  run: (mode) => (housekeepingDisabled() ? Promise.resolve(0) : runUnauthenticated(() => maintainPartitions(), mode)),
});

type Connectivity = "online" | "stale" | "offline";

/** Port of gps_update_connectivity() plus the events and live updates the worker sent for each change. */
export async function checkConnectivity(mode: DataMode): Promise<number> {
  const now = Date.now();
  const tenants = await sys("tenants").find({}, { projection: { _id: 1, settings: 1 } }).toArray();
  const changed: { tenant_id: string; vendor_id: string; vehicle_id: string; connectivity: Connectivity; last_at: Date }[] = [];
  for (const t of tenants) {
    const tracking = ((t.settings as { tracking?: { staleAfterMinutes?: unknown; offlineAfterMinutes?: unknown } } | undefined)?.tracking ?? {}) as {
      staleAfterMinutes?: unknown;
      offlineAfterMinutes?: unknown;
    };
    const minutes = (v: unknown, fallback: number) => {
      const n = v == null ? fallback : Number.parseInt(String(v), 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const staleCut = now - minutes(tracking.staleAfterMinutes, 10) * 60_000;
    const offlineCut = now - minutes(tracking.offlineAfterMinutes, 60) * 60_000;
    const states = await sys("vehicle_states")
      .find({ tenantId: String(t._id) }, { projection: { _id: 1, tenantId: 1, vendorId: 1, vehicleId: 1, lastAt: 1, receivedAt: 1, connectivity: 1 } })
      .toArray();
    for (const s of states) {
      const at = (s.receivedAt as Date).getTime();
      const next: Connectivity = at < offlineCut ? "offline" : at < staleCut ? "stale" : "online";
      if (s.connectivity === next) continue;
      // Guarded on the values read, so a position that arrives meanwhile is not overwritten.
      const res = await sys("vehicle_states").updateOne({ _id: s._id, connectivity: s.connectivity, receivedAt: s.receivedAt }, { $set: { connectivity: next, updatedAt: new Date() } });
      if (res.modifiedCount) changed.push({ tenant_id: String(s.tenantId), vendor_id: String(s.vendorId), vehicle_id: String(s.vehicleId ?? s._id), connectivity: next, last_at: s.lastAt as Date });
    }
  }
  for (const row of changed) {
    if (row.connectivity === "offline") {
      await runAsSystem(
        row.tenant_id,
        "GPS",
        () =>
          tx(() =>
            eventsService.emit({
              type: "gps.device_offline",
              aggregateType: "vehicle",
              aggregateId: row.vehicle_id,
              vendorId: row.vendor_id,
              payload: { vehicleId: row.vehicle_id, lastAt: new Date(row.last_at).toISOString() },
            }),
          ),
        mode,
      );
    }
    await liveBus.publish({ tenantId: row.tenant_id, vendorId: row.vendor_id, message: { type: "connectivity", vehicleId: row.vehicle_id, connectivity: row.connectivity } }, mode);
  }
  return changed.length;
}

/** Port of fuel_flag_unbilled_refills(). */
export async function flagUnbilledRefills(): Promise<number> {
  const res = await sys("fuel_events").updateMany(
    { type: "refill", status: "open", detectedAt: { $lt: new Date(Date.now() - 6 * 3600_000) } },
    { $set: { type: "refill_without_bill", updatedAt: new Date() } },
  );
  return res.modifiedCount;
}

/**
 * Port of telemetry_drop_partitions(TELEMETRY_RETENTION_MONTHS): whole months older than the
 * retention period are removed (everything before the first day of the month `keep` months ago, UTC).
 * telemetry_ensure_partitions() has no equivalent: a collection needs no partitions.
 */
export async function maintainPartitions(): Promise<number> {
  const keep = Number(process.env.TELEMETRY_RETENTION_MONTHS ?? 13);
  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - keep, 1));
  const res = await sys("telemetry_points").deleteMany({ ts: { $lt: cutoff } });
  return res.deletedCount;
}
