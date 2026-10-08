import "server-only";
import type { Document } from "mongodb";
import { defineCollection, type SyncSpec } from "@/server/core/mongo";

// Port of the trip tables in packages/db/src/schema/tracking.ts (migrations 0010/0011).

/**
 * Per-tenant counters for human-readable numbers (trip codes, invoice and work-order numbers).
 * Only reachable through sys(): the old table had RLS without a policy and was written only by the
 * SECURITY DEFINER next_tenant_counter(). Documents: { _id: `${tenantId}:${key}`, tenantId, key, value }.
 */
defineCollection("tenant_counters", { policy: { kind: "global" } });

/**
 * A vehicle or driver is on at most one trip that is under way (old partial unique indexes
 * trips_vehicle_active_uq / trips_driver_active_uq). MongoDB partial indexes cannot express the
 * status condition, so trips carry an explicit `underway` flag, kept by the trips service:
 * deletedAt null and (status in dispatched/running/arrived, or on_hold held from one of those).
 */
const underwayVehicle = { underway: true, vehicleId: { $type: "string" } };
const underwayDriver = { underway: true, driverId: { $type: "string" } };

defineCollection("trips", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({ currency: "INR", version: 1, deletedAt: null, underway: false, createdBy: null, updatedBy: null }),
  sync: { entity: "trip", vendorMode: "vendorId", wide: false },
  indexes: [
    { key: { tenantId: 1, code: 1 }, name: "trips_tenant_code_uq", unique: true },
    {
      key: { tenantId: 1, lrNumber: 1 },
      name: "trips_tenant_lr_uq",
      unique: true,
      partialFilterExpression: { lrNumber: { $type: "string" }, deletedAt: { $type: "null" } },
    },
    { key: { tenantId: 1, vehicleId: 1 }, name: "trips_vehicle_active_uq", unique: true, partialFilterExpression: underwayVehicle },
    { key: { tenantId: 1, driverId: 1 }, name: "trips_driver_active_uq", unique: true, partialFilterExpression: underwayDriver },
    { key: { tenantId: 1, status: 1, plannedDepartureAt: 1 }, name: "trips_status_idx" },
    { key: { tenantId: 1, vehicleId: 1, plannedDepartureAt: 1 }, name: "trips_vehicle_idx" },
    { key: { tenantId: 1, driverId: 1, plannedDepartureAt: 1 }, name: "trips_driver_idx" },
    { key: { tenantId: 1, customerId: 1, plannedDepartureAt: 1 }, name: "trips_customer_idx" },
  ],
});

/** Stops, vehicle segments and timeline entries change how a trip is shown (sync_trip_child_trigger). */
const tripChild: SyncSpec = {
  entity: "trip",
  vendorMode: "vendorId",
  wide: false,
  onlyDependents: true,
  dependents: (d: Document) => [{ entity: "trip", id: String(d.tripId), vendorId: (d.vendorId as string | null) ?? null, wide: false }],
};

/** Pickup, waypoints and drop, in order. */
defineCollection("trip_stops", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({ radiusM: 500, address: null, plannedAt: null, arrivedAt: null, departedAt: null, arrivalSource: null }),
  sync: tripChild,
  indexes: [{ key: { tripId: 1, seq: 1 }, name: "trip_stops_seq_uq", unique: true }],
});

/** The vehicle (and driver) used for each part of a trip: a vehicle swap ends one segment and starts the next. */
defineCollection("trip_segments", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    driverId: null,
    endsAt: null,
    startOdometerKm: null,
    endOdometerKm: null,
    startFuelPct: null,
    endFuelPct: null,
    gpsDistanceKm: null,
    endReason: null,
    createdBy: null,
    endedBy: null,
  }),
  sync: tripChild,
  indexes: [
    { key: { tripId: 1, startsAt: 1 }, name: "trip_segments_trip_idx" },
    { key: { tenantId: 1, vehicleId: 1, startsAt: 1 }, name: "trip_segments_vehicle_idx" },
  ],
});

/** Timeline of a trip: status changes, stops, swaps, notes. Append-only; printed as the trip history. */
defineCollection("trip_events", {
  policy: { kind: "tenantVendor" },
  appendOnly: true,
  defaults: () => ({ payload: {}, actorId: null, actorName: null, recordedAt: new Date() }),
  sync: tripChild,
  indexes: [{ key: { tripId: 1, at: 1 }, name: "trip_events_trip_idx" }],
});
