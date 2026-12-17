import "server-only";
import { defineCollection } from "@/server/core/mongo";

// Port of packages/db/src/schema/fuel.ts + migrations 0012_fuel.sql / 0013_fuel_security.sql.
// Both tables: USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id)),
// set_updated_at trigger (timestamps), and the fuel_transactions sync trigger ('fuel', vendor_id).

/** A fuel fill: entered by hand, from a bill, or created from a sensor-detected refill. */
defineCollection("fuel_transactions", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  sync: { entity: "fuel", vendorMode: "vendorId", wide: false },
  defaults: () => ({
    driverId: null,
    tripId: null,
    pricePerLitre: null,
    fuelType: "diesel",
    stationName: null,
    supplierId: null,
    odometerKm: null,
    fullTank: true,
    paymentMode: "fleet_card",
    billNumber: null,
    receiptFileId: null,
    status: "pending",
    approvedBy: null,
    approvedAt: null,
    rejectReason: null,
    /** Checks that did not block saving: over_capacity, odometer_behind, price_unusual, no_sensor_rise. */
    flags: [],
    /** Sensor-detected refill this fill was matched to. */
    fuelEventId: null,
    latitude: null,
    longitude: null,
    notes: null,
    createdBy: null,
    updatedBy: null,
    version: 1,
    deletedAt: null,
  }),
  indexes: [
    { name: "fuel_tx_vehicle_idx", key: { tenantId: 1, vehicleId: 1, filledAt: 1 } },
    { name: "fuel_tx_status_idx", key: { tenantId: 1, status: 1, filledAt: 1 } },
    { name: "fuel_tx_bill_idx", key: { tenantId: 1, billNumber: 1 }, partialFilterExpression: { billNumber: { $type: "string" } } },
    { name: "fuel_tx_trip_idx", key: { tenantId: 1, tripId: 1 }, partialFilterExpression: { tripId: { $type: "string" } } },
    { name: "fuel_tx_import_batch_idx", key: { tenantId: 1, importBatchId: 1 }, partialFilterExpression: { importBatchId: { $type: "string" } } },
    // One live record per bill and truck, even when two people save the same bill at once.
    {
      name: "fuel_tx_bill_uq",
      key: { tenantId: 1, vehicleId: 1, billNumber: 1 },
      unique: true,
      partialFilterExpression: { billNumber: { $type: "string" }, status: { $in: ["pending", "approved"] } },
    },
  ],
});

/**
 * Changes in tank level detected from sensor readings (refills, sudden drops) and other fuel
 * anomalies, with how they were resolved.
 */
defineCollection("fuel_events", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    tripId: null,
    litresBefore: null,
    litresAfter: null,
    /** Positive for a rise, negative for a drop. */
    deltaLitres: null,
    /** The vehicle was standing still (a drop while stationary suggests theft). */
    stationary: null,
    latitude: null,
    longitude: null,
    transactionId: null,
    /** open | matched | explained | confirmed */
    status: "open",
    resolution: null,
    resolvedBy: null,
    resolvedAt: null,
    details: {},
  }),
  indexes: [
    { name: "fuel_events_vehicle_idx", key: { tenantId: 1, vehicleId: 1, detectedAt: 1 } },
    { name: "fuel_events_status_idx", key: { tenantId: 1, status: 1, detectedAt: 1 } },
  ],
});
