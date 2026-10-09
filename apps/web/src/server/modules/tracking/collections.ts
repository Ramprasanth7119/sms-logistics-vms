import "server-only";
import { defineCollection } from "@/server/core/mongo";

// Port of packages/db/src/schema/tracking.ts (geofences, geofence_events, gps_accounts,
// telemetry_points, vehicle_states) and the policies of migrations/0011_tracking_security.sql.
// trips / trip_stops / trip_segments / trip_events / tenant_counters belong to the trips module.

/** Tenant-wide geofences (no vendor) apply to every vendor; only tenant-scope users can manage them. */
defineCollection("geofences", {
  policy: { kind: "tenantVendorOrShared" },
  timestamps: true,
  defaults: () => ({
    vendorId: null,
    radiusM: null,
    polygon: null,
    customerSiteId: null,
    branchId: null,
    dwellMinutes: null,
    restricted: false,
    status: "active",
    notes: null,
    createdBy: null,
    updatedBy: null,
    version: 1,
    deletedAt: null,
  }),
  indexes: [
    { key: { tenantId: 1, name: 1 }, name: "geofences_tenant_name_idx" },
    // The geofence engine's lookup (was the GiST index on `area`; containment is tested in code).
    { key: { tenantId: 1, status: 1, deletedAt: 1, vendorId: 1 }, name: "geofences_area_gix" },
  ],
});

defineCollection("geofence_events", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({ tripId: null, durationS: null }),
  indexes: [
    { key: { tenantId: 1, vehicleId: 1, at: 1 }, name: "geofence_events_vehicle_idx" },
    { key: { tenantId: 1, geofenceId: 1, at: 1 }, name: "geofence_events_geofence_idx" },
    { key: { tenantId: 1, at: -1, _id: -1 }, name: "geofence_events_at_idx" },
  ],
});

/**
 * A tenant's connection to a GPS provider. The provider calls our webhook with the account's
 * token; only its SHA-256 hash is stored.
 */
defineCollection("gps_accounts", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({
    status: "active",
    lastSeenAt: null,
    lastError: null,
    lastErrorAt: null,
    pointsReceived: 0,
    createdBy: null,
    updatedBy: null,
    version: 1,
  }),
  indexes: [
    { key: { tokenHash: 1 }, name: "gps_accounts_token_uq", unique: true },
    { key: { tenantId: 1 }, name: "gps_accounts_tenant_idx" },
  ],
});

/**
 * GPS history, one document per position. _id = `${vehicleId}:${ts ISO}` (the old primary key
 * (vehicle_id, ts)), so duplicates of the same vehicle and timestamp are dropped. Monthly
 * partitions are replaced by the telemetry-retention job (jobs.ts).
 */
defineCollection("telemetry_points", {
  policy: { kind: "tenantVendor" },
  defaults: () => ({ deviceId: null, receivedAt: new Date(), quality: "ok" }),
  indexes: [
    { key: { vehicleId: 1, ts: 1 }, name: "telemetry_points_vehicle_id_ts_pk", unique: true },
    { key: { tenantId: 1, ts: 1 }, name: "telemetry_points_tenant_ts_idx" },
  ],
});

/** Latest known position and state of each vehicle (one document per vehicle with GPS; _id = vehicleId). */
defineCollection("vehicle_states", {
  policy: { kind: "tenantVendor" },
  defaults: () => ({
    deviceId: null,
    provider: null,
    speedKph: null,
    heading: null,
    ignition: null,
    odometerKm: null,
    fuelLevelPct: null,
    connectivity: "online",
    insideGeofences: {},
    alertState: {},
    lastInvalidAt: null,
    lastInvalidReason: null,
    updatedAt: new Date(),
  }),
  indexes: [
    { key: { vehicleId: 1 }, name: "vehicle_states_pkey", unique: true },
    { key: { tenantId: 1, connectivity: 1 }, name: "vehicle_states_tenant_idx" },
    { key: { receivedAt: 1 }, name: "vehicle_states_received_idx" },
  ],
});

/**
 * Replaces the BullMQ "telemetry" queue: webhook batches waiting for the telemetry processor.
 * Reached only through sys(). Finished jobs are deleted; failed ones expire after 7 days.
 */
defineCollection("telemetry_jobs", {
  policy: { kind: "global" },
  indexes: [
    { key: { status: 1, runAt: 1 }, name: "telemetry_jobs_status_idx" },
    { key: { expireAt: 1 }, name: "telemetry_jobs_expire_idx", expireAfterSeconds: 0 },
  ],
});

/**
 * The tenant's Demo simulation (_id = tenantId): which vehicles, devices and geofences it set up,
 * and whether simulated movement is on. Everything it created is removed with it (demo.ts).
 */
defineCollection("tracking_demo", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ on: false, pausedAt: null, lastStepAt: null, notes: [] }),
});
