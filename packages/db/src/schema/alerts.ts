import { sql } from "drizzle-orm";
import { boolean, check, doublePrecision, foreignKey, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actors, timestamps, tsz } from "./columns";
import { drivers, vehicles } from "./fleet";
import { tenants, users } from "./identity";
import { trips } from "./tracking";

/**
 * Alert rules. A *base* rule (parent_id null) is either a built-in alert type configured for the
 * whole organization, or a custom rule; vendor_id / vehicle_id narrow where a base rule applies.
 * An *override* (parent_id set) belongs to one vendor or one vehicle and changes only the fields
 * it sets: global → vendor → vehicle, the most specific wins.
 */
export const alertRules = pgTable(
  "alert_rules",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    parentId: uuid("parent_id"),
    /** Built-in alert type, or 'custom'. */
    type: text("type").notNull(),
    name: text("name"),
    vendorId: uuid("vendor_id"),
    vehicleId: uuid("vehicle_id"),
    /** Null on an override: inherit. */
    enabled: boolean("enabled"),
    severity: text("severity"),
    /** Thresholds, e.g. { speedKph: 80, durationS: 30 }; merged key by key down the hierarchy. */
    params: jsonb("params"),
    /** Custom rules: conditions that must all hold for for_seconds. */
    conditions: jsonb("conditions"),
    forSeconds: integer("for_seconds"),
    /** in_app | email | telegram | whatsapp */
    channels: text("channels").array(),
    /** { roles: string[], userIds: string[] } */
    recipients: jsonb("recipients"),
    cooldownMinutes: integer("cooldown_minutes"),
    /** { afterMinutes, roles } — notify more people while an alert stays unacknowledged. */
    escalation: jsonb("escalation"),
    ...actors,
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("alert_rules_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "alert_rules_parent_fk", columns: [t.tenantId, t.parentId], foreignColumns: [t.tenantId, t.id] }).onDelete("cascade"),
    foreignKey({ name: "alert_rules_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    // One built-in base rule per type; one override per rule and scope.
    uniqueIndex("alert_rules_builtin_uq").on(t.tenantId, t.type).where(sql`${t.parentId} is null and ${t.type} <> 'custom'`),
    uniqueIndex("alert_rules_override_uq").on(t.tenantId, t.parentId, sql`coalesce(${t.vendorId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`coalesce(${t.vehicleId}, '00000000-0000-0000-0000-000000000000'::uuid)`).where(sql`${t.parentId} is not null`),
    index("alert_rules_scope_idx").on(t.tenantId, t.vendorId, t.vehicleId),
    check("alert_rules_severity_ck", sql`${t.severity} is null or ${t.severity} in ('info','warning','serious','critical')`),
    check("alert_rules_override_ck", sql`${t.parentId} is null or ${t.vendorId} is not null or ${t.vehicleId} is not null`),
    check("alert_rules_cooldown_ck", sql`${t.cooldownMinutes} is null or ${t.cooldownMinutes} between 0 and 10080`),
  ],
);

/**
 * Alerts: detected → open (notified) → acknowledged → resolved. One open alert per fingerprint;
 * a repeat while open (or soon after resolving) counts as an occurrence instead of a new alert.
 */
export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id"),
    vehicleId: uuid("vehicle_id"),
    driverId: uuid("driver_id"),
    tripId: uuid("trip_id"),
    ruleId: uuid("rule_id"),
    type: text("type").notNull(),
    severity: text("severity").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull().default("open"),
    occurrences: integer("occurrences").notNull().default(1),
    firstDetectedAt: tsz("first_detected_at").notNull(),
    lastDetectedAt: tsz("last_detected_at").notNull(),
    lastNotifiedAt: tsz("last_notified_at"),
    escalatedAt: tsz("escalated_at"),
    acknowledgedBy: uuid("acknowledged_by"),
    acknowledgedAt: tsz("acknowledged_at"),
    resolvedBy: uuid("resolved_by"),
    resolvedAt: tsz("resolved_at"),
    /** Who or what resolved it: a note, or the automatic reason (e.g. "back online"). */
    resolution: text("resolution"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    data: jsonb("data").notNull().default({}),
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("alerts_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "alerts_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "alerts_driver_fk", columns: [t.tenantId, t.driverId], foreignColumns: [drivers.tenantId, drivers.id] }),
    foreignKey({ name: "alerts_trip_fk", columns: [t.tenantId, t.tripId], foreignColumns: [trips.tenantId, trips.id] }),
    foreignKey({ name: "alerts_rule_fk", columns: [t.tenantId, t.ruleId], foreignColumns: [alertRules.tenantId, alertRules.id] }).onDelete("set null"),
    uniqueIndex("alerts_open_fingerprint_uq").on(t.tenantId, t.fingerprint).where(sql`${t.status} <> 'resolved'`),
    index("alerts_fingerprint_idx").on(t.tenantId, t.fingerprint, t.lastDetectedAt),
    index("alerts_status_idx").on(t.tenantId, t.status, t.lastDetectedAt),
    index("alerts_vehicle_idx").on(t.tenantId, t.vehicleId, t.lastDetectedAt),
    check("alerts_status_ck", sql`${t.status} in ('open','acknowledged','resolved')`),
    check("alerts_severity_ck", sql`${t.severity} in ('info','warning','serious','critical')`),
  ],
);

/** Organization-level channel set-up (bot token, WhatsApp provider); secrets are encrypted. */
export const notificationChannels = pgTable(
  "notification_channels",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    channel: text("channel").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Non-secret settings (provider, phone number id, template name, …). */
    config: jsonb("config").notNull().default({}),
    /** Encrypted secret (bot token, access token). */
    secret: text("secret"),
    lastTestAt: tsz("last_test_at"),
    lastError: text("last_error"),
    ...actors,
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [uniqueIndex("notification_channels_uq").on(t.tenantId, t.channel), check("notification_channels_channel_ck", sql`${t.channel} in ('email','telegram','whatsapp')`)],
);

/**
 * Shared destinations: a Telegram group, a WhatsApp number, a team mailbox. Mapped to the whole
 * organization, one vendor or one vehicle; alerts there go to it on the channels the rule uses.
 */
export const notificationTargets = pgTable(
  "notification_targets",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    channel: text("channel").notNull(),
    name: text("name").notNull(),
    /** Chat id, E.164 phone number or email address. */
    address: text("address").notNull(),
    vendorId: uuid("vendor_id"),
    vehicleId: uuid("vehicle_id"),
    minSeverity: text("min_severity").notNull().default("info"),
    enabled: boolean("enabled").notNull().default(true),
    ...actors,
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("notification_targets_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "notification_targets_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    index("notification_targets_scope_idx").on(t.tenantId, t.channel),
    check("notification_targets_channel_ck", sql`${t.channel} in ('email','telegram','whatsapp')`),
    check("notification_targets_severity_ck", sql`${t.minSeverity} in ('info','warning','serious','critical')`),
  ],
);

/**
 * One message to one recipient on one channel. In-app deliveries are the user's notification
 * inbox. External ones are sent by the worker with retries: queued → sending → sent → delivered
 * (when the provider reports it), or retrying → failed.
 */
export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    alertId: uuid("alert_id"),
    /** alert | repeat | escalation | test */
    kind: text("kind").notNull().default("alert"),
    channel: text("channel").notNull(),
    userId: uuid("user_id").references(() => users.id),
    targetId: uuid("target_id"),
    address: text("address"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    severity: text("severity").notNull(),
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tsz("next_attempt_at").notNull().defaultNow(),
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    sentAt: tsz("sent_at"),
    deliveredAt: tsz("delivered_at"),
    readAt: tsz("read_at"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "notification_deliveries_alert_fk", columns: [t.tenantId, t.alertId], foreignColumns: [alerts.tenantId, alerts.id] }).onDelete("cascade"),
    index("notification_deliveries_due_idx").on(t.nextAttemptAt).where(sql`${t.status} in ('queued','retrying')`),
    index("notification_deliveries_inbox_idx").on(t.tenantId, t.userId, t.createdAt).where(sql`${t.channel} = 'in_app'`),
    index("notification_deliveries_alert_idx").on(t.tenantId, t.alertId),
    uniqueIndex("notification_deliveries_provider_uq").on(t.provider, t.providerMessageId).where(sql`${t.providerMessageId} is not null`),
    check("notification_deliveries_channel_ck", sql`${t.channel} in ('in_app','email','telegram','whatsapp')`),
    check("notification_deliveries_status_ck", sql`${t.status} in ('queued','sending','sent','delivered','read','retrying','failed','skipped')`),
  ],
);
