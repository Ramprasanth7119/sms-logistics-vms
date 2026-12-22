import {
  type ComplianceSummary,
  type DocumentItem,
  type DriverStats,
  type OverviewResponse,
  type Page,
  REQUIRED_DOCUMENTS,
  type TripDetail,
  type TripStats,
  type VehicleDetail,
  type VehicleStats,
} from "@vms/contracts";
import { daysBetween, EXPIRING_SOON_DAYS, normalizeRegistration, runningLateMinutes } from "@vms/domain";
import { ApiError } from "@/lib/api/client";
import type { Snapshot } from "./model";

type Query = Record<string, string>;

/** Thrown for screens that need the server (history, audit); shown as a normal error message. */
export class OfflineUnavailableError extends Error {
  constructor() {
    super("This information is not available offline. It will load when you are back online.");
  }
}

const page = <T>(items: T[]): Page<T> => ({ items, nextCursor: null });
const has = (value: string | null | undefined, term: string) => !!value && value.toLowerCase().includes(term.toLowerCase());
const byText = <T>(key: (x: T) => string) => (a: T, b: T) => key(a).localeCompare(key(b));
const notFound = (): never => {
  throw new ApiError({ type: "about:blank", title: "Not found", status: 404, code: "not_found", detail: "This record is not on this device." });
};

function vehicleList(s: Snapshot, q: Query): VehicleDetail[] {
  const term = q.search ? normalizeRegistration(q.search) : null;
  return [...s.vehicle.values()]
    .filter((v) => (q.lifecycle ? v.lifecycleStatus === q.lifecycle : v.lifecycleStatus !== "archived"))
    .filter((v) => !q.search || v.registrationNumber.includes(term!) || has(v.make, q.search) || has(v.model, q.search))
    .filter((v) => !q.vendorId || v.vendor.id === q.vendorId)
    .filter((v) => !q.branchId || v.branch?.id === q.branchId)
    .filter((v) => !q.vehicleType || v.vehicleType === q.vehicleType)
    .filter((v) => !q.status || v.displayStatus === q.status)
    .sort(byText((v) => v.registrationNumber));
}

function vehicleStats(s: Snapshot): VehicleStats {
  const live = [...s.vehicle.values()].filter((v) => v.lifecycleStatus !== "archived");
  const byStatus: VehicleStats["byStatus"] = { available: 0, assigned: 0, running: 0, idle: 0, maintenance: 0, offline: 0, inactive: 0 };
  for (const v of live) byStatus[v.displayStatus] += 1;
  const active = live.filter((v) => v.lifecycleStatus === "active");
  return {
    total: live.length,
    byStatus,
    withoutGps: active.filter((v) => !v.hasGps).length,
    documentAlerts: {
      vehiclesWithExpired: active.filter((v) => v.documentAlerts.expired > 0).length,
      vehiclesExpiringSoon: active.filter((v) => v.documentAlerts.expiringSoon > 0).length,
      vehiclesMissing: active.filter((v) => v.documentAlerts.missing > 0).length,
      vehiclesNeedingAttention: active.filter((v) => v.documentAlerts.expired + v.documentAlerts.expiringSoon + v.documentAlerts.missing > 0).length,
    },
  };
}

function driverList(s: Snapshot, q: Query, today: string) {
  return [...s.driver.values()]
    .filter((d) => !q.search || [d.name, d.code, d.phone, d.licenseNumber].some((x) => has(x, q.search!)))
    .filter((d) => !q.vendorId || d.vendor.id === q.vendorId)
    .filter((d) => !q.branchId || d.branch?.id === q.branchId)
    .filter((d) => !q.status || d.status === q.status)
    .filter((d) => {
      if (q.licence === "expired") return d.licenseExpiry < today;
      if (q.licence === "expiring_soon") return d.licenseExpiry >= today && daysBetween(today, d.licenseExpiry) <= EXPIRING_SOON_DAYS;
      return true;
    })
    .sort(byText((d) => d.code));
}

function driverStats(s: Snapshot, today: string): DriverStats {
  const all = [...s.driver.values()];
  const working = all.filter((d) => d.status !== "inactive");
  return {
    total: all.length,
    active: all.filter((d) => d.status === "active").length,
    assigned: all.filter((d) => d.vehicle).length,
    onLeave: all.filter((d) => d.status === "on_leave").length,
    licenceExpired: working.filter((d) => d.licenseExpiry < today).length,
    licenceExpiringSoon: working.filter((d) => d.licenseExpiry >= today && daysBetween(today, d.licenseExpiry) <= EXPIRING_SOON_DAYS).length,
  };
}

function documentList(s: Snapshot, q: Query): DocumentItem[] {
  return [...s.document.values()]
    .filter((d) => !q.ownerType || d.ownerType === q.ownerType)
    .filter((d) => !q.ownerId || d.ownerId === q.ownerId)
    .filter((d) => !q.docType || d.docType === q.docType)
    .filter((d) => !q.expiry || d.expiryStatus === q.expiry)
    .sort((a, b) => {
      if (a.expiresOn === b.expiresOn) return a.id.localeCompare(b.id);
      if (!a.expiresOn) return 1;
      if (!b.expiresOn) return -1;
      return a.expiresOn.localeCompare(b.expiresOn);
    });
}

/** Same rules as the server: each active vehicle / working driver counted once, in its worst state. */
function compliance(s: Snapshot, today: string): ComplianceSummary {
  const required = REQUIRED_DOCUMENTS.vehicle ?? [];
  const empty = () => ({ valid: 0, expiringSoon: 0, expired: 0, missing: 0 });
  const vehicles = empty();
  const docsByOwner = new Map<string, DocumentItem[]>();
  for (const d of s.document.values()) if (d.ownerType === "vehicle") docsByOwner.set(d.ownerId, [...(docsByOwner.get(d.ownerId) ?? []), d]);
  for (const v of s.vehicle.values()) {
    if (v.lifecycleStatus !== "active") continue;
    const docs = docsByOwner.get(v.id) ?? [];
    if (docs.some((d) => d.expiresOn && d.expiresOn < today)) vehicles.expired += 1;
    else if (new Set(docs.filter((d) => required.includes(d.docType)).map((d) => d.docType)).size < required.length) vehicles.missing += 1;
    else if (docs.some((d) => d.expiresOn && daysBetween(today, d.expiresOn) <= EXPIRING_SOON_DAYS)) vehicles.expiringSoon += 1;
    else vehicles.valid += 1;
  }
  const drivers = empty();
  for (const d of s.driver.values()) {
    if (d.status === "inactive") continue;
    if (d.licenseExpiry < today) drivers.expired += 1;
    else if (daysBetween(today, d.licenseExpiry) <= EXPIRING_SOON_DAYS) drivers.expiringSoon += 1;
    else drivers.valid += 1;
  }
  return { vehicles, drivers };
}

function overview(s: Snapshot, today: string, can: (p: string) => boolean): OverviewResponse {
  const vendors = [...s.vendor.values()];
  let fleet: OverviewResponse["fleet"] = null;
  if (can("vehicle.read") && can("driver.read")) {
    const v = vehicleStats(s);
    const c = can("document.read") ? compliance(s, today).vehicles : { expired: 0, expiringSoon: 0, missing: 0 };
    fleet = { vehicles: v.total, byStatus: v.byStatus, drivers: s.driver.size, compliance: { expired: c.expired, expiringSoon: c.expiringSoon, missing: c.missing } };
  }
  return {
    vendors: can("vendor.read") ? { active: vendors.filter((v) => v.status === "active").length, total: vendors.length } : null,
    users: null,
    fleet,
    security: null,
  };
}

function search(s: Snapshot, term: string) {
  const reg = normalizeRegistration(term);
  const take = <T>(list: T[]) => list.slice(0, 5);
  return [
    ...take([...s.vehicle.values()].filter((v) => v.registrationNumber.includes(reg))).map((v) => ({
      type: "vehicle" as const,
      id: v.id,
      title: v.registrationNumber,
      subtitle: [v.make, v.model].filter(Boolean).join(" ") || null,
    })),
    ...take([...s.driver.values()].filter((d) => [d.name, d.code, d.phone].some((x) => has(x, term)))).map((d) => ({
      type: "driver" as const,
      id: d.id,
      title: d.name,
      subtitle: `${d.code} · ${d.phone}`,
    })),
    ...take([...s.vendor.values()].filter((v) => has(v.name, term) || has(v.code, term))).map((v) => ({ type: "vendor" as const, id: v.id, title: v.name, subtitle: v.code })),
    ...take([...s.customer.values()].filter((c) => has(c.name, term) || has(c.code, term))).map((c) => ({ type: "customer" as const, id: c.id, title: c.name, subtitle: c.code })),
  ];
}

const ACTIVE = ["dispatched", "running", "arrived", "on_hold"];
const UPCOMING = ["draft", "scheduled", "assigned"];
const CLOSED = ["completed", "cancelled", "aborted"];

/** Same rule as the server's `paymentFilter`: completed trips only; overdue is billed and past its due date. */
export function hasPayment(t: Pick<TripDetail, "status" | "billing">, payment: string): boolean {
  if (t.status !== "completed") return false;
  const open = t.billing?.status === "billed" || t.billing?.status === "part_paid";
  if (payment === "overdue") return open && (t.billing?.daysLeft ?? 0) < 0;
  if (payment === "billed") return open;
  if (payment === "part_paid") return t.billing?.status === "part_paid";
  return (t.billing?.status ?? "unbilled") === payment;
}

function tripList(s: Snapshot, q: Query, vehicleId?: string): TripDetail[] {
  const view = vehicleId ? "all" : (q.view ?? "active");
  const history = view === "history" || view === "all";
  const sortKey = (t: TripDetail) => (history ? (t.completedAt ?? t.plannedDepartureAt ?? t.createdAt) : (t.plannedDepartureAt ?? t.createdAt));
  return [...s.trip.values()]
    .filter((t) => (view === "active" ? ACTIVE.includes(t.status) : view === "upcoming" ? UPCOMING.includes(t.status) : view === "history" ? CLOSED.includes(t.status) : true))
    .filter((t) => !q.status || t.status === q.status)
    .filter((t) => !q.vendorId || t.vendor.id === q.vendorId)
    .filter((t) => !(vehicleId ?? q.vehicleId) || t.vehicle?.id === (vehicleId ?? q.vehicleId) || t.segments.some((x) => x.vehicle.id === (vehicleId ?? q.vehicleId)))
    .filter((t) => !q.driverId || t.driver?.id === q.driverId)
    .filter((t) => !q.customerId || t.customer?.id === q.customerId)
    .filter((t) => !q.thirdParty || String(!!t.thirdParty) === q.thirdParty)
    .filter((t) => !q.payment || hasPayment(t, q.payment))
    .filter((t) => !q.search || has(t.code, q.search) || has(t.lrNumber, q.search))
    .filter((t) => q.delayed !== "true" || isDelayed(t))
    .sort((a, b) => (history ? sortKey(b).localeCompare(sortKey(a)) : sortKey(a).localeCompare(sortKey(b))));
}

const isDelayed = (t: TripDetail) => runningLateMinutes({ status: t.status, expectedArrivalAt: t.expectedArrivalAt ? new Date(t.expectedArrivalAt) : null }) > 0;

function tripStats(s: Snapshot, today: string): TripStats {
  const all = [...s.trip.values()];
  const n = (status: string) => all.filter((t) => t.status === status).length;
  const doneToday = all.filter((t) => t.status === "completed" && t.completedAt?.slice(0, 10) === today);
  return {
    draft: n("draft"),
    scheduled: n("scheduled"),
    assigned: n("assigned"),
    dispatched: n("dispatched"),
    running: n("running"),
    arrived: n("arrived"),
    onHold: n("on_hold"),
    delayed: all.filter(isDelayed).length,
    completedToday: doneToday.length,
    incomeToday: doneToday.reduce((sum, t) => sum + Number(t.incomeAmount ?? 0), 0).toFixed(2),
    distanceTodayKm: doneToday.reduce((sum, t) => sum + Number(t.actualDistanceKm ?? 0), 0).toFixed(1),
  };
}

function get<T>(map: Map<string, T>, id: string | undefined): T {
  const found = id ? map.get(id) : undefined;
  return found ?? notFound();
}

/**
 * Answer a GET request from the device's data, in the same shape as the API. Returns undefined
 * for requests that are not available offline (the caller then reports the network error).
 */
export function resolveLocal(s: Snapshot, path: string, q: Query, ctx: { today: string; can: (p: string) => boolean }): unknown {
  const [, root, id, sub] = path.split("/");
  const one = id && id !== "stats" && !sub;
  switch (root) {
    case "vehicles":
      if (id === "stats") return vehicleStats(s);
      if (sub === "assignments") throw new OfflineUnavailableError();
      if (sub === "trips") return page(tripList(s, q, id));
      return one ? get(s.vehicle, id) : page(vehicleList(s, q));
    case "drivers":
      if (id === "stats") return driverStats(s, ctx.today);
      if (sub === "assignments") throw new OfflineUnavailableError();
      return one ? get(s.driver, id) : page(driverList(s, q, ctx.today));
    case "documents":
      if (q.includeHistory === "true") throw new OfflineUnavailableError();
      return one ? get(s.document, id) : page(documentList(s, q));
    case "compliance":
      return id === "summary" ? compliance(s, ctx.today) : undefined;
    case "vendors":
      if (one) return get(s.vendor, id);
      return page(
        [...s.vendor.values()]
          .filter((v) => (!q.search || has(v.name, q.search) || has(v.code, q.search)) && (!q.status || v.status === q.status))
          .sort(byText((v) => v.name))
          .map(({ id: vid, code, name, status }) => ({ id: vid, code, name, status })),
      );
    case "customers":
      if (one) return get(s.customer, id);
      return page(
        [...s.customer.values()]
          .filter((c) => (!q.search || has(c.name, q.search) || has(c.code, q.search)) && (!q.status || c.status === q.status))
          .sort(byText((c) => c.name))
          .map((c) => ({ id: c.id, code: c.code, name: c.name, city: c.billingAddress.city || null, gstin: c.gstin, status: c.status, sites: c.sites.length })),
      );
    case "suppliers":
      if (one) return get(s.supplier, id);
      return page(
        [...s.supplier.values()]
          .filter((x) => (!q.type || x.types.includes(q.type as never)) && (!q.status || x.status === q.status) && (!q.search || has(x.name, q.search) || has(x.code, q.search)))
          .sort(byText((x) => x.name)),
      );
    case "branches":
      return id ? undefined : [...s.branch.values()].sort(byText((b) => b.name));
    case "devices":
      if (one) return get(s.device, id);
      return page(
        [...s.device.values()]
          .filter((d) => (!q.kind || d.kind === q.kind) && (!q.status || d.status === q.status))
          .filter((d) => !q.search || [d.identifier, d.model, d.simNumber].some((x) => has(x, q.search!)))
          .sort(byText((d) => d.identifier)),
      );
    case "trips":
      if (id === "stats") return tripStats(s, ctx.today);
      if (sub === "track") throw new OfflineUnavailableError();
      return one ? get(s.trip, id) : page(tripList(s, q));
    case "fuel":
      if (id === "transactions" && !sub)
        return page(
          [...s.fuel.values()]
            .filter((f) => (!q.vehicleId || f.vehicle.id === q.vehicleId) && (!q.status || f.status === q.status))
            .sort((a, b) => b.filledAt.localeCompare(a.filledAt)),
        );
      return undefined;
    case "overview":
      return overview(s, ctx.today, ctx.can);
    case "search":
      return q.q ? search(s, q.q) : [];
    default:
      return undefined;
  }
}
