import "server-only";
import { type Doc, defineCollection } from "../../core/mongo";

// Port of the fleet tables (packages/db/src/schema/fleet.ts, migrations 0004_fleet.sql,
// 0005_fleet_security.sql, 0006_branches.sql, 0009_sync_triggers.sql).
//
// Exclusion constraints (btree_gist, no overlapping assignment periods) become partial unique
// indexes over the open assignment (ends_at IS NULL), plus an in-transaction overlap check in the
// services for closed periods. The partial unique index documents_current_uq excluded doc_type
// 'other', which a MongoDB partial filter cannot express: documents carry a `currentUnique` flag
// (is_current = 1 AND deleted_at IS NULL AND doc_type <> 'other') maintained by DocumentsService.

const NOT_DELETED = { deletedAt: { $type: "null" } };
const OPEN = { endsAt: { $type: "null" } };

/** actors + syncColumns defaults. */
const tracked = () => ({ createdBy: null, updatedBy: null, version: 1, deletedAt: null });

export interface VehicleRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  branchId: string | null;
  registrationNumber: string;
  vehicleType: string;
  make: string | null;
  model: string | null;
  year: number | null;
  capacityTonnes: string | null;
  fuelType: string;
  tankCapacityLitres: string | null;
  chassisNumber: string | null;
  engineNumber: string | null;
  ownership: string;
  purchaseDate: string | null;
  purchasePrice: string | null;
  lessorName: string | null;
  leaseStart: string | null;
  leaseEnd: string | null;
  leaseMonthlyAmount: string | null;
  odometerKm: string | null;
  odometerUpdatedAt: Date | null;
  lifecycleStatus: string;
  operationalStatus: string;
  notes: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface DriverRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  branchId: string | null;
  code: string;
  name: string;
  phone: string;
  licenseNumber: string;
  licenseClass: string | null;
  licenseExpiry: string;
  joiningDate: string | null;
  emergencyContact: unknown;
  userId: string | null;
  performanceScore: string | null;
  status: string;
  notes: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface AssignmentRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  vehicleId: string;
  driverId: string;
  startsAt: Date;
  endsAt: Date | null;
  reason: string | null;
  assignedBy: string | null;
  endedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

export interface DeviceRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string | null;
  kind: string;
  provider: string;
  identifier: string;
  model: string | null;
  simNumber: string | null;
  simProvider: string | null;
  sensorType: string | null;
  tankCapacityLitres: string | null;
  status: string;
  notes: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface DeviceAssignmentRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  deviceId: string;
  deviceKind: string;
  vehicleId: string;
  startsAt: Date;
  endsAt: Date | null;
  reason: string | null;
  assignedBy: string | null;
  endedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string | null;
  ownerType: string;
  ownerId: string;
  docType: string;
  number: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  issuingAuthority: string | null;
  fileId: string | null;
  notes: string | null;
  supersedesId: string | null;
  /** 1 = current version, 0 = superseded (integer, as in the old schema). */
  isCurrent: number;
  /** Helper for documents_current_uq: isCurrent = 1, not deleted, docType <> 'other'. */
  currentUnique: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

defineCollection("vehicles", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    branchId: null,
    make: null,
    model: null,
    year: null,
    capacityTonnes: null,
    fuelType: "diesel",
    tankCapacityLitres: null,
    chassisNumber: null,
    engineNumber: null,
    ownership: "owned",
    purchaseDate: null,
    purchasePrice: null,
    lessorName: null,
    leaseStart: null,
    leaseEnd: null,
    leaseMonthlyAmount: null,
    odometerKm: null,
    odometerUpdatedAt: null,
    // Board: last reported place (free text, until GPS reports it) and when.
    currentLocation: null,
    currentLocationAt: null,
    lifecycleStatus: "active",
    operationalStatus: "available",
    notes: null,
    ...tracked(),
  }),
  sync: { entity: "vehicle", vendorMode: "vendorId", wide: false },
  indexes: [
    { key: { tenantId: 1, registrationNumber: 1 }, name: "vehicles_tenant_registration_uq", unique: true, partialFilterExpression: NOT_DELETED },
    { key: { tenantId: 1, vendorId: 1 }, name: "vehicles_vendor_idx" },
  ],
});

defineCollection("drivers", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    branchId: null,
    licenseClass: null,
    joiningDate: null,
    emergencyContact: null,
    userId: null,
    performanceScore: null,
    status: "active",
    notes: null,
    ...tracked(),
  }),
  sync: { entity: "driver", vendorMode: "vendorId", wide: false },
  indexes: [
    { key: { tenantId: 1, code: 1 }, name: "drivers_tenant_code_uq", unique: true, partialFilterExpression: NOT_DELETED },
    { key: { tenantId: 1, licenseNumber: 1 }, name: "drivers_tenant_licence_uq", unique: true, partialFilterExpression: NOT_DELETED },
    { key: { tenantId: 1, userId: 1 }, name: "drivers_tenant_user_uq", unique: true, partialFilterExpression: { userId: { $type: "string" } } },
    { key: { tenantId: 1, vendorId: 1 }, name: "drivers_vendor_idx" },
  ],
});

defineCollection("vehicle_driver_assignments", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({ endsAt: null, reason: null, assignedBy: null, endedBy: null, version: 1 }),
  // sync_dependent_trigger: the vehicle and the driver show the assignment.
  sync: {
    entity: "vehicle_driver_assignment",
    vendorMode: "vendorId",
    wide: false,
    onlyDependents: true,
    dependents: (d) => [
      { entity: "vehicle", id: String(d.vehicleId), vendorId: (d.vendorId as string | null) ?? null, wide: false },
      { entity: "driver", id: String(d.driverId), vendorId: (d.vendorId as string | null) ?? null, wide: false },
    ],
  },
  indexes: [
    { key: { tenantId: 1, vehicleId: 1, startsAt: 1 }, name: "vda_vehicle_idx" },
    { key: { tenantId: 1, driverId: 1, startsAt: 1 }, name: "vda_driver_idx" },
    // EXCLUDE (vehicle_id, period) / (driver_id, period): at most one open assignment each.
    { key: { tenantId: 1, vehicleId: 1 }, name: "vda_vehicle_no_overlap", unique: true, partialFilterExpression: OPEN },
    { key: { tenantId: 1, driverId: 1 }, name: "vda_driver_no_overlap", unique: true, partialFilterExpression: OPEN },
  ],
});

defineCollection("devices", {
  policy: { kind: "tenantVendorOrTenant" },
  timestamps: true,
  defaults: () => ({
    vendorId: null,
    model: null,
    simNumber: null,
    simProvider: null,
    sensorType: null,
    tankCapacityLitres: null,
    status: "in_stock",
    notes: null,
    ...tracked(),
  }),
  sync: { entity: "device", vendorMode: "vendorId", wide: false },
  indexes: [
    // A provider's device id is unique across the whole platform: telemetry is routed by it.
    { key: { provider: 1, identifier: 1 }, name: "devices_provider_identifier_uq", unique: true, partialFilterExpression: NOT_DELETED },
  ],
});

defineCollection("device_assignments", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({ endsAt: null, reason: null, assignedBy: null, endedBy: null }),
  sync: {
    entity: "device_assignment",
    vendorMode: "vendorId",
    wide: false,
    onlyDependents: true,
    dependents: (d) => [{ entity: "vehicle", id: String(d.vehicleId), vendorId: (d.vendorId as string | null) ?? null, wide: false }],
  },
  indexes: [
    { key: { tenantId: 1, vehicleId: 1, startsAt: 1 }, name: "da_vehicle_idx" },
    // A device is in one vehicle at a time; a vehicle has one GPS device and one fuel sensor at a time.
    { key: { tenantId: 1, deviceId: 1 }, name: "da_device_no_overlap", unique: true, partialFilterExpression: OPEN },
    { key: { tenantId: 1, vehicleId: 1, deviceKind: 1 }, name: "da_vehicle_kind_no_overlap", unique: true, partialFilterExpression: OPEN },
  ],
});

defineCollection("documents", {
  policy: { kind: "tenantVendorOrTenant" },
  timestamps: true,
  defaults: () => ({
    vendorId: null,
    number: null,
    issuedOn: null,
    expiresOn: null,
    issuingAuthority: null,
    fileId: null,
    notes: null,
    supersedesId: null,
    isCurrent: 1,
    currentUnique: false,
    ...tracked(),
  }),
  sync: {
    entity: "document",
    vendorMode: "vendorId",
    wide: false,
    // Document alerts are shown on the owning vehicle / driver.
    dependents: (d) =>
      d.ownerType === "vehicle" || d.ownerType === "driver"
        ? [{ entity: String(d.ownerType), id: String(d.ownerId), vendorId: (d.vendorId as string | null) ?? null, wide: false }]
        : [],
  },
  indexes: [
    { key: { tenantId: 1, ownerType: 1, ownerId: 1 }, name: "documents_owner_idx" },
    { key: { tenantId: 1, expiresOn: 1 }, name: "documents_expiry_idx", partialFilterExpression: { isCurrent: 1, deletedAt: { $type: "null" } } },
    // Only one current document of each type per owner.
    {
      key: { tenantId: 1, ownerType: 1, ownerId: 1, docType: 1 },
      name: "documents_current_uq",
      unique: true,
      partialFilterExpression: { currentUnique: true },
    },
  ],
});
