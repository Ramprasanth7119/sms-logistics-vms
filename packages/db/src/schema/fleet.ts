import { sql } from "drizzle-orm";
import {
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { actors, syncColumns, timestamps, tsz } from "./columns";
import { tenants, users, vendors } from "./identity";
import { files } from "./platform";

/** Operating locations of the tenant (e.g. Mumbai Central, Pune). Vehicles and drivers have a home branch. */
export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    address: jsonb("address").notNull().default({}),
    /** State GST registration used when invoicing from this branch (Phase 6). */
    gstin: text("gstin"),
    phone: text("phone"),
    status: text("status").notNull().default("active"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("branches_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("branches_tenant_code_uq").on(t.tenantId, t.code).where(sql`${t.deletedAt} is null`),
    check("branches_status_ck", sql`${t.status} in ('active', 'inactive')`),
  ],
);

/** Customers are tenant-wide (any vendor may run trips for them). */
export const customers = pgTable(
  "customers",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    legalName: text("legal_name"),
    gstin: text("gstin"),
    pan: text("pan"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    contactEmail: text("contact_email"),
    billingAddress: jsonb("billing_address").notNull().default({}),
    paymentTermsDays: integer("payment_terms_days").notNull().default(30),
    notes: text("notes"),
    status: text("status").notNull().default("active"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("customers_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("customers_tenant_code_uq").on(t.tenantId, t.code).where(sql`${t.deletedAt} is null`),
    check("customers_status_ck", sql`${t.status} in ('active', 'inactive')`),
  ],
);

export const customerSites = pgTable(
  "customer_sites",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    customerId: uuid("customer_id").notNull(),
    name: text("name").notNull(),
    address: jsonb("address").notNull().default({}),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    foreignKey({ name: "customer_sites_customer_fk", columns: [t.tenantId, t.customerId], foreignColumns: [customers.tenantId, customers.id] }),
    index("customer_sites_customer_idx").on(t.tenantId, t.customerId),
    check("customer_sites_lat_ck", sql`${t.latitude} is null or ${t.latitude} between -90 and 90`),
    check("customer_sites_lng_ck", sql`${t.longitude} is null or ${t.longitude} between -180 and 180`),
  ],
);

/** Parties the tenant pays: fuel stations, workshops, tyre dealers, insurers… Tenant-wide. */
export const suppliers = pgTable(
  "suppliers",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    types: text("types").array().notNull(),
    gstin: text("gstin"),
    pan: text("pan"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    contactEmail: text("contact_email"),
    address: jsonb("address").notNull().default({}),
    notes: text("notes"),
    status: text("status").notNull().default("active"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("suppliers_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("suppliers_tenant_code_uq").on(t.tenantId, t.code).where(sql`${t.deletedAt} is null`),
    check("suppliers_status_ck", sql`${t.status} in ('active', 'inactive')`),
  ],
);

export const vehicles = pgTable(
  "vehicles",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    branchId: uuid("branch_id"),
    registrationNumber: text("registration_number").notNull(),
    vehicleType: text("vehicle_type").notNull(),
    make: text("make"),
    model: text("model"),
    year: integer("year"),
    capacityTonnes: numeric("capacity_tonnes", { precision: 8, scale: 2 }),
    fuelType: text("fuel_type").notNull().default("diesel"),
    tankCapacityLitres: numeric("tank_capacity_litres", { precision: 8, scale: 1 }),
    chassisNumber: text("chassis_number"),
    engineNumber: text("engine_number"),
    ownership: text("ownership").notNull().default("owned"),
    purchaseDate: date("purchase_date"),
    purchasePrice: numeric("purchase_price", { precision: 14, scale: 2 }),
    lessorName: text("lessor_name"),
    leaseStart: date("lease_start"),
    leaseEnd: date("lease_end"),
    leaseMonthlyAmount: numeric("lease_monthly_amount", { precision: 14, scale: 2 }),
    odometerKm: numeric("odometer_km", { precision: 12, scale: 1 }),
    odometerUpdatedAt: tsz("odometer_updated_at"),
    lifecycleStatus: text("lifecycle_status").notNull().default("active"),
    operationalStatus: text("operational_status").notNull().default("available"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("vehicles_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "vehicles_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    foreignKey({ name: "vehicles_branch_fk", columns: [t.tenantId, t.branchId], foreignColumns: [branches.tenantId, branches.id] }),
    uniqueIndex("vehicles_tenant_registration_uq").on(t.tenantId, t.registrationNumber).where(sql`${t.deletedAt} is null`),
    index("vehicles_vendor_idx").on(t.tenantId, t.vendorId),
    check("vehicles_type_ck", sql`${t.vehicleType} in ('lcv','icv','hcv','trailer','container','tanker','reefer','tipper','car','bus','other')`),
    check("vehicles_fuel_ck", sql`${t.fuelType} in ('diesel','petrol','cng','lng','electric','hybrid')`),
    check("vehicles_ownership_ck", sql`${t.ownership} in ('owned','leased','market_hire','attached')`),
    check("vehicles_lifecycle_ck", sql`${t.lifecycleStatus} in ('active','inactive','archived')`),
    check("vehicles_operational_ck", sql`${t.operationalStatus} in ('available','assigned','on_trip','maintenance')`),
    check("vehicles_year_ck", sql`${t.year} is null or ${t.year} between 1980 and 2100`),
    check("vehicles_odometer_ck", sql`${t.odometerKm} is null or ${t.odometerKm} >= 0`),
    check("vehicles_lease_ck", sql`${t.leaseStart} is null or ${t.leaseEnd} is null or ${t.leaseStart} <= ${t.leaseEnd}`),
  ],
);

export const drivers = pgTable(
  "drivers",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    branchId: uuid("branch_id"),
    code: text("code").notNull(),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    licenseNumber: text("license_number").notNull(),
    licenseClass: text("license_class"),
    licenseExpiry: date("license_expiry").notNull(),
    joiningDate: date("joining_date"),
    emergencyContact: jsonb("emergency_contact"),
    /** Linked sign-in account for the driver app (role: driver, scope: self). */
    userId: uuid("user_id").references(() => users.id),
    performanceScore: numeric("performance_score", { precision: 5, scale: 2 }),
    status: text("status").notNull().default("active"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("drivers_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "drivers_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    foreignKey({ name: "drivers_branch_fk", columns: [t.tenantId, t.branchId], foreignColumns: [branches.tenantId, branches.id] }),
    uniqueIndex("drivers_tenant_code_uq").on(t.tenantId, t.code).where(sql`${t.deletedAt} is null`),
    uniqueIndex("drivers_tenant_licence_uq").on(t.tenantId, t.licenseNumber).where(sql`${t.deletedAt} is null`),
    uniqueIndex("drivers_tenant_user_uq").on(t.tenantId, t.userId).where(sql`${t.userId} is not null`),
    index("drivers_vendor_idx").on(t.tenantId, t.vendorId),
    check("drivers_status_ck", sql`${t.status} in ('active','on_leave','inactive')`),
  ],
);

/**
 * Who drove which vehicle, when. Overlaps are rejected by exclusion constraints (migration):
 * a vehicle has one driver at a time and a driver one vehicle at a time.
 */
export const vehicleDriverAssignments = pgTable(
  "vehicle_driver_assignments",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    driverId: uuid("driver_id").notNull(),
    startsAt: tsz("starts_at").notNull(),
    endsAt: tsz("ends_at"),
    reason: text("reason"),
    assignedBy: uuid("assigned_by"),
    endedBy: uuid("ended_by"),
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    foreignKey({ name: "vda_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "vda_driver_fk", columns: [t.tenantId, t.driverId], foreignColumns: [drivers.tenantId, drivers.id] }),
    index("vda_vehicle_idx").on(t.tenantId, t.vehicleId, t.startsAt),
    index("vda_driver_idx").on(t.tenantId, t.driverId, t.startsAt),
    check("vda_range_ck", sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
  ],
);

/** GPS trackers and fuel sensors. Tenant stock; vendor_id follows the vehicle the device is installed in. */
export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id"),
    kind: text("kind").notNull(),
    provider: text("provider").notNull(),
    identifier: text("identifier").notNull(),
    model: text("model"),
    simNumber: text("sim_number"),
    simProvider: text("sim_provider"),
    sensorType: text("sensor_type"),
    tankCapacityLitres: numeric("tank_capacity_litres", { precision: 8, scale: 1 }),
    status: text("status").notNull().default("in_stock"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("devices_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "devices_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    // A provider's device id is unique across the whole platform: telemetry is routed by it.
    uniqueIndex("devices_provider_identifier_uq").on(t.provider, t.identifier).where(sql`${t.deletedAt} is null`),
    check("devices_kind_ck", sql`${t.kind} in ('gps','fuel_sensor')`),
    check("devices_status_ck", sql`${t.status} in ('in_stock','installed','faulty','retired')`),
  ],
);

export const deviceAssignments = pgTable(
  "device_assignments",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    deviceId: uuid("device_id").notNull(),
    deviceKind: text("device_kind").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    startsAt: tsz("starts_at").notNull(),
    endsAt: tsz("ends_at"),
    reason: text("reason"),
    assignedBy: uuid("assigned_by"),
    endedBy: uuid("ended_by"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "da_device_fk", columns: [t.tenantId, t.deviceId], foreignColumns: [devices.tenantId, devices.id] }),
    foreignKey({ name: "da_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    index("da_vehicle_idx").on(t.tenantId, t.vehicleId, t.startsAt),
    check("da_kind_ck", sql`${t.deviceKind} in ('gps','fuel_sensor')`),
    check("da_range_ck", sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
  ],
);

/**
 * Vehicle, driver and vendor documents. Renewing creates a new row and marks the previous one
 * superseded, so the history of every RC, policy or licence is kept.
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id"),
    ownerType: text("owner_type").notNull(),
    ownerId: uuid("owner_id").notNull(),
    docType: text("doc_type").notNull(),
    number: text("number"),
    issuedOn: date("issued_on"),
    expiresOn: date("expires_on"),
    issuingAuthority: text("issuing_authority"),
    fileId: uuid("file_id"),
    notes: text("notes"),
    supersedesId: uuid("supersedes_id"),
    isCurrent: integer("is_current").notNull().default(1),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("documents_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "documents_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    foreignKey({ name: "documents_file_fk", columns: [t.tenantId, t.fileId], foreignColumns: [files.tenantId, files.id] }),
    index("documents_owner_idx").on(t.tenantId, t.ownerType, t.ownerId),
    index("documents_expiry_idx").on(t.tenantId, t.expiresOn).where(sql`${t.isCurrent} = 1 and ${t.deletedAt} is null`),
    // Only one current document of each type per owner.
    uniqueIndex("documents_current_uq")
      .on(t.tenantId, t.ownerType, t.ownerId, t.docType)
      .where(sql`${t.isCurrent} = 1 and ${t.deletedAt} is null and ${t.docType} <> 'other'`),
    check("documents_owner_ck", sql`${t.ownerType} in ('vehicle','driver','vendor')`),
    check("documents_dates_ck", sql`${t.issuedOn} is null or ${t.expiresOn} is null or ${t.issuedOn} <= ${t.expiresOn}`),
    check("documents_current_ck", sql`${t.isCurrent} in (0, 1)`),
  ],
);
