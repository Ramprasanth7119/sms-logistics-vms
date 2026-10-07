import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { tsz } from "./columns";
import { memberships, tenants, users } from "./identity";

/** One row per signed-in device. Revoking a session immediately invalidates its access tokens. */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    tenantId: uuid("tenant_id").references(() => tenants.id),
    membershipId: uuid("membership_id").references(() => memberships.id),
    clientType: text("client_type").notNull().default("web"),
    deviceLabel: text("device_label"),
    userAgent: text("user_agent"),
    ip: text("ip"),
    mfaVerified: boolean("mfa_verified").notNull().default(false),
    createdAt: tsz("created_at").notNull().defaultNow(),
    lastSeenAt: tsz("last_seen_at").notNull().defaultNow(),
    expiresAt: tsz("expires_at").notNull(),
    revokedAt: tsz("revoked_at"),
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    index("sessions_user_idx").on(t.userId),
    check("sessions_client_ck", sql`${t.clientType} in ('web', 'mobile')`),
  ],
);

/** Rotating refresh tokens. Only a SHA-256 hash is stored. Reuse of a used token revokes the session. */
export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    parentId: uuid("parent_id"),
    createdAt: tsz("created_at").notNull().defaultNow(),
    expiresAt: tsz("expires_at").notNull(),
    usedAt: tsz("used_at"),
    revokedAt: tsz("revoked_at"),
  },
  (t) => [uniqueIndex("refresh_tokens_hash_uq").on(t.tokenHash), index("refresh_tokens_session_idx").on(t.sessionId)],
);

export const mfaTotp = pgTable("mfa_totp", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** AES-256-GCM encrypted base32 secret. */
  secretEncrypted: text("secret_encrypted").notNull(),
  confirmedAt: tsz("confirmed_at"),
  lastUsedStep: integer("last_used_step"),
  createdAt: tsz("created_at").notNull().defaultNow(),
});

export const mfaRecoveryCodes = pgTable(
  "mfa_recovery_codes",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: tsz("used_at"),
    createdAt: tsz("created_at").notNull().defaultNow(),
  },
  (t) => [index("mfa_recovery_codes_user_idx").on(t.userId)],
);

export const otpChallenges = pgTable(
  "otp_challenges",
  {
    id: uuid("id").primaryKey(),
    phone: text("phone").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    ip: text("ip"),
    createdAt: tsz("created_at").notNull().defaultNow(),
    expiresAt: tsz("expires_at").notNull(),
    consumedAt: tsz("consumed_at"),
  },
  (t) => [index("otp_challenges_phone_idx").on(t.phone, t.createdAt)],
);

/** Single-use tokens for password reset and account invitation. */
export const passwordTokens = pgTable(
  "password_tokens",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdAt: tsz("created_at").notNull().defaultNow(),
    expiresAt: tsz("expires_at").notNull(),
    usedAt: tsz("used_at"),
  },
  (t) => [
    uniqueIndex("password_tokens_hash_uq").on(t.tokenHash),
    check("password_tokens_purpose_ck", sql`${t.purpose} in ('reset', 'invite')`),
  ],
);
