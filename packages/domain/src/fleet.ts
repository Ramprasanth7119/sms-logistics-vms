/**
 * Fleet master-data rules shared by the API (authoritative) and the client (instant feedback, offline).
 */

// ── Registration numbers ───────────────────────────────────────────────────

/** Uppercase and strip spaces, hyphens and dots: "mh 12-ab 1234" → "MH12AB1234". */
export function normalizeRegistration(input: string): string {
  return input.toUpperCase().replace(/[\s.-]/g, "");
}

const INDIA_STANDARD = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/;
const INDIA_BHARAT_SERIES = /^\d{2}BH\d{4}[A-Z]{1,2}$/;
const INDIA_STATE_CODES = new Set([
  "AN", "AP", "AR", "AS", "BR", "CG", "CH", "DD", "DL", "DN", "GA", "GJ", "HP", "HR", "JH", "JK", "KA", "KL", "LA", "LD",
  "MH", "ML", "MN", "MP", "MZ", "NL", "OD", "OR", "PB", "PY", "RJ", "SK", "TN", "TR", "TS", "UK", "UP", "WB",
]);

/** Validate a normalized registration for the tenant's country. Returns an error message or null. */
export function registrationError(normalized: string, countryCode: string): string | null {
  if (normalized.length < 4 || normalized.length > 15) return "Enter a valid registration number";
  if (countryCode === "IN") {
    if (INDIA_BHARAT_SERIES.test(normalized)) return null;
    if (!INDIA_STANDARD.test(normalized)) return "Use the Indian format, e.g. MH12AB1234 or 22BH1234AA";
    if (!INDIA_STATE_CODES.has(normalized.slice(0, 2))) return `"${normalized.slice(0, 2)}" is not an Indian state code`;
    return null;
  }
  // UAE and others: emirate/plate code + digits; keep validation permissive but alphanumeric.
  return /^[A-Z0-9]+$/.test(normalized) ? null : "Use letters and digits only";
}

/** Display form: "MH12AB1234" → "MH 12 AB 1234". */
export function formatRegistration(normalized: string): string {
  const m = normalized.match(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/);
  if (!m) return normalized;
  return [m[1], m[2], m[3], m[4]].filter(Boolean).join(" ");
}

// ── Documents ──────────────────────────────────────────────────────────────

export const EXPIRING_SOON_DAYS = 30;

export type DocumentExpiryStatus = "valid" | "expiring_soon" | "expired" | "no_expiry";

/** Expiry status on a given day (dates as YYYY-MM-DD in the tenant's time zone). */
export function documentExpiryStatus(expiresOn: string | null, today: string, soonDays = EXPIRING_SOON_DAYS): DocumentExpiryStatus {
  if (!expiresOn) return "no_expiry";
  if (expiresOn < today) return "expired";
  return daysBetween(today, expiresOn) <= soonDays ? "expiring_soon" : "valid";
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Today's date (YYYY-MM-DD) in an IANA time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

// ── Vehicle status ─────────────────────────────────────────────────────────

/**
 * Vehicle status is kept in independent dimensions (the specification's single list mixes them):
 * - lifecycle:    whether the vehicle is part of the fleet at all
 * - operational:  what it is doing (set by trips in Phase 4 and maintenance in Phase 8)
 * - telemetry:    what its GPS says (Phase 4: running / idle / offline)
 */
export const VEHICLE_LIFECYCLE = ["active", "inactive", "archived"] as const;
export type VehicleLifecycle = (typeof VEHICLE_LIFECYCLE)[number];

export const VEHICLE_OPERATIONAL = ["available", "assigned", "on_trip", "maintenance"] as const;
export type VehicleOperational = (typeof VEHICLE_OPERATIONAL)[number];

export type VehicleDisplayStatus = "available" | "assigned" | "running" | "idle" | "maintenance" | "offline" | "inactive";

/** One status for lists and maps, derived from the dimensions in priority order. */
export function vehicleDisplayStatus(input: {
  lifecycle: VehicleLifecycle;
  operational: VehicleOperational;
  telemetry?: "running" | "idle" | "offline" | null;
}): VehicleDisplayStatus {
  if (input.lifecycle !== "active") return "inactive";
  if (input.operational === "maintenance") return "maintenance";
  if (input.telemetry === "offline") return "offline";
  if (input.operational === "on_trip") return input.telemetry === "idle" ? "idle" : "running";
  return input.operational === "assigned" ? "assigned" : "available";
}

// ── Devices ────────────────────────────────────────────────────────────────

/** IMEI check digit (Luhn) for 15-digit IMEIs. */
export function isValidImei(imei: string): boolean {
  if (!/^\d{15}$/.test(imei)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let d = Number(imei[14 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}
