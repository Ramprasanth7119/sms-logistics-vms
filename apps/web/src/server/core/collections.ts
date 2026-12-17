import "server-only";
import { defineCollection } from "./mongo";

// Platform collections owned by the core (audit, outbox, idempotency, sync log).

defineCollection("audit_logs", {
  policy: { kind: "tenant" },
  appendOnly: true,
  indexes: [
    { key: { tenantId: 1, seq: -1 } },
    { key: { tenantId: 1, occurredAt: -1 } },
    { key: { tenantId: 1, entityType: 1, entityId: 1 } },
  ],
});
defineCollection("audit_chain", { policy: { kind: "global" } });
// Results of the weekly audit-chain check (modules/audit/jobs.ts).
defineCollection("audit_verifications", { policy: { kind: "global" }, indexes: [{ key: { at: -1 } }] });
defineCollection("event_outbox", {
  policy: { kind: "global" },
  indexes: [
    { key: { publishedAt: 1, recordedAt: 1 } },
    // Published events are removed after 30 days; unpublished ones (publishedAt null) are kept.
    { key: { publishedAt: 1 }, name: "event_outbox_published_ttl", expireAfterSeconds: 30 * 86_400 },
  ],
});
defineCollection("processed_events", {
  policy: { kind: "global" },
  indexes: [{ key: { processedAt: 1 }, name: "processed_events_ttl", expireAfterSeconds: 30 * 86_400 }],
});
defineCollection("idempotency_keys", {
  policy: { kind: "user" },
  indexes: [{ key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
});
defineCollection("tx_locks", { policy: { kind: "global" } });
defineCollection("rate_limits", {
  policy: { kind: "global" },
  indexes: [{ key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
});
defineCollection("sync_counters", { policy: { kind: "global" } });
defineCollection("sync_change_log", {
  // (vendor_id IS NULL AND (tenant_wide OR scope = 'tenant')) OR app_vendor_visible(vendor_id)
  policy: {
    kind: "custom",
    read: (auth) => {
      if (!auth?.tenantId) return { _id: { $exists: false } };
      if (auth.scope === "tenant") return { tenantId: auth.tenantId };
      return { tenantId: auth.tenantId, $or: [{ vendorId: null, tenantWide: true }, { vendorId: { $in: auth.vendorIds } }] };
    },
    check: () => false,
  },
  indexes: [{ key: { tenantId: 1, seq: 1 }, unique: true }, { key: { tenantId: 1, entity: 1, entityId: 1, vendorId: 1, seq: -1 } }],
});
defineCollection("app_meta", { policy: { kind: "global" } });

/** Per-tenant named counters (old next_tenant_counter()): _id = `${tenantId}:${key}`, field `value`. Use via sys() + $inc. */
defineCollection("tenant_counters", { policy: { kind: "global" } });
