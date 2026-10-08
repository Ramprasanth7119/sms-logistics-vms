import { sql } from "drizzle-orm";
import { boolean, check, doublePrecision, foreignKey, index, jsonb, numeric, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { actors, syncColumns, timestamps, tsz } from "./columns";
import { drivers, suppliers, vehicles } from "./fleet";
import { vendors } from "./identity";
import { files } from "./platform";
import { trips } from "./tracking";

/** A fuel fill: entered by hand, from a bill, or created from a sensor-detected refill. */
export const fuelTransactions = pgTable(
  "fuel_transactions",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    driverId: uuid("driver_id"),
    tripId: uuid("trip_id"),
    filledAt: tsz("filled_at").notNull(),
    litres: numeric("litres", { precision: 8, scale: 2 }).notNull(),
    pricePerLitre: numeric("price_per_litre", { precision: 8, scale: 2 }),
    totalCost: numeric("total_cost", { precision: 12, scale: 2 }).notNull(),
    fuelType: text("fuel_type").notNull().default("diesel"),
    stationName: text("station_name"),
    supplierId: uuid("supplier_id"),
    odometerKm: numeric("odometer_km", { precision: 10, scale: 1 }),
    fullTank: boolean("full_tank").notNull().default(true),
    paymentMode: text("payment_mode").notNull().default("fleet_card"),
    billNumber: text("bill_number"),
    /** manual | bill | sensor */
    source: text("source").notNull(),
    receiptFileId: uuid("receipt_file_id"),
    status: text("status").notNull().default("pending"),
    approvedBy: uuid("approved_by"),
    approvedAt: tsz("approved_at"),
    rejectReason: text("reject_reason"),
    /** Checks that did not block saving: over_capacity, odometer_behind, price_unusual, no_sensor_rise. */
    flags: jsonb("flags").notNull().default([]),
    /** Sensor-detected refill this fill was matched to. */
    fuelEventId: uuid("fuel_event_id"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("fuel_transactions_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "fuel_tx_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    foreignKey({ name: "fuel_tx_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "fuel_tx_driver_fk", columns: [t.tenantId, t.driverId], foreignColumns: [drivers.tenantId, drivers.id] }),
    foreignKey({ name: "fuel_tx_trip_fk", columns: [t.tenantId, t.tripId], foreignColumns: [trips.tenantId, trips.id] }),
    foreignKey({ name: "fuel_tx_supplier_fk", columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
    foreignKey({ name: "fuel_tx_receipt_fk", columns: [t.tenantId, t.receiptFileId], foreignColumns: [files.tenantId, files.id] }),
    index("fuel_tx_vehicle_idx").on(t.tenantId, t.vehicleId, t.filledAt),
    index("fuel_tx_status_idx").on(t.tenantId, t.status, t.filledAt),
    check("fuel_tx_litres_ck", sql`${t.litres} > 0 and ${t.litres} <= 2000`),
    check("fuel_tx_cost_ck", sql`${t.totalCost} >= 0`),
    check("fuel_tx_source_ck", sql`${t.source} in ('manual','bill','sensor')`),
    check("fuel_tx_status_ck", sql`${t.status} in ('pending','approved','rejected')`),
    check("fuel_tx_payment_ck", sql`${t.paymentMode} in ('cash','card','fleet_card','credit','upi')`),
    check("fuel_tx_fuel_type_ck", sql`${t.fuelType} in ('diesel','petrol','cng','lng','electric')`),
  ],
);

/**
 * Changes in tank level detected from sensor readings (refills, sudden drops) and other fuel
 * anomalies, with how they were resolved.
 */
export const fuelEvents = pgTable(
  "fuel_events",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    tripId: uuid("trip_id"),
    /** refill | drop | refill_without_bill | bill_without_refill | abnormal_mileage */
    type: text("type").notNull(),
    detectedAt: tsz("detected_at").notNull(),
    litresBefore: numeric("litres_before", { precision: 8, scale: 1 }),
    litresAfter: numeric("litres_after", { precision: 8, scale: 1 }),
    /** Positive for a rise, negative for a drop. */
    deltaLitres: numeric("delta_litres", { precision: 8, scale: 1 }),
    /** The vehicle was standing still (a drop while stationary suggests theft). */
    stationary: boolean("stationary"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    transactionId: uuid("transaction_id"),
    /** open | matched | explained | confirmed */
    status: text("status").notNull().default("open"),
    resolution: text("resolution"),
    resolvedBy: uuid("resolved_by"),
    resolvedAt: tsz("resolved_at"),
    details: jsonb("details").notNull().default({}),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "fuel_events_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    index("fuel_events_vehicle_idx").on(t.tenantId, t.vehicleId, t.detectedAt),
    index("fuel_events_status_idx").on(t.tenantId, t.status, t.detectedAt),
    check("fuel_events_type_ck", sql`${t.type} in ('refill','drop','refill_without_bill','bill_without_refill','abnormal_mileage')`),
    check("fuel_events_status_ck", sql`${t.status} in ('open','matched','explained','confirmed')`),
  ],
);
