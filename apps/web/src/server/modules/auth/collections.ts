import "server-only";
import type { Document, Filter } from "mongodb";
import { defineCollection } from "@/server/core/mongo";

// Identity and authentication tables (packages/db/src/schema/identity.ts + auth.ts) with the
// RLS policies of packages/db/migrations/0001_security.sql. Global identity tables are reachable
// only through sys(); the sign-in flows used db.global()/txAs() for them as well.

const NOTHING: Filter<Document> = { _id: { $exists: false } };
const now = () => new Date();
/** Port of the hourly housekeeping job: expired auth artefacts are purged one day after expiry. */
const PURGE_AFTER_EXPIRY_SECONDS = 24 * 3600;

defineCollection("users", {
  policy: { kind: "global" },
  timestamps: true,
  defaults: () => ({
    email: null,
    phone: null,
    passwordHash: null,
    status: "active",
    isPlatformAdmin: false,
    mfaEnabled: false,
    failedLoginCount: 0,
    lockedUntil: null,
    lastLoginAt: null,
    passwordChangedAt: null,
    version: 1,
  }),
  indexes: [
    // users_email_uq on lower(email): a case-insensitive unique index. Queries by email pass the same collation.
    {
      key: { email: 1 },
      name: "users_email_uq",
      unique: true,
      partialFilterExpression: { email: { $type: "string" } },
      collation: { locale: "en", strength: 2 },
    },
    { key: { phone: 1 }, name: "users_phone_uq", unique: true, partialFilterExpression: { phone: { $type: "string" } } },
  ],
});

defineCollection("permissions", { policy: { kind: "global" } });

defineCollection("roles", {
  // roles_select: tenant_id IS NULL OR tenant_id = app_current_tenant(). The API has no write grant.
  policy: {
    kind: "custom",
    read: (auth) => (auth?.tenantId ? { $or: [{ tenantId: null }, { tenantId: auth.tenantId }] } : { tenantId: null }),
    check: () => false,
  },
  timestamps: true,
  defaults: () => ({ tenantId: null, description: "", isSystem: false }),
  indexes: [
    { key: { key: 1 }, name: "roles_system_key_uq", unique: true, partialFilterExpression: { tenantId: { $type: "null" } } },
    { key: { tenantId: 1, key: 1 }, name: "roles_tenant_key_uq", unique: true, partialFilterExpression: { tenantId: { $type: "string" } } },
  ],
});

/** _id = `${roleId}:${permissionKey}` (composite primary key). */
defineCollection("role_permissions", {
  policy: { kind: "global" },
  indexes: [{ key: { roleId: 1 } }, { key: { permissionKey: 1 } }],
});

defineCollection("tenants", {
  // tenants_select: id = app_current_tenant() OR app_is_platform() OR id IN (own memberships).
  // Platform listing and the sign-in flows (own memberships) read through sys() with explicit filters.
  policy: {
    kind: "custom",
    read: (auth) => (auth?.tenantId ? ({ _id: auth.tenantId } as unknown as Filter<Document>) : NOTHING),
    check: (auth, doc) => !!auth?.tenantId && (doc._id ?? doc.id) === auth.tenantId,
  },
  timestamps: true,
  defaults: () => ({
    countryCode: "IN",
    currency: "INR",
    timezone: "Asia/Kolkata",
    status: "active",
    settings: {},
    createdBy: null,
    updatedBy: null,
    version: 1,
    deletedAt: null,
  }),
  indexes: [{ key: { slug: 1 }, name: "tenants_slug_uq", unique: true }],
});

/**
 * memberships_select: user_id = app_current_user() OR (tenant_id = app_current_tenant() AND
 * (app_scope() = 'tenant' OR EXISTS (membership_vendors mv WHERE app_vendor_visible(mv.vendor_id)))).
 * The EXISTS sub-query cannot be expressed in a filter, so memberships carry `vendorIds`, a copy
 * of their membership_vendors rows, kept in step by every writer (users, tenants, fleet drivers).
 */
defineCollection("memberships", {
  policy: {
    kind: "custom",
    customerRead: (auth) => ({ userId: auth.userId }),
    read: (auth) => {
      if (!auth || auth.system) return auth?.system && auth.tenantId ? { tenantId: auth.tenantId } : NOTHING;
      const own: Filter<Document> = { userId: auth.userId };
      if (!auth.tenantId) return own;
      if (auth.scope === "tenant") return { $or: [own, { tenantId: auth.tenantId }] };
      if (auth.scope === "vendor" || auth.scope === "self") return { $or: [own, { tenantId: auth.tenantId, vendorIds: { $in: auth.vendorIds } }] };
      return own;
    },
    // memberships_insert / memberships_update WITH CHECK (tenant_id = app_current_tenant())
    check: (auth, doc) => !!auth?.tenantId && doc.tenantId === auth.tenantId,
  },
  timestamps: true,
  defaults: () => ({ status: "active", createdBy: null, updatedBy: null, version: 1, vendorIds: [], customerIds: [] }),
  indexes: [
    { key: { tenantId: 1, userId: 1 }, name: "memberships_tenant_user_uq", unique: true },
    { key: { userId: 1 }, name: "memberships_user_idx" },
    { key: { tenantId: 1, roleId: 1, status: 1 } },
    { key: { tenantId: 1, vendorIds: 1 } },
  ],
});

/** _id = `${membershipId}:${vendorId}` (composite primary key). */
defineCollection("membership_vendors", {
  policy: { kind: "tenantVendor" },
  indexes: [{ key: { tenantId: 1, vendorId: 1 }, name: "membership_vendors_vendor_idx" }, { key: { membershipId: 1 } }],
});

defineCollection("sessions", {
  policy: { kind: "global" },
  defaults: () => ({
    tenantId: null,
    membershipId: null,
    clientType: "web",
    deviceLabel: null,
    userAgent: null,
    ip: null,
    mfaVerified: false,
    createdAt: now(),
    lastSeenAt: now(),
    revokedAt: null,
    revokedReason: null,
  }),
  indexes: [{ key: { userId: 1 }, name: "sessions_user_idx" }, { key: { userId: 1, lastSeenAt: -1 } }],
});

defineCollection("refresh_tokens", {
  policy: { kind: "global" },
  defaults: () => ({ parentId: null, createdAt: now(), usedAt: null, revokedAt: null }),
  indexes: [
    { key: { tokenHash: 1 }, name: "refresh_tokens_hash_uq", unique: true },
    { key: { sessionId: 1 }, name: "refresh_tokens_session_idx" },
    { key: { parentId: 1 } },
    { key: { expiresAt: 1 }, name: "refresh_tokens_purge", expireAfterSeconds: PURGE_AFTER_EXPIRY_SECONDS },
  ],
});

/** _id = userId (primary key). */
defineCollection("mfa_totp", {
  policy: { kind: "global" },
  defaults: () => ({ confirmedAt: null, lastUsedStep: null, createdAt: now() }),
});

defineCollection("mfa_recovery_codes", {
  policy: { kind: "global" },
  defaults: () => ({ usedAt: null, createdAt: now() }),
  indexes: [{ key: { userId: 1 }, name: "mfa_recovery_codes_user_idx" }, { key: { userId: 1, codeHash: 1 } }],
});

defineCollection("otp_challenges", {
  policy: { kind: "global" },
  defaults: () => ({ userId: null, attempts: 0, ip: null, createdAt: now(), consumedAt: null }),
  indexes: [
    { key: { phone: 1, createdAt: -1 }, name: "otp_challenges_phone_idx" },
    { key: { expiresAt: 1 }, name: "otp_challenges_purge", expireAfterSeconds: PURGE_AFTER_EXPIRY_SECONDS },
  ],
});

defineCollection("password_tokens", {
  policy: { kind: "global" },
  defaults: () => ({ createdAt: now(), usedAt: null }),
  indexes: [
    { key: { tokenHash: 1 }, name: "password_tokens_hash_uq", unique: true },
    { key: { userId: 1, purpose: 1 } },
    { key: { expiresAt: 1 }, name: "password_tokens_purge", expireAfterSeconds: PURGE_AFTER_EXPIRY_SECONDS },
  ],
});

// Replacements for the Redis keys the sign-in flows used. Stored in MongoDB (not per-process
// memory) so they hold across server instances: `mfa-pending:<jti>` and `otp-window:<phone>`.
defineCollection("auth_challenges", {
  policy: { kind: "global" },
  indexes: [{ key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
});
/** Failed sign-ins and cool-downs, kept apart from the hash-chained audit log so a flood cannot slow it (90 days). */
defineCollection("auth_events", {
  policy: { kind: "global" },
  indexes: [{ key: { userId: 1, action: 1, at: -1 } }, { key: { at: 1 }, expireAfterSeconds: 90 * 86_400 }],
});
defineCollection("auth_counters", {
  policy: { kind: "global" },
  indexes: [{ key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
});
