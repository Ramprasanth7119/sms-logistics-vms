import "server-only";
import { defineCollection } from "../../core/mongo";

// Port of packages/db/src/schema/platform.ts `files` (policy from 0001_security.sql:
// tenant_id = current AND ((vendor_id IS NULL AND scope = 'tenant') OR vendor visible)).
defineCollection("files", {
  policy: { kind: "tenantVendorOrTenant" },
  timestamps: true,
  defaults: () => ({ vendorId: null, status: "pending", createdBy: null, updatedBy: null, version: 1, deletedAt: null }),
  indexes: [{ key: { tenantId: 1, ownerType: 1, ownerId: 1 }, name: "files_owner_idx" }, { key: { storageKey: 1 }, name: "files_storage_key_idx" }],
});
