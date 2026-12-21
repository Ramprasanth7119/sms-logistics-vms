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

/** The list's sort keys and the dashboard's route label, stored on every write so they can be indexed. */
const TRIP_DERIVED = {
  inputs: ["plannedDepartureAt", "createdAt", "completedAt", "cancelledAt", "originName", "destinationName"],
  set: {
    sortAt: { $ifNull: ["$plannedDepartureAt", "$createdAt"] },
    historyAt: { $ifNull: ["$completedAt", { $ifNull: ["$cancelledAt", { $ifNull: ["$plannedDepartureAt", "$createdAt"] }] }] },
    route: { $concat: [{ $ifNull: ["$originName", "—"] }, " → ", { $ifNull: ["$destinationName", "—"] }] },
  },
};

defineCollection("trips", {
  policy: { kind: "tenantVendor", customerField: "customerId", /* 3PL trips are for SMS's own staff */ customerHides: { thirdParty: true } },
  timestamps: true,
  defaults: () => ({ currency: "INR", version: 1, deletedAt: null, underway: false, invoiceId: null, billing: null, createdBy: null, updatedBy: null }),
  sync: { entity: "trip", vendorMode: "vendorId", wide: false },
  derived: TRIP_DERIVED,
  // Trips recorded before the stop names were kept on the trip: first and last stop, once.
  backfill: {
    id: "trips-stop-ends-1",
    run: async (db) => {
      if (!(await db.collection("trips").findOne({ originName: { $exists: false } }, { projection: { _id: 1 } }))) return;
      await db
        .collection("trip_stops")
        .aggregate(
          [
            { $sort: { tripId: 1, seq: 1 } },
            { $group: { _id: "$tripId", originName: { $first: "$name" }, destinationName: { $last: "$name" } } },
            {
              $merge: {
                into: "trips",
                on: "_id",
                whenMatched: [{ $set: { originName: { $ifNull: ["$originName", "$$new.originName"] }, destinationName: { $ifNull: ["$destinationName", "$$new.destinationName"] } } }],
                whenNotMatched: "discard",
              },
            },
          ],
          { allowDiskUse: true },
        )
        .toArray();
      await db.collection("trips").updateMany({ route: { $exists: true } }, [{ $set: { route: TRIP_DERIVED.set.route } }]);
    },
  },
  indexes: [
    { key: { tenantId: 1, code: 1 }, name: "trips_tenant_code_uq", unique: true },
    { key: { tenantId: 1, sortAt: 1, _id: 1 }, name: "trips_sort_idx" },
    { key: { tenantId: 1, historyAt: -1, _id: -1 }, name: "trips_history_idx" },
    { key: { tenantId: 1, route: 1 }, name: "trips_route_idx" },
    { key: { tenantId: 1, status: 1, completedAt: 1 }, name: "trips_status_completed_idx" },
    { key: { tenantId: 1, importBatchId: 1 }, name: "trips_import_batch_idx", partialFilterExpression: { importBatchId: { $type: "string" } } },
    // The board's "moved today" ($or of these four times): one index per branch.
    { key: { tenantId: 1, dispatchedAt: 1 }, name: "trips_dispatched_idx", partialFilterExpression: { dispatchedAt: { $type: "date" } } },
    { key: { tenantId: 1, startedAt: 1 }, name: "trips_started_idx", partialFilterExpression: { startedAt: { $type: "date" } } },
    { key: { tenantId: 1, arrivedAt: 1 }, name: "trips_arrived_idx", partialFilterExpression: { arrivedAt: { $type: "date" } } },
    { key: { tenantId: 1, completedAt: 1 }, name: "trips_completed_idx", partialFilterExpression: { completedAt: { $type: "date" } } },
    {
      key: { tenantId: 1, lrNumber: 1 },
      name: "trips_tenant_lr_uq",
      unique: true,
      partialFilterExpression: { lrNumber: { $type: "string" }, deletedAt: { $type: "null" } },
    },
    { key: { tenantId: 1, vehicleId: 1 }, name: "trips_vehicle_active_uq", unique: true, partialFilterExpression: underwayVehicle },
    { key: { tenantId: 1, driverId: 1 }, name: "trips_driver_active_uq", unique: true, partialFilterExpression: underwayDriver },
    { key: { tenantId: 1, status: 1, plannedDepartureAt: 1 }, name: "trips_status_idx" },
    // trips_invoice_idx is live and kept as is (changing its options under that name fails startup), but the
    // planner never uses a $type partial index for `invoiceId: "<id>"`; the invoice updates use the $gt one.
    { key: { tenantId: 1, invoiceId: 1 }, name: "trips_invoice_idx", partialFilterExpression: { invoiceId: { $type: "string" } } },
    { key: { tenantId: 1, invoiceId: 1 }, name: "trips_invoice_eq_idx", partialFilterExpression: { invoiceId: { $gt: "" } } },
    // The daily "payment due in 3 days" reminder reads billed trips by due date.
    { key: { tenantId: 1, "billing.dueDate": 1 }, name: "trips_billing_due_idx", partialFilterExpression: { "billing.status": "billed" } },
    { key: { tenantId: 1, vehicleId: 1, plannedDepartureAt: 1 }, name: "trips_vehicle_idx" },
    { key: { tenantId: 1, driverId: 1, plannedDepartureAt: 1 }, name: "trips_driver_idx" },
    { key: { tenantId: 1, customerId: 1, plannedDepartureAt: 1 }, name: "trips_customer_idx" },
    { key: { tenantId: 1, customerId: 1, status: 1, completedAt: 1 }, name: "trips_customer_completed_idx" },
    { key: { tenantId: 1, customerId: 1, _id: -1 }, name: "trips_customer_id_idx" },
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
  indexes: [
    { key: { tripId: 1, seq: 1 }, name: "trip_stops_seq_uq", unique: true },
    { key: { tenantId: 1, kind: 1, name: 1 }, name: "trip_stops_kind_name_idx" },
  ],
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

/** Questions to finance about unpaid trips: one question, one reply, at most one open question per trip. */
defineCollection("payment_questions", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ status: "open", reply: null, repliedBy: null, repliedAt: null }),
  indexes: [
    { key: { tenantId: 1, tripIds: 1 }, name: "payment_questions_open_trip_uq", unique: true, partialFilterExpression: { status: "open" } },
    { key: { tenantId: 1, tripIds: 1, _id: -1 }, name: "payment_questions_trip_idx" },
    { key: { tenantId: 1, status: 1, _id: -1 }, name: "payment_questions_status_idx" },
  ],
});
