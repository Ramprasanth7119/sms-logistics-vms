import type { Permission } from "./catalog";

/**
 * Login features: the tick boxes Admin sees when creating or editing a login. Each feature is a
 * group of permissions. A login with ticked features keeps only the permissions of its role that
 * belong to a ticked feature; permissions in no feature group are always kept. So ticks can only
 * take away from the role, never add: a Trip Desk can never be given amounts by ticking Finance.
 * A login with no feature list (null) has its whole role. (docs/specs/feat-login-features.md)
 */
export const FEATURES = [
  { key: "trips", label: "Trips and daily board", hint: "See trips, create and edit them, assign trucks", permissions: ["trip.read", "trip.create", "trip.update", "trip.assign", "trip.swap_vehicle", "customer.read"] },
  { key: "trip_steps", label: "Trip steps", hint: "Start, arrive, complete and cancel trips", permissions: ["trip.start", "trip.complete", "trip.cancel"] },
  { key: "files", label: "LR copy and documents", hint: "Upload and open LR copies and documents", permissions: ["file.upload", "file.read", "document.read", "document.manage"] },
  { key: "import", label: "Excel import", hint: "Bring rows in from Excel", permissions: ["data.import"] },
  { key: "reports", label: "Reports and Excel export", hint: "Open reports and download Excel", permissions: ["report.read", "report.export"] },
  { key: "tracking", label: "Live tracking", hint: "Map, geofences and alerts", permissions: ["tracking.read", "geofence.read", "geofence.manage", "alert.read", "alert.acknowledge", "alert.manage"] },
  { key: "vehicles", label: "Vehicles", hint: "Trucks, maintenance and GPS devices", permissions: ["vehicle.read", "vehicle.create", "vehicle.update", "vehicle.delete", "vehicle.assign", "maintenance.read", "maintenance.manage", "device.read", "device.manage"] },
  { key: "drivers", label: "Drivers", hint: "Driver list and details", permissions: ["driver.read", "driver.create", "driver.update", "driver.delete"] },
  { key: "fuel", label: "Fuel and toll", hint: "Diesel, toll and bunks", permissions: ["fuel.read", "fuel.create", "fuel.approve", "supplier.read", "supplier.manage"] },
  { key: "advances", label: "Driver advances", hint: "Request, pay and settle advances", permissions: ["advance.read", "advance.request", "advance.pay"] },
  { key: "finance", label: "Finance and amounts", hint: "Freight, billing, payments, expenses", permissions: ["finance.read", "finance.create", "finance.post", "finance.approve", "finance.period_close", "invoice.manage", "payment.manage", "rate.manage"] },
  { key: "admin", label: "Users and settings", hint: "Logins, audit log, vendors, clients, settings", permissions: ["user.read", "user.manage", "role.read", "audit.read", "tenant.settings.read", "tenant.settings.update", "vendor.read", "vendor.create", "vendor.update", "vendor.delete", "customer.manage", "notification.manage"] },
] as const satisfies readonly { key: string; label: string; hint: string; permissions: readonly Permission[] }[];

export type FeatureKey = (typeof FEATURES)[number]["key"];
export const FEATURE_KEYS = FEATURES.map((f) => f.key) as [FeatureKey, ...FeatureKey[]];

const GROUPED = new Map<string, FeatureKey>(FEATURES.flatMap((f) => f.permissions.map((p) => [p, f.key] as const)));

/** The feature a permission belongs to, or null when it is in no group (always kept). */
export const featureOf = (permission: string): FeatureKey | null => GROUPED.get(permission) ?? null;

/** The role's permissions this login keeps: all of them when features is null, else only those of ticked features (plus ungrouped ones). */
export function narrowPermissions<P extends string>(rolePermissions: readonly P[], features: readonly string[] | null | undefined): P[] {
  if (!features) return [...rolePermissions];
  const on = new Set(features);
  return rolePermissions.filter((p) => {
    const f = featureOf(p);
    return f === null || on.has(f);
  });
}

/** The features a role can offer at all (those with at least one of the role's permissions): only these are shown as tick boxes. */
export const featuresOfRole = (rolePermissions: readonly string[]): FeatureKey[] => {
  const has = new Set(rolePermissions);
  return FEATURES.filter((f) => f.permissions.some((p) => has.has(p))).map((f) => f.key);
};
