import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { LoginRequest, MeResponse, OtpVerifyRequest } from "@vms/contracts";
import { otpChallenges, passwordTokens, sessions, type Transaction, users } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import argon2 from "argon2";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { type AuthContext, requestContext } from "../../common/context/request-context";
import { randomDigits, randomToken, safeEqual, sha256Hex } from "../../common/crypto";
import { Errors } from "../../common/errors";
import { ENV, type Env } from "../../config/env";
import { DatabaseService } from "../../infra/database/database.service";
import { actionEmail, MailService } from "../../infra/messaging/mail.service";
import { SmsService } from "../../infra/messaging/sms.service";
import { RedisService } from "../../infra/redis/redis.service";
import { AuditService } from "../audit/audit.service";
import { AccessService, MFA_REQUIRED_ROLES, type MembershipAccess } from "./access.service";
import { MfaService } from "./mfa.service";
import { type SessionState, SessionService } from "./session.service";
import { TokenService } from "./token.service";
import { UserDirectoryService } from "./user-directory.service";

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_SECONDS = 15 * 60;
const OTP_TTL_SECONDS = 5 * 60;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_WINDOW = 3;
const OTP_WINDOW_SECONDS = 10 * 60;
const MFA_MAX_ATTEMPTS = 5;
export const RESET_TOKEN_TTL_SECONDS = 30 * 60;
export const INVITE_TOKEN_TTL_SECONDS = 7 * 24 * 3600;
const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export interface ClientInfo {
  clientType: "web" | "mobile";
  ip: string | null;
  userAgent: string | null;
}

export interface IssuedTokens {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  me: MeResponse;
}

export type LoginOutcome = { kind: "tokens"; tokens: IssuedTokens } | { kind: "mfa"; mfaToken: string };

type UserRow = typeof users.$inferSelect;

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  /** Hash verified when the account does not exist, so response time does not reveal it. */
  private dummyHash = "";

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly access: AccessService,
    private readonly directory: UserDirectoryService,
    private readonly mfa: MfaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly sms: SmsService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await argon2.hash(randomToken(16), ARGON2_OPTIONS);
  }

  hashPassword(password: string): Promise<string> {
    return argon2.hash(password, ARGON2_OPTIONS);
  }

  // ── Email + password ────────────────────────────────────────────────────

  async loginWithPassword(req: LoginRequest, client: ClientInfo): Promise<LoginOutcome> {
    const user = await this.directory.findByEmail(req.email);
    if (!user || !user.passwordHash) {
      await argon2.verify(this.dummyHash, req.password).catch(() => false);
      await this.auditAnonymous("auth.login_failed", { reason: "unknown_account" });
      throw Errors.invalidCredentials();
    }

    const now = Date.now();
    if (user.lockedUntil && user.lockedUntil.getTime() > now) {
      throw Errors.accountLocked(Math.ceil((user.lockedUntil.getTime() - now) / 1000));
    }

    const valid = await argon2.verify(user.passwordHash, req.password).catch(() => false);
    if (!valid) {
      await this.registerFailedLogin(user);
      throw Errors.invalidCredentials();
    }
    if (user.status !== "active") throw Errors.accountDisabled();

    await this.db.global((tx) =>
      tx.update(users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, user.id)),
    );
    if (argon2.needsRehash(user.passwordHash, ARGON2_OPTIONS)) {
      const rehashed = await this.hashPassword(req.password);
      await this.db.global((tx) => tx.update(users).set({ passwordHash: rehashed }).where(eq(users.id, user.id)));
    }

    if (user.mfaEnabled) {
      const { token, jti } = await this.tokens.signMfa(user.id, client.clientType);
      await this.redis.client.set(`mfa-pending:${jti}`, "1", "EX", 5 * 60);
      return { kind: "mfa", mfaToken: token };
    }
    return { kind: "tokens", tokens: await this.startSession(user, client, false, "password") };
  }

  async verifyMfa(mfaToken: string, code: string, client: ClientInfo): Promise<IssuedTokens> {
    const claims = await this.tokens.verifyMfa(mfaToken);
    const pendingKey = `mfa-pending:${claims.jti}`;
    const attempts = await this.redis.client.incr(pendingKey);
    // The key is created with value 1 when the challenge opens, so INCR returning 1 means it no longer exists.
    if (attempts === 1 || attempts > MFA_MAX_ATTEMPTS + 1) {
      await this.redis.client.del(pendingKey);
      throw Errors.mfaInvalid();
    }

    const user = await this.db.global(async (tx) => (await tx.select().from(users).where(eq(users.id, claims.sub)))[0]);
    if (!user || user.status !== "active") throw Errors.mfaInvalid();

    const ok = await this.db.global((tx) => this.mfa.verifyCode(tx, user.id, code));
    if (!ok) {
      await this.auditUser(user, null, "auth.mfa_failed", {});
      throw Errors.mfaInvalid();
    }
    await this.redis.client.del(pendingKey);
    return this.startSession(user, { ...client, clientType: claims.clientType }, true, "mfa");
  }

  // ── Phone OTP (drivers) ─────────────────────────────────────────────────

  /** Always succeeds from the caller's point of view, so it cannot be used to discover phone numbers. */
  async requestOtp(phone: string, ip: string | null): Promise<void> {
    const sentInWindow = await this.redis.hit(`otp-window:${phone}`, OTP_WINDOW_SECONDS);
    if (sentInWindow > OTP_MAX_PER_WINDOW) return;

    const user = await this.directory.findByPhone(phone);
    if (!user || user.status !== "active") return;

    const code = randomDigits(6);
    const id = uuidv7();
    await this.db.global(async (tx) => {
      await tx
        .update(otpChallenges)
        .set({ consumedAt: new Date() })
        .where(and(eq(otpChallenges.phone, phone), isNull(otpChallenges.consumedAt)));
      await tx.insert(otpChallenges).values({
        id,
        phone,
        userId: user.id,
        codeHash: sha256Hex(`${id}:${code}`),
        ip,
        expiresAt: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
      });
    });
    await this.sms.send({ to: phone, text: `${code} is your VMS sign-in code. It expires in 5 minutes. Do not share it.` });
  }

  async verifyOtp(req: OtpVerifyRequest, client: ClientInfo): Promise<LoginOutcome> {
    const challenge = await this.db.global(async (tx) => {
      const row = (
        await tx
          .select()
          .from(otpChallenges)
          .where(and(eq(otpChallenges.phone, req.phone), isNull(otpChallenges.consumedAt), gt(otpChallenges.expiresAt, sql`now()`)))
          .orderBy(desc(otpChallenges.createdAt))
          .limit(1)
          .for("update")
      )[0];
      if (!row || row.attempts >= OTP_MAX_ATTEMPTS) return null;
      const matches = safeEqual(row.codeHash, sha256Hex(`${row.id}:${req.code}`));
      await tx
        .update(otpChallenges)
        .set(matches ? { consumedAt: new Date() } : { attempts: row.attempts + 1 })
        .where(eq(otpChallenges.id, row.id));
      return matches ? row : null;
    });
    if (!challenge?.userId) throw Errors.otpInvalid();

    const user = await this.db.global(async (tx) => (await tx.select().from(users).where(eq(users.id, challenge.userId!)))[0]);
    if (!user || user.status !== "active") throw Errors.otpInvalid();
    if (user.mfaEnabled) {
      const { token, jti } = await this.tokens.signMfa(user.id, client.clientType);
      await this.redis.client.set(`mfa-pending:${jti}`, "1", "EX", 5 * 60);
      return { kind: "mfa", mfaToken: token };
    }
    return { kind: "tokens", tokens: await this.startSession(user, client, false, "otp") };
  }

  // ── Session lifecycle ───────────────────────────────────────────────────

  async refresh(rawToken: string): Promise<IssuedTokens> {
    const result = await this.sessions.rotate(rawToken);
    if (result.status === "invalid") throw Errors.tokenInvalid("Your session has expired. Sign in again.");
    if (result.status === "reused") {
      await this.sessions.revoke(result.sessionId, "refresh_token_reuse");
      const user = await this.directory.getSummary(result.userId);
      await this.db.global((tx) =>
        this.audit.record(tx, {
          tenantId: null,
          action: "auth.refresh_token_reuse",
          entityType: "session",
          entityId: result.sessionId,
          actor: { type: "user", id: result.userId, name: user?.name ?? null },
        }),
      );
      this.logger.warn({ sessionId: result.sessionId }, "Refresh token reuse detected — session revoked");
      throw Errors.sessionRevoked();
    }

    const { session } = result;
    const user = await this.directory.getSummary(session.userId);
    if (!user || user.status !== "active") {
      await this.sessions.revoke(session.id, "user_disabled");
      throw Errors.sessionRevoked();
    }
    // Membership may have been disabled since the last refresh.
    let membership: MembershipAccess | null = null;
    if (session.membershipId) {
      membership = await this.access.getMembershipAccess(session.membershipId, session.userId);
      if (!membership || membership.status !== "active" || membership.tenantStatus !== "active") {
        const fallback = await this.pickMembership(session.userId, null);
        if (!fallback && !user.isPlatformAdmin) {
          await this.sessions.revoke(session.id, "access_removed");
          throw Errors.sessionRevoked();
        }
        membership = fallback;
        await this.sessions.switchTenant(session.id, fallback?.tenantId ?? null, fallback?.membershipId ?? null);
      }
    }
    return this.issueAccess({ ...session, tenantId: membership?.tenantId ?? null, membershipId: membership?.membershipId ?? null }, result.refreshToken);
  }

  async logout(sessionId: string): Promise<void> {
    await this.sessions.revoke(sessionId, "logout");
    const auth = requestContext.get()?.auth;
    await this.db.tx((tx) =>
      this.audit.record(tx, { action: "auth.logout", entityType: "session", entityId: sessionId, tenantId: auth?.tenantId ?? null }),
    );
  }

  async switchTenant(auth: AuthContext, tenantId: string, refreshToken: string | null): Promise<IssuedTokens> {
    const choices = await this.access.listTenantChoices(auth.userId);
    const choice = choices.find((c) => c.tenantId === tenantId);
    if (!choice) throw Errors.notFound("Organization");
    await this.sessions.switchTenant(auth.sessionId, choice.tenantId, choice.membershipId);
    const state = await this.sessions.getState(auth.sessionId);
    if (!state) throw Errors.sessionRevoked();
    await this.db.txAs({ tenantId, userId: auth.userId, scope: null, vendorIds: [] }, (tx) =>
      this.audit.record(tx, { tenantId, action: "auth.tenant_switched", entityType: "session", entityId: auth.sessionId }),
    );
    return this.issueAccess(state, refreshToken ?? "");
  }

  async me(userId: string, session: Pick<SessionState, "membershipId" | "mfaVerified">): Promise<MeResponse> {
    const user = await this.directory.getSummary(userId);
    if (!user) throw Errors.unauthenticated();
    const membership = session.membershipId ? await this.access.getMembershipAccess(session.membershipId, userId) : null;
    const choices = await this.access.listTenantChoices(userId);
    const privileged = user.isPlatformAdmin || (membership !== null && MFA_REQUIRED_ROLES.has(membership.roleKey));

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        mfaEnabled: user.mfaEnabled,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      tenant: membership
        ? await this.tenantInfo(membership)
        : null,
      membership: membership
        ? {
            id: membership.membershipId,
            roleKey: membership.roleKey,
            roleName: membership.roleName,
            scopeType: membership.scope,
            vendorIds: membership.vendorIds,
          }
        : null,
      permissions: [
        ...(membership?.permissions ?? []),
        ...(user.isPlatformAdmin ? AccessService.platformPermissions() : []),
      ],
      mfaSetupRequired: this.env.MFA_ENFORCEMENT && privileged && !user.mfaEnabled,
      tenants: choices.map((c) => ({ id: c.tenantId, name: c.name, slug: c.slug, roleName: c.roleName })),
    };
  }

  // ── Passwords ───────────────────────────────────────────────────────────

  /** Always succeeds from the caller's point of view (no account enumeration). */
  async forgotPassword(email: string): Promise<void> {
    const user = await this.directory.findByEmail(email);
    if (!user || user.status !== "active" || !user.email) return;
    const token = await this.createPasswordToken(user.id, "reset");
    const url = `${this.env.WEB_APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
    await this.mail.send({
      to: user.email,
      subject: "Reset your VMS password",
      ...actionEmail({
        greeting: `Hello ${user.name},`,
        body: "We received a request to reset your VMS password. The link is valid for 30 minutes.",
        actionLabel: "Reset password",
        actionUrl: url,
        footer: "If you did not request this, you can ignore this email — your password stays the same.",
      }),
    });
  }

  async sendInvite(userId: string, email: string, name: string, tenantName: string): Promise<void> {
    const token = await this.createPasswordToken(userId, "invite");
    const url = `${this.env.WEB_APP_URL}/reset-password?invite=1&token=${encodeURIComponent(token)}`;
    await this.mail.send({
      to: email,
      subject: `You have been invited to ${tenantName} on VMS`,
      ...actionEmail({
        greeting: `Hello ${name},`,
        body: `You have been invited to join ${tenantName} on VMS. Set your password to activate your account. The link is valid for 7 days.`,
        actionLabel: "Set password",
        actionUrl: url,
        footer: "If you were not expecting this invitation, you can ignore this email.",
      }),
    });
  }

  /** Complete a password reset or an invitation. Ends every existing session of the user. */
  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const tokenHash = sha256Hex(rawToken);
    const consumed = await this.db.global(async (tx) => {
      const row = (
        await tx
          .update(passwordTokens)
          .set({ usedAt: new Date() })
          .where(and(eq(passwordTokens.tokenHash, tokenHash), isNull(passwordTokens.usedAt), gt(passwordTokens.expiresAt, sql`now()`)))
          .returning()
      )[0];
      if (!row) return null;
      const user = (await tx.select().from(users).where(eq(users.id, row.userId)))[0];
      if (!user || user.status !== "active") return null;
      this.assertPasswordAllowed(newPassword, user);
      await tx
        .update(users)
        .set({
          passwordHash: await this.hashPassword(newPassword),
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
          version: sql`${users.version} + 1`,
        })
        .where(eq(users.id, user.id));
      // Invalidate any other outstanding tokens for this user.
      await tx
        .update(passwordTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordTokens.userId, user.id), isNull(passwordTokens.usedAt)));
      if (row.purpose === "invite") {
        await this.withUserContext(tx, user.id, () => tx.execute(sql`select auth_accept_invites()`));
      }
      await this.audit.record(tx, {
        tenantId: null,
        action: row.purpose === "invite" ? "auth.invite_accepted" : "auth.password_reset",
        entityType: "user",
        entityId: user.id,
        actor: { type: "user", id: user.id, name: user.name },
      });
      return user;
    });
    if (!consumed) throw Errors.tokenInvalid();
    await this.sessions.revokeAllForUser(consumed.id, "password_reset");
    await this.directory.invalidate(consumed.id);
  }

  async changePassword(auth: AuthContext, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.db.global(async (tx) => (await tx.select().from(users).where(eq(users.id, auth.userId)))[0]);
    if (!user?.passwordHash || !(await argon2.verify(user.passwordHash, currentPassword).catch(() => false))) {
      throw Errors.validation([{ path: "currentPassword", message: "The current password is incorrect" }]);
    }
    this.assertPasswordAllowed(newPassword, user);
    const hash = await this.hashPassword(newPassword);
    await this.db.tx(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash: hash, passwordChangedAt: new Date(), version: sql`${users.version} + 1` })
        .where(eq(users.id, user.id));
      await this.audit.record(tx, { action: "auth.password_changed", entityType: "user", entityId: user.id });
    });
    await this.sessions.revokeAllForUser(user.id, "password_changed", auth.sessionId);
  }

  // ── MFA enrollment ──────────────────────────────────────────────────────

  async startTotpSetup(auth: AuthContext) {
    const user = await this.directory.getSummary(auth.userId);
    return this.db.global((tx) => this.mfa.startSetup(tx, auth.userId, user?.email ?? user?.phone ?? auth.userName));
  }

  async confirmTotpSetup(auth: AuthContext, code: string): Promise<string[]> {
    const codes = await this.db.tx(async (tx) => {
      const recovery = await this.mfa.confirmSetup(tx, auth.userId, code);
      await this.audit.record(tx, { action: "auth.mfa_enabled", entityType: "user", entityId: auth.userId });
      return recovery;
    });
    await this.sessions.markMfaVerified(auth.sessionId);
    await this.directory.invalidate(auth.userId);
    return codes;
  }

  async disableTotp(auth: AuthContext, password: string): Promise<void> {
    const user = await this.db.global(async (tx) => (await tx.select().from(users).where(eq(users.id, auth.userId)))[0]);
    if (!user?.passwordHash || !(await argon2.verify(user.passwordHash, password).catch(() => false))) {
      throw Errors.validation([{ path: "password", message: "The password is incorrect" }]);
    }
    await this.db.tx(async (tx) => {
      await this.mfa.disable(tx, auth.userId);
      await this.audit.record(tx, { action: "auth.mfa_disabled", entityType: "user", entityId: auth.userId });
    });
    await this.directory.invalidate(auth.userId);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private async startSession(user: UserRow, client: ClientInfo, mfaVerified: boolean, method: string): Promise<IssuedTokens> {
    const membership = await this.pickMembership(user.id, null);
    if (!membership && !user.isPlatformAdmin) {
      throw Errors.forbidden("Your account does not have access to any organization. Contact your administrator.");
    }
    const tenantId = membership?.tenantId ?? null;
    const created = await this.db.txAs({ tenantId, userId: user.id, scope: null, vendorIds: [] }, async (tx) => {
      const result = await this.sessions.create(tx, {
        userId: user.id,
        tenantId,
        membershipId: membership?.membershipId ?? null,
        clientType: client.clientType,
        mfaVerified,
        userAgent: client.userAgent,
        ip: client.ip,
      });
      await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      await this.audit.record(tx, {
        tenantId,
        action: "auth.login",
        entityType: "session",
        entityId: result.session.id,
        after: { method, clientType: client.clientType, mfa: mfaVerified },
        actor: { type: "user", id: user.id, name: user.name },
      });
      return result;
    });
    return this.issueAccess(created.session, created.refreshToken);
  }

  /** The membership of the user's most recent session if still valid, otherwise the first available. */
  private async pickMembership(userId: string, preferredTenantId: string | null): Promise<MembershipAccess | null> {
    const choices = await this.access.listTenantChoices(userId);
    if (choices.length === 0) return null;
    let preferred = preferredTenantId;
    if (!preferred) {
      const last = await this.db.global(
        async (tx) =>
          (
            await tx
              .select({ tenantId: sessions.tenantId })
              .from(sessions)
              .where(eq(sessions.userId, userId))
              .orderBy(desc(sessions.lastSeenAt))
              .limit(1)
          )[0],
      );
      preferred = last?.tenantId ?? null;
    }
    const choice = choices.find((c) => c.tenantId === preferred) ?? choices[0]!;
    return this.access.getMembershipAccess(choice.membershipId, userId);
  }

  private async issueAccess(session: Pick<SessionState, "id" | "userId" | "tenantId" | "membershipId" | "mfaVerified">, refreshToken: string): Promise<IssuedTokens> {
    const access = await this.tokens.signAccess({
      sub: session.userId,
      sid: session.id,
      tid: session.tenantId,
      mid: session.membershipId,
    });
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshToken,
      me: await this.me(session.userId, session),
    };
  }

  private async tenantInfo(m: MembershipAccess) {
    const rows = await this.db.txAs({ tenantId: m.tenantId, userId: m.userId, scope: null, vendorIds: [] }, (tx) =>
      tx.execute<{ country_code: string; currency: string; timezone: string }>(
        sql`select country_code, currency, timezone from tenants where id = ${m.tenantId}`,
      ),
    );
    const t = rows.rows[0];
    return {
      id: m.tenantId,
      name: m.tenantName,
      slug: m.tenantSlug,
      countryCode: t?.country_code ?? "IN",
      currency: t?.currency ?? "INR",
      timezone: t?.timezone ?? "Asia/Kolkata",
    };
  }

  private async registerFailedLogin(user: UserRow): Promise<void> {
    const failed = user.failedLoginCount + 1;
    const lock = failed >= MAX_FAILED_LOGINS;
    await this.db.global(async (tx) => {
      await tx
        .update(users)
        .set(
          lock
            ? { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCKOUT_SECONDS * 1000) }
            : { failedLoginCount: failed },
        )
        .where(eq(users.id, user.id));
      await this.audit.record(tx, {
        tenantId: null,
        action: lock ? "auth.account_locked" : "auth.login_failed",
        entityType: "user",
        entityId: user.id,
        after: { failedAttempts: failed },
        actor: { type: "user", id: user.id, name: user.name },
      });
    });
  }

  private async createPasswordToken(userId: string, purpose: "reset" | "invite"): Promise<string> {
    const token = randomToken(32);
    const ttl = purpose === "reset" ? RESET_TOKEN_TTL_SECONDS : INVITE_TOKEN_TTL_SECONDS;
    await this.db.global(async (tx) => {
      await tx
        .update(passwordTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordTokens.userId, userId), eq(passwordTokens.purpose, purpose), isNull(passwordTokens.usedAt)));
      await tx.insert(passwordTokens).values({
        id: uuidv7(),
        userId,
        purpose,
        tokenHash: sha256Hex(token),
        expiresAt: new Date(Date.now() + ttl * 1000),
      });
    });
    return token;
  }

  private assertPasswordAllowed(password: string, user: Pick<UserRow, "email" | "name">): void {
    const lower = password.toLowerCase();
    const localPart = user.email?.split("@")[0]?.toLowerCase();
    if ((user.email && lower === user.email.toLowerCase()) || (localPart && localPart.length >= 4 && lower.includes(localPart))) {
      throw Errors.validation([{ path: "newPassword", message: "The password must not contain your email address" }]);
    }
    if (new Set(lower).size < 4) {
      throw Errors.validation([{ path: "newPassword", message: "Choose a less predictable password" }]);
    }
  }

  private async withUserContext<T>(tx: Transaction, userId: string, fn: () => Promise<T>): Promise<T> {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return fn();
  }

  private async auditUser(user: UserRow, tenantId: string | null, action: string, after: Record<string, unknown>) {
    await this.db.global((tx) =>
      this.audit.record(tx, { tenantId, action, entityType: "user", entityId: user.id, after, actor: { type: "user", id: user.id, name: user.name } }),
    );
  }

  private async auditAnonymous(action: string, after: Record<string, unknown>) {
    await this.db.global((tx) =>
      this.audit.record(tx, { tenantId: null, action, entityType: "auth", after, actor: { type: "anonymous", id: null, name: null } }),
    );
  }
}
