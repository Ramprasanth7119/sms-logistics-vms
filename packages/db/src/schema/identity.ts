import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { actors, syncColumns, timestamps, tsz } from "./columns";

export const tenants = pgTable(
  "tenants",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    countryCode: text("country_code").notNull().default("IN"),
    currency: text("currency").notNull().default("INR"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    status: text("status").notNull().default("active"),
    settings: jsonb("settings").notNull().default({}),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    uniqueIndex("tenants_slug_uq").on(t.slug),
    check("tenants_status_ck", sql`${t.status} in ('active', 'suspended')`),
    check("tenants_country_ck", sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
    check("tenants_currency_ck", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const vendors = pgTable(
  "vendors",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    legalName: text("legal_name"),
    gstin: text("gstin"),
    pan: text("pan"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    contactEmail: text("contact_email"),
    address: jsonb("address").notNull().default({}),
    notes: text("notes"),
    status: text("status").notNull().default("active"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("vendors_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("vendors_tenant_code_uq").on(t.tenantId, t.code).where(sql`${t.deletedAt} is null`),
    check("vendors_status_ck", sql`${t.status} in ('active', 'inactive')`),
  ],
);

/** Global identities. A user can belong to several tenants through memberships. */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    email: text("email"),
    phone: text("phone"),
    name: text("name").notNull(),
    passwordHash: text("password_hash"),
    status: text("status").notNull().default("active"),
    isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
    mfaEnabled: boolean("mfa_enabled").notNull().default(false),
    failedLoginCount: integer("failed_login_count").notNull().default(0),
    lockedUntil: tsz("locked_until"),
    lastLoginAt: tsz("last_login_at"),
    passwordChangedAt: tsz("password_changed_at"),
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("users_email_uq").on(sql`lower(${t.email})`).where(sql`${t.email} is not null`),
    uniqueIndex("users_phone_uq").on(t.phone).where(sql`${t.phone} is not null`),
    check("users_contact_ck", sql`${t.email} is not null or ${t.phone} is not null`),
    check("users_status_ck", sql`${t.status} in ('active', 'disabled')`),
  ],
);

export const permissions = pgTable("permissions", {
  key: text("key").primaryKey(),
  module: text("module").notNull(),
  description: text("description").notNull(),
});

/** System roles have tenant_id = null; tenant-defined custom roles are reserved for a later phase. */
export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    allowedScopes: text("allowed_scopes").array().notNull(),
    isSystem: boolean("is_system").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("roles_system_key_uq").on(t.key).where(sql`${t.tenantId} is null`),
    uniqueIndex("roles_tenant_key_uq").on(t.tenantId, t.key).where(sql`${t.tenantId} is not null`),
  ],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key")
      .notNull()
      .references(() => permissions.key, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionKey] })],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    scopeType: text("scope_type").notNull(),
    status: text("status").notNull().default("active"),
    ...actors,
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("memberships_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("memberships_tenant_user_uq").on(t.tenantId, t.userId),
    index("memberships_user_idx").on(t.userId),
    check("memberships_scope_ck", sql`${t.scopeType} in ('tenant', 'vendor', 'self')`),
    check("memberships_status_ck", sql`${t.status} in ('active', 'invited', 'disabled')`),
  ],
);

/** Vendors a vendor/self-scoped membership may see. Composite FKs keep both sides in one tenant. */
export const membershipVendors = pgTable(
  "membership_vendors",
  {
    tenantId: uuid("tenant_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.membershipId, t.vendorId] }),
    foreignKey({
      name: "membership_vendors_membership_fk",
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "membership_vendors_vendor_fk",
      columns: [t.tenantId, t.vendorId],
      foreignColumns: [vendors.tenantId, vendors.id],
    }),
    index("membership_vendors_vendor_idx").on(t.tenantId, t.vendorId),
  ],
);
