import "server-only";
import { BUILT_IN_TYPES } from "@vms/domain";
import { defineCollection } from "../../core/mongo";

// Port of packages/db/src/schema/alerts.ts with the policies of migrations/0017_alerts_security.sql.

/**
 * Alert rules. A *base* rule (parentId null) is either a built-in alert type configured for the
 * whole organization, or a custom rule; vendorId / vehicleId narrow where a base rule applies.
 * An *override* (parentId set) belongs to one vendor or one vehicle and changes only the fields
 * it sets: global → vendor → vehicle, the most specific wins.
 * Organization-wide rows apply to every vendor but only tenant-scope users change them.
 */
defineCollection("alert_rules", {
  policy: { kind: "tenantVendorOrShared" },
  timestamps: true,
  defaults: () => ({
    parentId: null,
    name: null,
    vendorId: null,
    vehicleId: null,
    enabled: null,
    severity: null,
    params: null,
    conditions: null,
    forSeconds: null,
    channels: null,
    recipients: null,
    cooldownMinutes: null,
    escalation: null,
    createdBy: null,
    updatedBy: null,
    version: 1,
  }),
  indexes: [
    // One built-in base rule per type (WHERE parent_id IS NULL AND type <> 'custom').
    {
      name: "alert_rules_builtin_uq",
      key: { tenantId: 1, type: 1 },
      unique: true,
      partialFilterExpression: { parentId: { $type: "null" }, type: { $in: [...BUILT_IN_TYPES] } },
    },
    // One override per rule and scope (null vendor / vehicle compare equal, like the old coalesce()).
    {
      name: "alert_rules_override_uq",
      key: { tenantId: 1, parentId: 1, vendorId: 1, vehicleId: 1 },
      unique: true,
      partialFilterExpression: { parentId: { $type: "string" } },
    },
    { name: "alert_rules_scope_idx", key: { tenantId: 1, vendorId: 1, vehicleId: 1 } },
  ],
});

/**
 * Alerts: detected → open (notified) → acknowledged → resolved. One open alert per fingerprint;
 * a repeat while open (or soon after resolving) counts as an occurrence instead of a new alert.
 * Alerts follow the vendor scope; organization-level alerts (no vendor, e.g. overdue invoices) are
 * visible to tenant-scope users only.
 */
defineCollection("alerts", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    vendorId: null,
    vehicleId: null,
    driverId: null,
    tripId: null,
    ruleId: null,
    status: "open",
    occurrences: 1,
    lastNotifiedAt: null,
    escalatedAt: null,
    acknowledgedBy: null,
    acknowledgedAt: null,
    resolvedBy: null,
    resolvedAt: null,
    resolution: null,
    latitude: null,
    longitude: null,
    data: {},
    version: 1,
  }),
  indexes: [
    // WHERE status <> 'resolved'
    {
      name: "alerts_open_fingerprint_uq",
      key: { tenantId: 1, fingerprint: 1 },
      unique: true,
      partialFilterExpression: { status: { $in: ["open", "acknowledged"] } },
    },
    { name: "alerts_fingerprint_idx", key: { tenantId: 1, fingerprint: 1, lastDetectedAt: 1 } },
    { name: "alerts_status_idx", key: { tenantId: 1, status: 1, lastDetectedAt: 1 } },
    { name: "alerts_vehicle_idx", key: { tenantId: 1, vehicleId: 1, lastDetectedAt: 1 } },
  ],
});

/** Organization-level channel set-up (bot token, WhatsApp provider); secrets are encrypted. */
defineCollection("notification_channels", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ enabled: true, config: {}, secret: null, lastTestAt: null, lastError: null, createdBy: null, updatedBy: null, version: 1 }),
  indexes: [{ name: "notification_channels_uq", key: { tenantId: 1, channel: 1 }, unique: true }],
});

/**
 * Shared destinations: a Telegram group, a WhatsApp number, a team mailbox. Mapped to the whole
 * organization, one vendor or one vehicle; alerts there go to it on the channels the rule uses.
 */
defineCollection("notification_targets", {
  policy: { kind: "tenantVendorOrShared" },
  timestamps: true,
  defaults: () => ({ vendorId: null, vehicleId: null, minSeverity: "info", enabled: true, createdBy: null, updatedBy: null, version: 1 }),
  indexes: [{ name: "notification_targets_scope_idx", key: { tenantId: 1, channel: 1 } }],
});

/**
 * One message to one recipient on one channel. In-app deliveries are the user's notification
 * inbox. External ones are sent by the worker with retries: queued → sending → sent → delivered
 * (when the provider reports it), or retrying → failed.
 */
defineCollection("notification_deliveries", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({
    alertId: null,
    link: null,
    kind: "alert",
    userId: null,
    targetId: null,
    address: null,
    status: "queued",
    attempts: 0,
    nextAttemptAt: new Date(),
    provider: null,
    providerMessageId: null,
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
  }),
  indexes: [
    { name: "notification_deliveries_due_idx", key: { status: 1, nextAttemptAt: 1 } },
    { name: "notification_deliveries_inbox_idx", key: { tenantId: 1, userId: 1, createdAt: -1 }, partialFilterExpression: { channel: "in_app" } },
    { name: "notification_deliveries_alert_idx", key: { tenantId: 1, alertId: 1 } },
    {
      name: "notification_deliveries_provider_uq",
      key: { provider: 1, providerMessageId: 1 },
      unique: true,
      partialFilterExpression: { providerMessageId: { $type: "string" } },
    },
  ],
});
