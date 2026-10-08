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
defineCollection("event_outbox", {
  policy: { kind: "global" },
  indexes: [{ key: { publishedAt: 1, recordedAt: 1 } }],
});
defineCollection("processed_events", { policy: { kind: "global" } });
defineCollection("idempotency_keys", {
  policy: { kind: "user" },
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
