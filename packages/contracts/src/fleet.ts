import { z } from "zod";
import { cursorPageQuery, isoDateTime, phoneE164, uuid } from "./common";
import { decimalString, isoDate } from "./master-data";

export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();
export const versioned = { version: z.number().int().min(1) };

// ── Vehicles ────────────────────────────────────────────────────────────────

export const VEHICLE_TYPES = ["lcv", "icv", "hcv", "trailer", "container", "tanker", "reefer", "tipper", "car", "bus", "other"] as const;
export const VEHICLE_TYPE_LABELS: Record<(typeof VEHICLE_TYPES)[number], string> = {
  lcv: "Light commercial (LCV)",
  icv: "Intermediate commercial (ICV)",
  hcv: "Heavy commercial (HCV)",
  trailer: "Trailer",
  container: "Container",
  tanker: "Tanker",
  reefer: "Refrigerated (reefer)",
  tipper: "Tipper",
  car: "Car",
  bus: "Bus",
  other: "Other",
};
export const FUEL_TYPES = ["diesel", "petrol", "cng", "lng", "electric", "hybrid"] as const;
export const OWNERSHIP_TYPES = ["owned", "leased", "market_hire", "attached"] as const;
export const OWNERSHIP_LABELS: Record<(typeof OWNERSHIP_TYPES)[number], string> = {
  owned: "Owned",
  leased: "Leased",
  market_hire: "Market hire",
  attached: "Attached (vendor-owned)",
};
export const VEHICLE_LIFECYCLE = ["active", "inactive", "archived"] as const;
export const VEHICLE_OPERATIONAL = ["available", "assigned", "on_trip", "maintenance"] as const;
export const VEHICLE_DISPLAY_STATUSES = ["available", "assigned", "running", "idle", "maintenance", "offline", "inactive"] as const;

export const vehicleInput = z.object({
  registrationNumber: z.string().trim().min(4).max(20),
  vendorId: uuid,
  branchId: uuid.nullable().optional(),
  vehicleType: z.enum(VEHICLE_TYPES),
  make: optionalText(60),
  model: optionalText(80),
  year: z.number().int().min(1980).max(2100).nullable().optional(),
  capacityTonnes: decimalString(2).nullable().optional(),
  fuelType: z.enum(FUEL_TYPES).default("diesel"),
  tankCapacityLitres: decimalString(1).nullable().optional(),
  chassisNumber: optionalText(40),
  engineNumber: optionalText(40),
  ownership: z.enum(OWNERSHIP_TYPES).default("owned"),
  purchaseDate: isoDate.nullable().optional(),
  purchasePrice: decimalString(2).nullable().optional(),
  lessorName: optionalText(160),
  leaseStart: isoDate.nullable().optional(),
  leaseEnd: isoDate.nullable().optional(),
  leaseMonthlyAmount: decimalString(2).nullable().optional(),
  odometerKm: decimalString(1).nullable().optional(),
  notes: optionalText(2000),
});
export type VehicleInput = z.input<typeof vehicleInput>;
export const vehicleUpdate = vehicleInput.partial().extend(versioned);
export type VehicleUpdate = z.input<typeof vehicleUpdate>;

export const vehicleListQuery = cursorPageQuery.extend({
  search: z.string().trim().max(50).optional(),
  vendorId: uuid.optional(),
  branchId: uuid.optional(),
  vehicleType: z.enum(VEHICLE_TYPES).optional(),
  lifecycle: z.enum(VEHICLE_LIFECYCLE).optional(),
  /** A display status, or "on_trip" for running and idle together. */
  status: z.enum([...VEHICLE_DISPLAY_STATUSES, "on_trip"]).optional(),
  /** With or without a default (assigned) driver. */
  driver: z.enum(["with", "without"]).optional(),
  /** ok = every required document present and in date; attention = anything else. */
  docs: z.enum(["expired", "expiring", "missing", "attention", "ok"]).optional(),
  gps: z.enum(["yes", "no"]).optional(),
});
export type VehicleListQuery = z.input<typeof vehicleListQuery>;

export const vehicleListItem = z.object({
  id: uuid,
  registrationNumber: z.string(),
  vehicleType: z.enum(VEHICLE_TYPES),
  make: z.string().nullable(),
  model: z.string().nullable(),
  vendor: z.object({ id: uuid, name: z.string() }),
  branch: z.object({ id: uuid, name: z.string() }).nullable(),
  driver: z.object({ id: uuid, name: z.string() }).nullable(),
  lifecycleStatus: z.enum(VEHICLE_LIFECYCLE),
  operationalStatus: z.enum(VEHICLE_OPERATIONAL),
  displayStatus: z.enum(VEHICLE_DISPLAY_STATUSES),
  odometerKm: z.string().nullable(),
  hasGps: z.boolean(),
  hasFuelSensor: z.boolean(),
  /** Current documents expired / expiring soon, and required document types (RC, insurance…) not on file. */
  documentAlerts: z.object({ expired: z.number().int(), expiringSoon: z.number().int(), missing: z.number().int() }),
  /** The trip the vehicle is on or loaded for; its driver can differ from the default `driver`. */
  currentTrip: z
    .object({
      id: uuid,
      code: z.string(),
      lrNumber: z.string().nullable(),
      status: z.string(),
      driver: z.object({ id: uuid, name: z.string() }).nullable(),
    })
    .nullable()
    .optional(),
});
export type VehicleListItem = z.infer<typeof vehicleListItem>;

export const vehicleDetail = vehicleListItem.extend({
  year: z.number().int().nullable(),
  capacityTonnes: z.string().nullable(),
  fuelType: z.enum(FUEL_TYPES),
  tankCapacityLitres: z.string().nullable(),
  chassisNumber: z.string().nullable(),
  engineNumber: z.string().nullable(),
  ownership: z.enum(OWNERSHIP_TYPES),
  purchaseDate: z.string().nullable(),
  purchasePrice: z.string().nullable(),
  lessorName: z.string().nullable(),
  leaseStart: z.string().nullable(),
  leaseEnd: z.string().nullable(),
  leaseMonthlyAmount: z.string().nullable(),
  odometerUpdatedAt: isoDateTime.nullable(),
  notes: z.string().nullable(),
  gpsDevice: z.object({ id: uuid, provider: z.string(), identifier: z.string(), since: isoDateTime }).nullable(),
  fuelSensor: z.object({ id: uuid, provider: z.string(), identifier: z.string(), since: isoDateTime }).nullable(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  version: z.number().int(),
});
export type VehicleDetail = z.infer<typeof vehicleDetail>;

export const changeLifecycleRequest = z.object({
  lifecycle: z.enum(VEHICLE_LIFECYCLE),
  reason: z.string().trim().min(3).max(300),
  version: z.number().int().min(1),
});

// ── Drivers ─────────────────────────────────────────────────────────────────

export const DRIVER_STATUSES = ["active", "on_leave", "inactive"] as const;

export const driverInput = z.object({
  vendorId: uuid,
  branchId: uuid.nullable().optional(),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,23}$/, "Use up to 24 letters, digits, '-' or '_'"),
  name: z.string().trim().min(2).max(120),
  phone: phoneE164,
  licenseNumber: z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => v.replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^[A-Z0-9]{6,20}$/, "Enter the licence number without spaces")),
  licenseClass: optionalText(40),
  licenseExpiry: isoDate,
  joiningDate: isoDate.nullable().optional(),
  emergencyContact: z
    .object({ name: z.string().trim().min(2).max(120), phone: phoneE164, relation: optionalText(40) })
    .nullable()
    .optional(),
  notes: optionalText(2000),
});
export type DriverInput = z.input<typeof driverInput>;
export const driverUpdate = driverInput.partial().extend({ status: z.enum(DRIVER_STATUSES).optional(), ...versioned });
export type DriverUpdate = z.input<typeof driverUpdate>;

export const driverListQuery = cursorPageQuery.extend({
  search: z.string().trim().max(60).optional(),
  vendorId: uuid.optional(),
  branchId: uuid.optional(),
  status: z.enum(DRIVER_STATUSES).optional(),
  licence: z.enum(["expired", "expiring_soon"]).optional(),
  /** Has an open vehicle assignment (or not). */
  assignment: z.enum(["assigned", "unassigned"]).optional(),
});
export type DriverListQuery = z.input<typeof driverListQuery>;

export const driverListItem = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  phone: z.string(),
  vendor: z.object({ id: uuid, name: z.string() }),
  branch: z.object({ id: uuid, name: z.string() }).nullable(),
  status: z.enum(DRIVER_STATUSES),
  licenseNumber: z.string(),
  licenseExpiry: z.string(),
  licenseStatus: z.enum(["valid", "expiring_soon", "expired", "no_expiry"]),
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }).nullable(),
  hasAppAccess: z.boolean(),
  performanceScore: z.string().nullable(),
});
export type DriverListItem = z.infer<typeof driverListItem>;

export const driverDetail = driverListItem.extend({
  licenseClass: z.string().nullable(),
  joiningDate: z.string().nullable(),
  emergencyContact: z.object({ name: z.string(), phone: z.string(), relation: z.string().nullable() }).nullable(),
  notes: z.string().nullable(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  version: z.number().int(),
});
export type DriverDetail = z.infer<typeof driverDetail>;

// ── Assignments ─────────────────────────────────────────────────────────────

export const assignDriverRequest = z.object({
  driverId: uuid,
  /** Defaults to now. Past dates allowed for back-filling; future dates are not. */
  startsAt: isoDateTime.optional(),
  reason: optionalText(300),
});
export type AssignDriverRequest = z.input<typeof assignDriverRequest>;
export const endAssignmentRequest = z.object({ endsAt: isoDateTime.optional(), reason: optionalText(300) });

export const assignmentItem = z.object({
  id: uuid,
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }),
  driver: z.object({ id: uuid, name: z.string() }),
  startsAt: isoDateTime,
  endsAt: isoDateTime.nullable(),
  reason: z.string().nullable(),
  assignedBy: z.string().nullable(),
});
export type AssignmentItem = z.infer<typeof assignmentItem>;

// ── Devices ─────────────────────────────────────────────────────────────────

export const DEVICE_KINDS = ["gps", "fuel_sensor"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
export const DEVICE_STATUSES = ["in_stock", "installed", "faulty", "retired"] as const;
export const FUEL_SENSOR_TYPES = ["capacitive", "ultrasonic", "can_bus", "other"] as const;

export const deviceInput = z.object({
  kind: z.enum(DEVICE_KINDS),
  provider: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/, "Use a short provider key, e.g. teltonika"),
  identifier: z.string().trim().min(4).max(40),
  model: optionalText(80),
  simNumber: optionalText(30),
  simProvider: optionalText(60),
  sensorType: z.enum(FUEL_SENSOR_TYPES).nullable().optional(),
  tankCapacityLitres: decimalString(1).nullable().optional(),
  notes: optionalText(1000),
});
export type DeviceInput = z.input<typeof deviceInput>;
export const deviceUpdate = deviceInput.omit({ kind: true }).partial().extend({ status: z.enum(["in_stock", "faulty", "retired"]).optional(), ...versioned });
export type DeviceUpdate = z.input<typeof deviceUpdate>;

export const deviceListQuery = cursorPageQuery.extend({
  kind: z.enum(DEVICE_KINDS).optional(),
  status: z.enum(DEVICE_STATUSES).optional(),
  search: z.string().trim().max(60).optional(),
});

export const deviceItem = z.object({
  id: uuid,
  kind: z.enum(DEVICE_KINDS),
  provider: z.string(),
  identifier: z.string(),
  model: z.string().nullable(),
  simNumber: z.string().nullable(),
  simProvider: z.string().nullable(),
  sensorType: z.string().nullable(),
  tankCapacityLitres: z.string().nullable(),
  status: z.enum(DEVICE_STATUSES),
  vehicle: z.object({ id: uuid, registrationNumber: z.string(), since: isoDateTime }).nullable(),
  notes: z.string().nullable(),
  version: z.number().int(),
});
export type DeviceItem = z.infer<typeof deviceItem>;

export const installDeviceRequest = z.object({ vehicleId: uuid, reason: optionalText(300) });
export const removeDeviceRequest = z.object({ reason: optionalText(300), markFaulty: z.boolean().default(false) });

// ── Documents ───────────────────────────────────────────────────────────────

export const DOCUMENT_OWNER_TYPES = ["vehicle", "driver", "vendor"] as const;
export type DocumentOwnerType = (typeof DOCUMENT_OWNER_TYPES)[number];

export const DOCUMENT_TYPES = {
  vehicle: ["rc", "insurance", "puc", "fitness", "permit_national", "permit_state", "road_tax", "other"],
  driver: ["licence", "id_proof", "medical", "police_verification", "other"],
  vendor: ["gst_certificate", "pan", "agreement", "other"],
} as const satisfies Record<DocumentOwnerType, readonly string[]>;

export const DOCUMENT_TYPE_LABELS: Record<string, string> = {
  rc: "Registration certificate (RC)",
  insurance: "Insurance",
  puc: "Pollution under control (PUC)",
  fitness: "Fitness certificate",
  permit_national: "National permit",
  permit_state: "State permit",
  road_tax: "Road tax",
  licence: "Driving licence",
  id_proof: "Identity proof",
  medical: "Medical certificate",
  police_verification: "Police verification",
  gst_certificate: "GST registration",
  pan: "PAN card",
  agreement: "Agreement / contract",
  other: "Other",
};

/** Documents every active vehicle / driver is expected to have (missing ones are flagged). */
export const REQUIRED_DOCUMENTS: Partial<Record<DocumentOwnerType, readonly string[]>> = {
  vehicle: ["rc", "insurance", "puc", "fitness"],
  driver: ["licence"],
};

export const DOCUMENT_EXPIRY_STATUSES = ["valid", "expiring_soon", "expired", "no_expiry"] as const;

export const documentInput = z
  .object({
    /** Optional client-generated id (UUIDv7), so documents created offline keep their id. */
    id: uuid.optional(),
    ownerType: z.enum(DOCUMENT_OWNER_TYPES),
    ownerId: uuid,
    docType: z.string().trim().max(40),
    number: optionalText(60),
    issuedOn: isoDate.nullable().optional(),
    expiresOn: isoDate.nullable().optional(),
    issuingAuthority: optionalText(120),
    fileId: uuid.nullable().optional(),
    notes: optionalText(1000),
  })
  .refine((d) => (DOCUMENT_TYPES[d.ownerType] as readonly string[]).includes(d.docType), {
    message: "This document type does not apply to the selected record",
    path: ["docType"],
  })
  .refine((d) => !d.issuedOn || !d.expiresOn || d.issuedOn <= d.expiresOn, {
    message: "Expiry must be on or after the issue date",
    path: ["expiresOn"],
  });
export type DocumentInput = z.input<typeof documentInput>;

/** Renewal replaces the current document with a new version; the old one is kept as history. */
export const renewDocumentRequest = z
  .object({
    /** Optional client-generated id for the new version. */
    newId: uuid.optional(),
    number: optionalText(60),
    issuedOn: isoDate.nullable().optional(),
    expiresOn: isoDate.nullable().optional(),
    issuingAuthority: optionalText(120),
    fileId: uuid.nullable().optional(),
    notes: optionalText(1000),
    version: z.number().int().min(1),
  })
  .refine((d) => !d.issuedOn || !d.expiresOn || d.issuedOn <= d.expiresOn, { message: "Expiry must be on or after the issue date", path: ["expiresOn"] });
export type RenewDocumentRequest = z.input<typeof renewDocumentRequest>;

/** Correct the current version in place (no new version). */
export const documentUpdate = z.object({
  number: optionalText(60),
  issuedOn: isoDate.nullable().optional(),
  expiresOn: isoDate.nullable().optional(),
  issuingAuthority: optionalText(120),
  fileId: uuid.nullable().optional(),
  notes: optionalText(1000),
  version: z.number().int().min(1),
});
export type DocumentUpdate = z.infer<typeof documentUpdate>;

export const documentListQuery = cursorPageQuery.extend({
  ownerType: z.enum(DOCUMENT_OWNER_TYPES).optional(),
  ownerId: uuid.optional(),
  expiry: z.enum(DOCUMENT_EXPIRY_STATUSES).optional(),
  docType: z.string().trim().max(40).optional(),
  includeHistory: z.coerce.boolean().default(false),
});
export type DocumentListQuery = z.input<typeof documentListQuery>;

export const documentItem = z.object({
  id: uuid,
  ownerType: z.enum(DOCUMENT_OWNER_TYPES),
  ownerId: uuid,
  ownerLabel: z.string(),
  docType: z.string(),
  number: z.string().nullable(),
  issuedOn: z.string().nullable(),
  expiresOn: z.string().nullable(),
  expiryStatus: z.enum(DOCUMENT_EXPIRY_STATUSES),
  daysToExpiry: z.number().int().nullable(),
  issuingAuthority: z.string().nullable(),
  file: z.object({ id: uuid, fileName: z.string() }).nullable(),
  notes: z.string().nullable(),
  current: z.boolean(),
  createdAt: isoDateTime,
  version: z.number().int(),
});
export type DocumentItem = z.infer<typeof documentItem>;

export const complianceSummary = z.object({
  vehicles: z.object({ valid: z.number().int(), expiringSoon: z.number().int(), expired: z.number().int(), missing: z.number().int() }),
  drivers: z.object({ valid: z.number().int(), expiringSoon: z.number().int(), expired: z.number().int(), missing: z.number().int() }),
});
export type ComplianceSummary = z.infer<typeof complianceSummary>;

// ── Driver app access ───────────────────────────────────────────────────────

export const grantAppAccessResponse = z.object({ userId: uuid, membershipId: uuid });

export const vehicleStats = z.object({
  total: z.number().int(),
  byStatus: z.record(z.enum(VEHICLE_DISPLAY_STATUSES), z.number().int()),
  withoutGps: z.number().int(),
  documentAlerts: z.object({ vehiclesWithExpired: z.number().int(), vehiclesExpiringSoon: z.number().int(), vehiclesMissing: z.number().int(), vehiclesNeedingAttention: z.number().int() }),
});
export type VehicleStats = z.infer<typeof vehicleStats>;

export const driverStats = z.object({
  total: z.number().int(),
  active: z.number().int(),
  assigned: z.number().int(),
  onLeave: z.number().int(),
  licenceExpired: z.number().int(),
  licenceExpiringSoon: z.number().int(),
});
export type DriverStats = z.infer<typeof driverStats>;
