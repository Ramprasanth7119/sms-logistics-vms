import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { optionalText, versioned } from "./fleet";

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
export type AlertTypeKey = (typeof ALERT_TYPES)[number];
export const ALERT_TYPE_LABELS: Record<AlertTypeKey, string> = {
  gps_offline: "GPS offline",
  gps_stale: "GPS delayed",
  overspeed: "Overspeed",
  geofence_entry: "Geofence entry",
  geofence_exit: "Geofence exit",
  geofence_dwell: "Geofence dwell",
  trip_delay: "Trip delay",
  trip_deviation: "Route deviation",
  low_fuel: "Low fuel",
  fuel_anomaly: "Fuel anomaly",
  document_expiry: "Document expiry",
  maintenance_due: "Maintenance due",
  driver_event: "Driver event",
  finance_event: "Finance",
  custom: "Custom rule",
};
export const SEVERITY_LEVELS = ["info", "warning", "serious", "critical"] as const;
export type SeverityLevel = (typeof SEVERITY_LEVELS)[number];
export const CHANNELS = ["in_app", "email", "telegram", "whatsapp"] as const;
export type ChannelKey = (typeof CHANNELS)[number];
export const CHANNEL_LABELS: Record<ChannelKey, string> = { in_app: "In-app", email: "Email", telegram: "Telegram", whatsapp: "WhatsApp" };
export const ALERT_STATUSES = ["open", "acknowledged", "resolved"] as const;
export const DELIVERY_STATUSES = ["queued", "sending", "sent", "delivered", "read", "retrying", "failed", "skipped"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

const ref = z.object({ id: uuid, name: z.string() });
const vehicleRef = z.object({ id: uuid, registrationNumber: z.string() });

// ── alerts ──

export const alertListQuery = cursorPageQuery.extend({
  /** active = open or acknowledged */
  status: z.enum([...ALERT_STATUSES, "active"]).optional(),
  severity: z.enum(SEVERITY_LEVELS).optional(),
  type: z.enum(ALERT_TYPES).optional(),
  vendorId: uuid.optional(),
  vehicleId: uuid.optional(),
  tripId: uuid.optional(),
});

export const alertItem = z.object({
  id: uuid,
  type: z.enum(ALERT_TYPES),
  severity: z.enum(SEVERITY_LEVELS),
  title: z.string(),
  message: z.string(),
  status: z.enum(ALERT_STATUSES),
  occurrences: z.number().int(),
  vendor: ref.nullable(),
  vehicle: vehicleRef.nullable(),
  driver: ref.nullable(),
  trip: z.object({ id: uuid, code: z.string() }).nullable(),
  rule: z.object({ id: uuid, name: z.string() }).nullable(),
  firstDetectedAt: isoDateTime,
  lastDetectedAt: isoDateTime,
  acknowledgedAt: isoDateTime.nullable(),
  acknowledgedBy: z.string().nullable(),
  resolvedAt: isoDateTime.nullable(),
  resolvedBy: z.string().nullable(),
  resolution: z.string().nullable(),
  escalatedAt: isoDateTime.nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  data: z.record(z.string(), z.unknown()),
  version: z.number().int(),
});
export type AlertItem = z.infer<typeof alertItem>;

export const deliveryItem = z.object({
  id: uuid,
  alertId: uuid.nullable(),
  kind: z.enum(["alert", "repeat", "escalation", "test"]),
  channel: z.enum(CHANNELS),
  recipient: z.string(),
  title: z.string(),
  severity: z.enum(SEVERITY_LEVELS),
  status: z.enum(DELIVERY_STATUSES),
  attempts: z.number().int(),
  error: z.string().nullable(),
  nextAttemptAt: isoDateTime.nullable(),
  sentAt: isoDateTime.nullable(),
  deliveredAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
});
export type DeliveryItem = z.infer<typeof deliveryItem>;

export const alertDetail = alertItem.extend({ deliveries: z.array(deliveryItem) });
export type AlertDetail = z.infer<typeof alertDetail>;

export const alertActionRequest = z.object({ note: optionalText(500), ...versioned });
export const alertBulkRequest = z.object({ ids: z.array(uuid).min(1).max(200), action: z.enum(["acknowledge", "resolve"]), note: optionalText(500) });

export const alertSummary = z.object({
  active: z.number().int(),
  unacknowledged: z.number().int(),
  bySeverity: z.record(z.enum(SEVERITY_LEVELS), z.number().int()),
  byType: z.array(z.object({ type: z.enum(ALERT_TYPES), count: z.number().int() })),
  /** Alerts raised per day (last 14 days), by severity. */
  daily: z.array(z.object({ date: z.string(), info: z.number().int(), warning: z.number().int(), serious: z.number().int(), critical: z.number().int() })),
  /** Vehicles with the most alerts in 14 days. */
  topVehicles: z.array(z.object({ vehicle: vehicleRef, count: z.number().int() })),
  deliveries: z.object({ sent: z.number().int(), failed: z.number().int(), pending: z.number().int() }),
});
export type AlertSummary = z.infer<typeof alertSummary>;

// ── rules ──

export const CONDITION_METRIC_KEYS = ["speedKph", "fuelLevelPct", "ignition", "tripActive", "motion", "localHour"] as const;
export const CONDITION_METRIC_LABELS: Record<(typeof CONDITION_METRIC_KEYS)[number], string> = {
  speedKph: "Speed (km/h)",
  fuelLevelPct: "Fuel level (%)",
  ignition: "Ignition on",
  tripActive: "On a trip",
  motion: "Motion",
  localHour: "Hour of day",
};
export const CONDITION_OP_KEYS = ["gt", "gte", "lt", "lte", "eq", "neq", "between"] as const;

export const condition = z
  .object({
    metric: z.enum(CONDITION_METRIC_KEYS),
    op: z.enum(CONDITION_OP_KEYS),
    value: z.union([z.number(), z.boolean(), z.enum(["moving", "idle", "stopped"]), z.tuple([z.number(), z.number()])]),
  })
  .refine((c) => (c.op === "between") === Array.isArray(c.value), { message: "Use two values with 'between' only", path: ["value"] })
  .refine((c) => !["gt", "gte", "lt", "lte"].includes(c.op) || typeof c.value === "number", { message: "Compare numbers only", path: ["value"] });
export type ConditionInput = z.infer<typeof condition>;

const recipients = z.object({ roles: z.array(z.string().max(40)).max(20).default([]), userIds: z.array(uuid).max(100).default([]) });
const escalation = z.object({ afterMinutes: z.number().int().min(0).max(1440), roles: z.array(z.string().max(40)).max(20) });
const params = z.record(z.string(), z.union([z.number(), z.boolean(), z.string(), z.array(z.string()), z.null()]));

const ruleFields = {
  name: optionalText(80),
  enabled: z.boolean().nullable().optional(),
  severity: z.enum(SEVERITY_LEVELS).nullable().optional(),
  params: params.nullable().optional(),
  conditions: z.array(condition).min(1).max(6).nullable().optional(),
  forSeconds: z.number().int().min(0).max(86_400).nullable().optional(),
  channels: z.array(z.enum(CHANNELS)).max(4).nullable().optional(),
  recipients: recipients.nullable().optional(),
  cooldownMinutes: z.number().int().min(0).max(10_080).nullable().optional(),
  escalation: escalation.nullable().optional(),
};

/** A custom rule (parentId empty, type custom) or an override of a rule for a vendor or vehicle. */
export const ruleInput = z
  .object({
    parentId: uuid.nullable().optional(),
    type: z.enum(ALERT_TYPES).optional(),
    vendorId: uuid.nullable().optional(),
    vehicleId: uuid.nullable().optional(),
    ...ruleFields,
  })
  .refine((r) => r.parentId || r.type === "custom", { message: "Create custom rules, or overrides of an existing rule", path: ["type"] })
  .refine((r) => !r.parentId || r.vendorId || r.vehicleId, { message: "An override is for a vendor or a vehicle", path: ["vehicleId"] })
  .refine((r) => r.parentId || (r.conditions && r.conditions.length > 0), { message: "Add at least one condition", path: ["conditions"] });
export type RuleInput = z.infer<typeof ruleInput>;
export const ruleUpdate = z.object({ ...ruleFields, ...versioned });

export const ruleItem = z.object({
  id: uuid,
  parentId: uuid.nullable(),
  type: z.enum(ALERT_TYPES),
  name: z.string(),
  description: z.string().nullable(),
  builtIn: z.boolean(),
  vendor: ref.nullable(),
  vehicle: vehicleRef.nullable(),
  enabled: z.boolean().nullable(),
  severity: z.enum(SEVERITY_LEVELS).nullable(),
  params: z.record(z.string(), z.unknown()).nullable(),
  conditions: z.array(condition).nullable(),
  forSeconds: z.number().int().nullable(),
  channels: z.array(z.enum(CHANNELS)).nullable(),
  recipients: z.object({ roles: z.array(z.string()), userIds: z.array(uuid) }).nullable(),
  cooldownMinutes: z.number().int().nullable(),
  escalation: escalation.nullable(),
  version: z.number().int(),
});
export type RuleItem = z.infer<typeof ruleItem>;

const effective = z.object({
  enabled: z.boolean(),
  severity: z.enum(SEVERITY_LEVELS),
  params: z.record(z.string(), z.unknown()),
  channels: z.array(z.enum(CHANNELS)),
  recipients: z.object({ roles: z.array(z.string()), userIds: z.array(uuid) }),
  cooldownMinutes: z.number().int(),
  escalation: escalation.nullable(),
});
export type EffectiveRuleItem = z.infer<typeof effective>;

/** The rules as they apply to one vehicle, with the overrides that shape them. */
export const effectiveRule = z.object({
  rule: ruleItem,
  vendorOverride: ruleItem.nullable(),
  vehicleOverride: ruleItem.nullable(),
  effective,
});
export type EffectiveRule = z.infer<typeof effectiveRule>;

// ── channels, targets, settings ──

export const channelSettings = z.object({
  channel: z.enum(["email", "telegram", "whatsapp"]),
  enabled: z.boolean(),
  /** A token or key is stored (never returned). */
  configured: z.boolean(),
  config: z.record(z.string(), z.unknown()),
  lastTestAt: isoDateTime.nullable(),
  lastError: z.string().nullable(),
  version: z.number().int().nullable(),
});
export type ChannelSettings = z.infer<typeof channelSettings>;

export const WHATSAPP_PROVIDERS = ["meta", "mock"] as const;
export const channelUpdate = z.object({
  enabled: z.boolean(),
  /** telegram: {} · whatsapp: { provider, phoneNumberId, templateName, language } · email: {} */
  config: z
    .object({
      provider: z.enum(WHATSAPP_PROVIDERS).optional(),
      phoneNumberId: z.string().trim().max(40).optional(),
      templateName: z.string().trim().max(60).optional(),
      language: z.string().trim().max(10).optional(),
    })
    .default({}),
  /** Bot token / access token; omitted keeps the stored one. */
  secret: z.string().trim().min(10).max(500).optional(),
});
export const channelTestRequest = z.object({ address: z.string().trim().min(3).max(120) });

export const targetInput = z.object({
  channel: z.enum(["email", "telegram", "whatsapp"]),
  name: z.string().trim().min(2).max(80),
  address: z.string().trim().min(3).max(120),
  vendorId: uuid.nullable().optional(),
  vehicleId: uuid.nullable().optional(),
  minSeverity: z.enum(SEVERITY_LEVELS).default("info"),
  enabled: z.boolean().default(true),
});
export const targetUpdate = targetInput.partial().extend(versioned);
export const targetItem = z.object({
  id: uuid,
  channel: z.enum(["email", "telegram", "whatsapp"]),
  name: z.string(),
  address: z.string(),
  vendor: ref.nullable(),
  vehicle: vehicleRef.nullable(),
  minSeverity: z.enum(SEVERITY_LEVELS),
  enabled: z.boolean(),
  version: z.number().int(),
});
export type TargetItem = z.infer<typeof targetItem>;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
export const notificationSettings = z.object({
  quietHours: z.object({ start: hhmm, end: hhmm, bypassSeverity: z.enum(SEVERITY_LEVELS) }).nullable(),
});
export type NotificationSettings = z.infer<typeof notificationSettings>;

export const deliveryListQuery = cursorPageQuery.extend({
  status: z.enum([...DELIVERY_STATUSES, "problem"]).optional(),
  channel: z.enum(CHANNELS).optional(),
  alertId: uuid.optional(),
});

// ── inbox ──

export const inboxItem = z.object({
  id: uuid,
  alertId: uuid.nullable(),
  /** A page in the app to open; null for alerts and older messages. */
  link: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  severity: z.enum(SEVERITY_LEVELS),
  read: z.boolean(),
  createdAt: isoDateTime,
});
export type InboxItem = z.infer<typeof inboxItem>;
export const inboxReadRequest = z.object({ ids: z.array(uuid).max(200).optional(), all: z.boolean().optional() });
