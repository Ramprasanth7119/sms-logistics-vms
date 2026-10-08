import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { actors, syncColumns, timestamps, tsz } from "./columns";
import { branches, customers, devices, drivers, vehicles } from "./fleet";
import { tenants, vendors } from "./identity";

/** PostGIS geography (WGS 84). Written with SQL (ST_GeogFromText); read back as GeoJSON when needed. */
const geography = customType<{ data: string; driverData: string }>({
  dataType: () => "geography(Geometry, 4326)",
});

/** Per-tenant counters for human-readable numbers (trip codes). Updated only by next_tenant_counter(). */
export const tenantCounters = pgTable(
  "tenant_counters",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    key: text("key").notNull(),
    value: bigint("value", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
);

// ── Trips ───────────────────────────────────────────────────────────────────

export const trips = pgTable(
  "trips",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    branchId: uuid("branch_id"),
    /** TRP-2026-000123: unique per tenant, assigned by the server. */
    code: text("code").notNull(),
    /** Lorry receipt (consignment note) number. */
    lrNumber: text("lr_number"),
    ewayBillNumber: text("eway_bill_number"),
    customerId: uuid("customer_id"),
    status: text("status").notNull(),
    /** For on_hold: the status to return to on resume. */
    heldFromStatus: text("held_from_status"),
    /** Current vehicle and driver (history in trip_segments). */
    vehicleId: uuid("vehicle_id"),
    driverId: uuid("driver_id"),
    plannedDepartureAt: tsz("planned_departure_at"),
    expectedArrivalAt: tsz("expected_arrival_at"),
    dispatchedAt: tsz("dispatched_at"),
    startedAt: tsz("started_at"),
    arrivedAt: tsz("arrived_at"),
    completedAt: tsz("completed_at"),
    cancelledAt: tsz("cancelled_at"),
    closeReason: text("close_reason"),
    cargoDescription: text("cargo_description"),
    cargoWeightTonnes: numeric("cargo_weight_tonnes", { precision: 8, scale: 2 }),
    packages: integer("packages"),
    estimatedDistanceKm: numeric("estimated_distance_km", { precision: 9, scale: 1 }),
    actualDistanceKm: numeric("actual_distance_km", { precision: 9, scale: 1 }),
    /** How the actual distance was measured: gps | odometer. */
    distanceSource: text("distance_source"),
    startOdometerKm: numeric("start_odometer_km", { precision: 10, scale: 1 }),
    endOdometerKm: numeric("end_odometer_km", { precision: 10, scale: 1 }),
    rateType: text("rate_type"),
    rateAmount: numeric("rate_amount", { precision: 14, scale: 2 }),
    /** Trip income: from the rate, recalculated with the actual distance / weight on completion. */
    incomeAmount: numeric("income_amount", { precision: 14, scale: 2 }),
    currency: text("currency").notNull().default("INR"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("trips_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("trips_tenant_code_uq").on(t.tenantId, t.code),
    uniqueIndex("trips_tenant_lr_uq").on(t.tenantId, t.lrNumber).where(sql`${t.lrNumber} is not null and ${t.deletedAt} is null`),
    foreignKey({ name: "trips_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    foreignKey({ name: "trips_customer_fk", columns: [t.tenantId, t.customerId], foreignColumns: [customers.tenantId, customers.id] }),
    foreignKey({ name: "trips_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "trips_driver_fk", columns: [t.tenantId, t.driverId], foreignColumns: [drivers.tenantId, drivers.id] }),
    foreignKey({ name: "trips_branch_fk", columns: [t.tenantId, t.branchId], foreignColumns: [branches.tenantId, branches.id] }),
    index("trips_status_idx").on(t.tenantId, t.status, t.plannedDepartureAt),
    index("trips_vehicle_idx").on(t.tenantId, t.vehicleId, t.plannedDepartureAt),
    index("trips_driver_idx").on(t.tenantId, t.driverId, t.plannedDepartureAt),
    index("trips_customer_idx").on(t.tenantId, t.customerId, t.plannedDepartureAt),
    // A vehicle or driver is on at most one trip that is under way.
    uniqueIndex("trips_vehicle_active_uq")
      .on(t.tenantId, t.vehicleId)
      .where(
        sql`${t.deletedAt} is null and (${t.status} in ('dispatched','running','arrived') or (${t.status} = 'on_hold' and ${t.heldFromStatus} in ('dispatched','running','arrived')))`,
      ),
    uniqueIndex("trips_driver_active_uq")
      .on(t.tenantId, t.driverId)
      .where(
        sql`${t.deletedAt} is null and (${t.status} in ('dispatched','running','arrived') or (${t.status} = 'on_hold' and ${t.heldFromStatus} in ('dispatched','running','arrived')))`,
      ),
    check(
      "trips_status_ck",
      sql`${t.status} in ('draft','scheduled','assigned','dispatched','running','arrived','completed','cancelled','aborted','on_hold')`,
    ),
    check("trips_rate_type_ck", sql`${t.rateType} is null or ${t.rateType} in ('fixed','per_km','per_tonne')`),
    check("trips_distance_source_ck", sql`${t.distanceSource} is null or ${t.distanceSource} in ('gps','odometer')`),
    check("trips_times_ck", sql`${t.expectedArrivalAt} is null or ${t.plannedDepartureAt} is null or ${t.expectedArrivalAt} > ${t.plannedDepartureAt}`),
  ],
);

/** Pickup, waypoints and drop, in order. */
export const tripStops = pgTable(
  "trip_stops",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    tripId: uuid("trip_id").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    address: text("address"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    customerSiteId: uuid("customer_site_id"),
    geofenceId: uuid("geofence_id"),
    /** Arrival is detected within this distance of the stop (when it has no geofence). */
    radiusM: integer("radius_m").notNull().default(500),
    plannedAt: tsz("planned_at"),
    arrivedAt: tsz("arrived_at"),
    departedAt: tsz("departed_at"),
    /** manual | gps */
    arrivalSource: text("arrival_source"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "trip_stops_trip_fk", columns: [t.tenantId, t.tripId], foreignColumns: [trips.tenantId, trips.id] }).onDelete("cascade"),
    unique("trip_stops_seq_uq").on(t.tripId, t.seq),
    check("trip_stops_kind_ck", sql`${t.kind} in ('pickup','waypoint','drop')`),
    check("trip_stops_lat_ck", sql`${t.latitude} is null or ${t.latitude} between -90 and 90`),
    check("trip_stops_lng_ck", sql`${t.longitude} is null or ${t.longitude} between -180 and 180`),
    check("trip_stops_radius_ck", sql`${t.radiusM} between 50 and 20000`),
  ],
);

/** The vehicle (and driver) used for each part of a trip: a vehicle swap ends one segment and starts the next. */
export const tripSegments = pgTable(
  "trip_segments",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    tripId: uuid("trip_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    driverId: uuid("driver_id"),
    startsAt: tsz("starts_at").notNull(),
    endsAt: tsz("ends_at"),
    startOdometerKm: numeric("start_odometer_km", { precision: 10, scale: 1 }),
    endOdometerKm: numeric("end_odometer_km", { precision: 10, scale: 1 }),
    startFuelPct: real("start_fuel_pct"),
    endFuelPct: real("end_fuel_pct"),
    /** Validated GPS distance for this segment, set when it ends. */
    gpsDistanceKm: numeric("gps_distance_km", { precision: 9, scale: 1 }),
    endReason: text("end_reason"),
    createdBy: uuid("created_by"),
    endedBy: uuid("ended_by"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "trip_segments_trip_fk", columns: [t.tenantId, t.tripId], foreignColumns: [trips.tenantId, trips.id] }).onDelete("cascade"),
    foreignKey({ name: "trip_segments_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    index("trip_segments_trip_idx").on(t.tripId, t.startsAt),
    index("trip_segments_vehicle_idx").on(t.tenantId, t.vehicleId, t.startsAt),
    check("trip_segments_range_ck", sql`${t.endsAt} is null or ${t.endsAt} >= ${t.startsAt}`),
  ],
);

/** Timeline of a trip: status changes, stops, swaps, notes. Append-only; printed as the trip history. */
export const tripEvents = pgTable(
  "trip_events",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    tripId: uuid("trip_id").notNull(),
    type: text("type").notNull(),
    at: tsz("at").notNull(),
    /** user | gps | system */
    source: text("source").notNull(),
    actorId: uuid("actor_id"),
    actorName: text("actor_name"),
    payload: jsonb("payload").notNull().default({}),
    recordedAt: tsz("recorded_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "trip_events_trip_fk", columns: [t.tenantId, t.tripId], foreignColumns: [trips.tenantId, trips.id] }).onDelete("cascade"),
    index("trip_events_trip_idx").on(t.tripId, t.at),
    check("trip_events_source_ck", sql`${t.source} in ('user','gps','system')`),
  ],
);

// ── Geofences ───────────────────────────────────────────────────────────────

export const geofences = pgTable(
  "geofences",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    /** Null: applies to every vendor's vehicles. */
    vendorId: uuid("vendor_id"),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    shape: text("shape").notNull(),
    centerLat: doublePrecision("center_lat").notNull(),
    centerLng: doublePrecision("center_lng").notNull(),
    radiusM: integer("radius_m"),
    /** Polygon ring as [[lng, lat], …] (GeoJSON order), closed by the server. */
    polygon: jsonb("polygon"),
    /** Circle or polygon as a geography, for containment tests. */
    area: geography("area").notNull(),
    customerSiteId: uuid("customer_site_id"),
    branchId: uuid("branch_id"),
    /** Raise a dwell event after this many minutes inside. */
    dwellMinutes: integer("dwell_minutes"),
    /** Entering is unauthorized (restricted zone). */
    restricted: boolean("restricted").notNull().default(false),
    status: text("status").notNull().default("active"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("geofences_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "geofences_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    index("geofences_area_gix").using("gist", t.area),
    check("geofences_kind_ck", sql`${t.kind} in ('depot','customer_site','pickup','delivery','fuel_station','parking','restricted','other')`),
    check("geofences_shape_ck", sql`${t.shape} in ('circle','polygon')`),
    check("geofences_circle_ck", sql`${t.shape} <> 'circle' or ${t.radiusM} between 25 and 50000`),
    check("geofences_polygon_ck", sql`${t.shape} <> 'polygon' or ${t.polygon} is not null`),
    check("geofences_status_ck", sql`${t.status} in ('active','inactive')`),
    check("geofences_dwell_ck", sql`${t.dwellMinutes} is null or ${t.dwellMinutes} between 1 and 10080`),
  ],
);

export const geofenceEvents = pgTable(
  "geofence_events",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    geofenceId: uuid("geofence_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    tripId: uuid("trip_id"),
    type: text("type").notNull(),
    at: tsz("at").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    /** Seconds inside the geofence (exit and dwell events). */
    durationS: integer("duration_s"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "geofence_events_geofence_fk", columns: [t.tenantId, t.geofenceId], foreignColumns: [geofences.tenantId, geofences.id] }),
    index("geofence_events_vehicle_idx").on(t.tenantId, t.vehicleId, t.at),
    index("geofence_events_geofence_idx").on(t.tenantId, t.geofenceId, t.at),
    check("geofence_events_type_ck", sql`${t.type} in ('enter','exit','dwell','unauthorized_entry')`),
  ],
);

// ── GPS ─────────────────────────────────────────────────────────────────────

/**
 * A tenant's connection to a GPS provider. The provider calls our webhook with the account's
 * token; only its SHA-256 hash is stored.
 */
export const gpsAccounts = pgTable(
  "gps_accounts",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    provider: text("provider").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** Last 4 characters, to recognise the token in the UI. */
    tokenHint: text("token_hint").notNull(),
    status: text("status").notNull().default("active"),
    lastSeenAt: tsz("last_seen_at"),
    lastError: text("last_error"),
    lastErrorAt: tsz("last_error_at"),
    pointsReceived: bigint("points_received", { mode: "number" }).notNull().default(0),
    ...actors,
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("gps_accounts_token_uq").on(t.tokenHash),
    index("gps_accounts_tenant_idx").on(t.tenantId),
    check("gps_accounts_status_ck", sql`${t.status} in ('active','disabled')`),
  ],
);

/**
 * GPS history, one row per position. Partitioned by month (see migration); duplicates of the same
 * vehicle and timestamp are dropped by the primary key.
 */
export const telemetryPoints = pgTable(
  "telemetry_points",
  {
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    deviceId: uuid("device_id"),
    ts: tsz("ts").notNull(),
    receivedAt: tsz("received_at").notNull().defaultNow(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    speedKph: real("speed_kph"),
    heading: real("heading"),
    ignition: boolean("ignition"),
    odometerKm: numeric("odometer_km", { precision: 10, scale: 1 }),
    fuelLevelPct: real("fuel_level_pct"),
    provider: text("provider").notNull(),
    /** ok | jump (implausible movement) | late (older than the vehicle's last position). Invalid coordinates are not stored. */
    quality: text("quality").notNull().default("ok"),
  },
  (t) => [primaryKey({ columns: [t.vehicleId, t.ts] }), index("telemetry_points_tenant_ts_idx").on(t.tenantId, t.ts)],
);

/** Latest known position and state of each vehicle (one row per vehicle with GPS). */
export const vehicleStates = pgTable(
  "vehicle_states",
  {
    vehicleId: uuid("vehicle_id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    deviceId: uuid("device_id"),
    provider: text("provider"),
    /** Device time of the last valid position. */
    lastAt: tsz("last_at").notNull(),
    receivedAt: tsz("received_at").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    speedKph: real("speed_kph"),
    heading: real("heading"),
    ignition: boolean("ignition"),
    odometerKm: numeric("odometer_km", { precision: 10, scale: 1 }),
    fuelLevelPct: real("fuel_level_pct"),
    /** moving | idle (engine on, not moving) | stopped (engine off) */
    motion: text("motion").notNull(),
    motionSince: tsz("motion_since").notNull(),
    /** online | stale | offline (no position for a while) */
    connectivity: text("connectivity").notNull().default("online"),
    insideGeofences: jsonb("inside_geofences").notNull().default({}),
    /** Alert engine memory: when a condition started holding (overspeed, custom rules, …). */
    alertState: jsonb("alert_state").notNull().default({}),
    lastInvalidAt: tsz("last_invalid_at"),
    lastInvalidReason: text("last_invalid_reason"),
    updatedAt: tsz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "vehicle_states_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "vehicle_states_device_fk", columns: [t.tenantId, t.deviceId], foreignColumns: [devices.tenantId, devices.id] }),
    index("vehicle_states_tenant_idx").on(t.tenantId, t.connectivity),
    check("vehicle_states_motion_ck", sql`${t.motion} in ('moving','idle','stopped')`),
    check("vehicle_states_connectivity_ck", sql`${t.connectivity} in ('online','stale','offline')`),
  ],
);
