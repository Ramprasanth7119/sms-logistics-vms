import type {
  BranchItem,
  CustomerDetail,
  DeviceItem,
  DocumentItem,
  DriverDetail,
  SupplierDetail,
  SyncEntity,
  VehicleDetail,
  VendorDetail,
} from "@vms/contracts";
import {
  daysBetween,
  documentExpiryStatus,
  EXPIRING_SOON_DAYS,
  normalizeRegistration,
  vehicleDisplayStatus,
  type VehicleLifecycle,
  type VehicleOperational,
} from "@vms/domain";
import type { LocalRecord, OutboxItem } from "./db";

/** Every synchronized record, by type and id: what the screens read while offline. */
export interface Snapshot {
  vehicle: Map<string, VehicleDetail>;
  driver: Map<string, DriverDetail>;
  document: Map<string, DocumentItem>;
  vendor: Map<string, VendorDetail>;
  branch: Map<string, BranchItem>;
  customer: Map<string, CustomerDetail>;
  supplier: Map<string, SupplierDetail>;
  device: Map<string, DeviceItem>;
}

export function emptySnapshot(): Snapshot {
  return {
    vehicle: new Map(),
    driver: new Map(),
    document: new Map(),
    vendor: new Map(),
    branch: new Map(),
    customer: new Map(),
    supplier: new Map(),
    device: new Map(),
  };
}

/** Records are copied, so applying queued changes never alters what is stored. */
export function buildSnapshot(records: LocalRecord[]): Snapshot {
  const s = emptySnapshot();
  for (const r of records) (s[r.entity] as Map<string, unknown>).set(r.id, structuredClone(r.record));
  return s;
}

// ── Queued changes shown as if already applied ──────────────────────────────

const VEHICLE_REFS = new Set(["version", "vendorId", "branchId"]);
const DRIVER_REFS = new Set(["version", "vendorId", "branchId"]);

function setDisplayStatus(v: VehicleDetail): void {
  v.displayStatus = vehicleDisplayStatus({
    lifecycle: v.lifecycleStatus as VehicleLifecycle,
    operational: v.operationalStatus as VehicleOperational,
    telemetry: null,
  });
}

function ref<T extends { id: string; name: string }>(map: Map<string, T>, id: unknown, fallback: { id: string; name: string } | null) {
  if (typeof id !== "string") return null;
  const found = map.get(id);
  return found ? { id: found.id, name: found.name } : fallback?.id === id ? fallback : { id, name: "—" };
}

function ownerLabel(s: Snapshot, ownerType: string, ownerId: string): string {
  if (ownerType === "vehicle") return s.vehicle.get(ownerId)?.registrationNumber ?? "—";
  if (ownerType === "driver") return s.driver.get(ownerId)?.name ?? "—";
  return s.vendor.get(ownerId)?.name ?? "—";
}

/** End the driver's current vehicle, and the vehicle's current driver. */
function detach(s: Snapshot, vehicle: VehicleDetail | undefined, driverId: string | null): void {
  if (vehicle?.driver) {
    const previous = s.driver.get(vehicle.driver.id);
    if (previous) previous.vehicle = null;
    vehicle.driver = null;
    if (vehicle.operationalStatus === "assigned") vehicle.operationalStatus = "available";
    setDisplayStatus(vehicle);
  }
  const driver = driverId ? s.driver.get(driverId) : undefined;
  if (driver?.vehicle) {
    const other = s.vehicle.get(driver.vehicle.id);
    if (other) {
      other.driver = null;
      if (other.operationalStatus === "assigned") other.operationalStatus = "available";
      setDisplayStatus(other);
    }
    driver.vehicle = null;
  }
}

function applyOne(s: Snapshot, m: OutboxItem): void {
  const p = m.payload;
  switch (m.command) {
    case "vehicle.update": {
      const v = s.vehicle.get(m.entityId);
      if (!v) return;
      for (const [k, val] of Object.entries(p)) if (!VEHICLE_REFS.has(k) && val !== undefined) (v as unknown as Record<string, unknown>)[k] = val;
      if (typeof p.registrationNumber === "string") v.registrationNumber = normalizeRegistration(p.registrationNumber);
      if ("vendorId" in p) v.vendor = ref(s.vendor, p.vendorId, v.vendor) ?? v.vendor;
      if ("branchId" in p) v.branch = ref(s.branch, p.branchId, v.branch);
      return;
    }
    case "vehicle.assignDriver": {
      const v = s.vehicle.get(m.entityId);
      const driver = s.driver.get(String(p.driverId));
      if (!v || !driver) return;
      detach(s, v, driver.id);
      v.driver = { id: driver.id, name: driver.name };
      if (v.operationalStatus === "available") v.operationalStatus = "assigned";
      setDisplayStatus(v);
      driver.vehicle = { id: v.id, registrationNumber: v.registrationNumber };
      return;
    }
    case "vehicle.unassignDriver":
      detach(s, s.vehicle.get(m.entityId), null);
      return;
    case "driver.update": {
      const d = s.driver.get(m.entityId);
      if (!d) return;
      for (const [k, val] of Object.entries(p)) if (!DRIVER_REFS.has(k) && val !== undefined) (d as unknown as Record<string, unknown>)[k] = val;
      if ("vendorId" in p) d.vendor = ref(s.vendor, p.vendorId, d.vendor) ?? d.vendor;
      if ("branchId" in p) d.branch = ref(s.branch, p.branchId, d.branch);
      return;
    }
    case "document.create": {
      const ownerType = String(p.ownerType) as DocumentItem["ownerType"];
      const ownerId = String(p.ownerId);
      s.document.set(m.entityId, {
        id: m.entityId,
        ownerType,
        ownerId,
        ownerLabel: ownerLabel(s, ownerType, ownerId),
        docType: String(p.docType),
        number: (p.number as string | null) ?? null,
        issuedOn: (p.issuedOn as string | null) ?? null,
        expiresOn: (p.expiresOn as string | null) ?? null,
        expiryStatus: "no_expiry",
        daysToExpiry: null,
        issuingAuthority: (p.issuingAuthority as string | null) ?? null,
        file: m.blobId ? { id: m.blobId, fileName: String(p.fileName ?? "file") } : null,
        notes: (p.notes as string | null) ?? null,
        current: true,
        createdAt: m.occurredAt,
        version: 1,
      });
      licence(s, ownerType, ownerId, String(p.docType), p);
      return;
    }
    case "document.update": {
      const doc = s.document.get(m.entityId);
      if (!doc) return;
      for (const k of ["number", "issuedOn", "expiresOn", "issuingAuthority", "notes"] as const) if (k in p) (doc as unknown as Record<string, unknown>)[k] = p[k] ?? null;
      if (m.blobId) doc.file = { id: m.blobId, fileName: String(p.fileName ?? "file") };
      licence(s, doc.ownerType, doc.ownerId, doc.docType, p);
      return;
    }
    case "document.renew": {
      const old = s.document.get(String(p.documentId));
      if (!old) return;
      old.current = false;
      s.document.set(m.entityId, {
        ...old,
        id: m.entityId,
        number: (p.number as string | null | undefined) ?? old.number,
        issuedOn: (p.issuedOn as string | null) ?? null,
        expiresOn: (p.expiresOn as string | null) ?? null,
        issuingAuthority: (p.issuingAuthority as string | null | undefined) ?? old.issuingAuthority,
        notes: (p.notes as string | null) ?? null,
        file: m.blobId ? { id: m.blobId, fileName: String(p.fileName ?? "file") } : null,
        current: true,
        createdAt: m.occurredAt,
        version: 1,
      });
      licence(s, old.ownerType, old.ownerId, old.docType, p);
      return;
    }
  }
}

/** A driving licence document also updates the licence on the driver record (as the server does). */
function licence(s: Snapshot, ownerType: string, ownerId: string, docType: string, p: Record<string, unknown>): void {
  if (ownerType !== "driver" || docType !== "licence") return;
  const d = s.driver.get(ownerId);
  if (!d) return;
  if (typeof p.expiresOn === "string") d.licenseExpiry = p.expiresOn;
  if (typeof p.number === "string") d.licenseNumber = p.number.replace(/[\s-]/g, "").toUpperCase();
}

/** Show pending changes on top of the server records (conflicts and rejections are not shown as applied). */
export function applyOutbox(s: Snapshot, items: OutboxItem[]): Snapshot {
  for (const m of [...items].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))) if (m.status === "pending") applyOne(s, m);
  return s;
}

// ── Values that depend on today's date ──────────────────────────────────────

/** Recompute expiry states and document alerts for `today`, as the server would. */
export function derive(s: Snapshot, today: string): Snapshot {
  const alerts = new Map<string, { expired: number; expiringSoon: number }>();
  for (const [id, doc] of s.document) {
    if (!doc.current) {
      s.document.delete(id);
      continue;
    }
    doc.expiryStatus = documentExpiryStatus(doc.expiresOn, today);
    doc.daysToExpiry = doc.expiresOn ? daysBetween(today, doc.expiresOn) : null;
    if (doc.ownerType === "vehicle" && doc.daysToExpiry !== null && doc.daysToExpiry <= EXPIRING_SOON_DAYS) {
      const a = alerts.get(doc.ownerId) ?? { expired: 0, expiringSoon: 0 };
      if (doc.daysToExpiry < 0) a.expired += 1;
      else a.expiringSoon += 1;
      alerts.set(doc.ownerId, a);
    }
  }
  // Without synced documents (no document.read), keep the server's alert counts.
  const haveDocuments = s.document.size > 0;
  for (const v of s.vehicle.values()) {
    if (haveDocuments) v.documentAlerts = alerts.get(v.id) ?? { expired: 0, expiringSoon: 0 };
    setDisplayStatus(v);
  }
  for (const d of s.driver.values()) d.licenseStatus = documentExpiryStatus(d.licenseExpiry, today);
  return s;
}

export const ENTITY_LABELS: Record<SyncEntity, string> = {
  vehicle: "Vehicle",
  driver: "Driver",
  document: "Document",
  vendor: "Vendor",
  branch: "Branch",
  customer: "Customer",
  supplier: "Supplier",
  device: "Device",
};
