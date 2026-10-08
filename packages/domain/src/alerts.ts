import type { LatLng } from "./geo";

export const ALERT_TYPES = [
  "gps_offline",
  "gps_stale",
  "overspeed",
  "geofence_entry",
  "geofence_exit",
  "geofence_dwell",
  "trip_delay",
  "trip_deviation",
  "low_fuel",
  "fuel_anomaly",
  "document_expiry",
  "maintenance_due",
  "driver_event",
  "finance_event",
  "custom",
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];
export type BuiltInAlertType = Exclude<AlertType, "custom">;

export const SEVERITIES = ["info", "warning", "serious", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const NOTIFY_CHANNELS = ["in_app", "email", "telegram", "whatsapp"] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

/** Telematics events a tracker can report (generic `event`, Traccar `alarm`). */
export const DRIVER_EVENTS = ["sos", "harsh_braking", "harsh_acceleration", "harsh_cornering", "tamper", "power_cut"] as const;
export type DriverEvent = (typeof DRIVER_EVENTS)[number];

export interface Recipients {
  roles: string[];
  userIds: string[];
}

export interface Escalation {
  afterMinutes: number;
  roles: string[];
}

/** A rule as stored: on an override every field may be null (inherit). */
export interface RuleLayer {
  enabled?: boolean | null;
  severity?: Severity | null;
  params?: Record<string, unknown> | null;
  channels?: NotifyChannel[] | null;
  recipients?: Recipients | null;
  cooldownMinutes?: number | null;
  escalation?: Escalation | null;
}

export interface EffectiveRule {
  enabled: boolean;
  severity: Severity;
  params: Record<string, unknown>;
  channels: NotifyChannel[];
  recipients: Recipients;
  cooldownMinutes: number;
  escalation: Escalation | null;
}

const OPS_ROLES = ["tenant_admin", "operations_manager", "vendor_admin"];

/** Defaults for the built-in alert types, used to create an organization's base rules. */
export const BUILT_IN_RULES: Record<BuiltInAlertType, { label: string; description: string } & EffectiveRule> = {
  gps_offline: {
    label: "GPS offline",
    description: "No position from the vehicle's tracker for a while.",
    enabled: true,
    severity: "serious",
    params: { minutes: 60 },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 120,
    escalation: null,
  },
  gps_stale: {
    label: "GPS delayed",
    description: "Positions arrive late: the vehicle may be in a poor-signal area.",
    enabled: false,
    severity: "warning",
    params: { minutes: 15 },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 60,
    escalation: null,
  },
  overspeed: {
    label: "Overspeed",
    description: "Faster than the limit for longer than the allowed time.",
    enabled: true,
    severity: "serious",
    params: { speedKph: 80, durationS: 30 },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 30,
    escalation: null,
  },
  geofence_entry: {
    label: "Geofence entry",
    description: "The vehicle entered a geofence. By default only restricted zones raise an alert (critical).",
    enabled: true,
    severity: "warning",
    params: { restrictedOnly: true },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 30,
    escalation: null,
  },
  geofence_exit: {
    label: "Geofence exit",
    description: "The vehicle left a geofence.",
    enabled: false,
    severity: "info",
    params: {},
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 30,
    escalation: null,
  },
  geofence_dwell: {
    label: "Geofence dwell",
    description: "The vehicle stayed inside a geofence longer than its dwell time.",
    enabled: true,
    severity: "warning",
    params: {},
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 60,
    escalation: null,
  },
  trip_delay: {
    label: "Trip delay",
    description: "A trip is behind its planned departure or expected arrival.",
    enabled: true,
    severity: "warning",
    params: { minutes: 60 },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 180,
    escalation: null,
  },
  trip_deviation: {
    label: "Route deviation",
    description: "The vehicle is far from the route between the trip's stops.",
    enabled: true,
    severity: "serious",
    params: { km: 15 },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 60,
    escalation: null,
  },
  low_fuel: {
    label: "Low fuel",
    description: "The tank sensor reads below the level set.",
    enabled: true,
    severity: "warning",
    params: { pct: 15 },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 240,
    escalation: null,
  },
  fuel_anomaly: {
    label: "Fuel anomaly",
    description: "Sudden fuel drop, refill without a bill, or bill without a refill.",
    enabled: true,
    severity: "serious",
    params: {},
    channels: ["in_app", "email"],
    recipients: { roles: ["tenant_admin", "fleet_manager", "operations_manager", "vendor_admin"], userIds: [] },
    cooldownMinutes: 0,
    escalation: null,
  },
  document_expiry: {
    label: "Document expiry",
    description: "Reminders before a vehicle, driver or vendor document expires (30, 15, 7, 1 days and on the day, configurable); serious once expired.",
    enabled: true,
    severity: "warning",
    params: {},
    channels: ["in_app", "email"],
    recipients: { roles: ["tenant_admin", "fleet_manager", "vendor_admin"], userIds: [] },
    cooldownMinutes: 0,
    escalation: null,
  },
  maintenance_due: {
    label: "Maintenance due",
    description: "A maintenance plan is due soon or overdue, by date or by distance.",
    enabled: true,
    severity: "warning",
    params: {},
    channels: ["in_app"],
    recipients: { roles: ["tenant_admin", "fleet_manager", "vendor_admin"], userIds: [] },
    cooldownMinutes: 1440,
    escalation: null,
  },
  driver_event: {
    label: "Driver event",
    description: "SOS, harsh braking or acceleration, tampering or power cut reported by the tracker (SOS is critical).",
    enabled: true,
    severity: "warning",
    params: { events: [...DRIVER_EVENTS] },
    channels: ["in_app"],
    recipients: { roles: OPS_ROLES, userIds: [] },
    cooldownMinutes: 15,
    escalation: { afterMinutes: 10, roles: ["tenant_admin"] },
  },
  finance_event: {
    label: "Finance",
    description: "Customer invoices overdue by more than the days set.",
    enabled: true,
    severity: "info",
    params: { overdueDays: 7 },
    channels: ["in_app"],
    recipients: { roles: ["tenant_admin", "finance_manager"], userIds: [] },
    cooldownMinutes: 0,
    escalation: null,
  },
};

export const BUILT_IN_TYPES = Object.keys(BUILT_IN_RULES) as BuiltInAlertType[];

/** Global → vendor → vehicle: each layer changes only the fields it sets; parameters merge key by key. */
export function mergeRule(base: EffectiveRule, ...overrides: (RuleLayer | null | undefined)[]): EffectiveRule {
  const out: EffectiveRule = { ...base, params: { ...base.params }, recipients: { ...base.recipients }, channels: [...base.channels] };
  for (const o of overrides) {
    if (!o) continue;
    if (o.enabled != null) out.enabled = o.enabled;
    if (o.severity != null) out.severity = o.severity;
    if (o.params) out.params = { ...out.params, ...Object.fromEntries(Object.entries(o.params).filter(([, v]) => v !== null && v !== undefined)) };
    if (o.channels) out.channels = [...o.channels];
    if (o.recipients) out.recipients = { roles: [...(o.recipients.roles ?? [])], userIds: [...(o.recipients.userIds ?? [])] };
    if (o.cooldownMinutes != null) out.cooldownMinutes = o.cooldownMinutes;
    if (o.escalation !== undefined && o.escalation !== null) out.escalation = o.escalation.afterMinutes > 0 ? o.escalation : null;
  }
  return out;
}

export const severityRank = (s: Severity): number => SEVERITIES.indexOf(s);
export const atLeast = (s: Severity, min: Severity): boolean => severityRank(s) >= severityRank(min);

/** Numeric parameter with a fallback (rules are user-edited JSON). */
export function numParam(params: Record<string, unknown>, key: string, fallback: number): number {
  const v = Number(params[key]);
  return Number.isFinite(v) ? v : fallback;
}

// ── custom rules ──

export const CONDITION_METRICS = {
  speedKph: { label: "Speed (km/h)", kind: "number" },
  fuelLevelPct: { label: "Fuel level (%)", kind: "number" },
  ignition: { label: "Ignition on", kind: "boolean" },
  tripActive: { label: "On a trip", kind: "boolean" },
  motion: { label: "Motion", kind: "enum", values: ["moving", "idle", "stopped"] },
  localHour: { label: "Hour of day (0–23)", kind: "number" },
} as const;
export type ConditionMetric = keyof typeof CONDITION_METRICS;
export const CONDITION_OPS = ["gt", "gte", "lt", "lte", "eq", "neq", "between"] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

export interface Condition {
  metric: ConditionMetric;
  op: ConditionOp;
  /** A number, boolean or text; [from, to] for between (an hour range may wrap past midnight). */
  value: number | boolean | string | [number, number];
}

export type Facts = Partial<Record<ConditionMetric, number | boolean | string | null>>;

export function evaluateCondition(c: Condition, facts: Facts): boolean {
  const actual = facts[c.metric];
  if (actual === null || actual === undefined) return false;
  if (c.op === "between") {
    if (!Array.isArray(c.value) || typeof actual !== "number") return false;
    const [from, to] = c.value;
    // Hours wrap: between 22 and 5 means 22:00–05:59.
    return from <= to ? actual >= from && actual <= to : actual >= from || actual <= to;
  }
  if (c.op === "eq") return actual === c.value;
  if (c.op === "neq") return actual !== c.value;
  if (typeof actual !== "number" || typeof c.value !== "number") return false;
  switch (c.op) {
    case "gt":
      return actual > c.value;
    case "gte":
      return actual >= c.value;
    case "lt":
      return actual < c.value;
    case "lte":
      return actual <= c.value;
  }
}

export const allHold = (conditions: Condition[], facts: Facts): boolean => conditions.length > 0 && conditions.every((c) => evaluateCondition(c, facts));

/**
 * "FOR Y seconds": remembers when a condition started holding. `due` once it has held for the
 * period; `since` is null again as soon as it stops holding.
 */
export function holdFor(since: string | null | undefined, holds: boolean, at: Date, seconds: number): { since: string | null; due: boolean } {
  if (!holds) return { since: null, due: false };
  const start = since ?? at.toISOString();
  return { since: start, due: at.getTime() - Date.parse(start) >= seconds * 1000 };
}

/** Notify again for a repeat only after the cooldown. */
export function cooledDown(lastNotifiedAt: Date | null, cooldownMinutes: number, now: Date): boolean {
  return !lastNotifiedAt || now.getTime() - lastNotifiedAt.getTime() >= cooldownMinutes * 60_000;
}

// ── quiet hours ──

export interface QuietHours {
  /** "22:00" */
  start: string;
  end: string;
  /** Alerts at or above this severity are sent anyway. */
  bypassSeverity: Severity;
}

const minutesOf = (hhmm: string) => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
};

function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

export function localHour(now: Date, timeZone: string): number {
  return Math.floor(localMinutes(now, timeZone) / 60);
}

/** When quiet hours end, if `now` falls inside them (external messages wait until then). */
export function quietHoursEnd(q: QuietHours | null | undefined, severity: Severity, now: Date, timeZone: string): Date | null {
  if (!q || atLeast(severity, q.bypassSeverity)) return null;
  const start = minutesOf(q.start);
  const end = minutesOf(q.end);
  if (start === end) return null;
  const t = localMinutes(now, timeZone);
  const inside = start < end ? t >= start && t < end : t >= start || t < end;
  if (!inside) return null;
  const wait = (end - t + 1440) % 1440;
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 + wait * 60_000);
}

// ── route deviation ──

/** Shortest distance from a point to a path of straight legs (km), on a local flat projection. */
export function distanceToPathKm(p: LatLng, path: readonly LatLng[]): number | null {
  if (path.length === 0) return null;
  const kx = 111.32 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110.574;
  const xy = (q: LatLng) => [(q.lng - p.lng) * kx, (q.lat - p.lat) * ky] as const;
  if (path.length === 1) return Math.hypot(...xy(path[0]!));
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = xy(path[i - 1]!);
    const [bx, by] = xy(path[i]!);
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
