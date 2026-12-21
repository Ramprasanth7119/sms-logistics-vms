import "server-only";
import { mfaEnforced } from "./mfa-policy";
import type { LoginRequest, MeResponse, OtpVerifyRequest } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import argon2 from "argon2";
import { auditService } from "@/server/core/audit";
import { type AuthContext, requestContext } from "@/server/core/context";
import { randomDigits, randomToken, safeEqual, sha256Hex } from "@/server/core/crypto";
import { env } from "@/server/core/env";
import { Errors } from "@/server/core/errors";
import { isUniqueViolation, sys, tx } from "@/server/core/mongo";
import { enforce } from "@/server/core/rate-limit";
import { afterResponse } from "@/server/core/after-response";
import { actionEmail, mailService } from "@/server/infra/mail";
import { smsService } from "@/server/infra/sms";
import { AccessService, accessService, MFA_REQUIRED_ROLES, type MembershipAccess } from "./access.service";
import { ensureCatalog } from "./catalog";
import { mfaService } from "./mfa.service";
import { type SessionState, sessionService } from "./session.service";
import { tokenService } from "./token.service";
import { type UserRow, userDirectoryService } from "./user-directory.service";

// Port of apps/api/src/modules/auth/auth.service.ts.

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_SECONDS = 15 * 60;
const MINUTE = 60_000;
const OTP_TTL_SECONDS = 5 * 60;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_WINDOW = 3;
const OTP_WINDOW_SECONDS = 10 * 60;
const MFA_MAX_ATTEMPTS = 5;
const MFA_PENDING_SECONDS = 5 * 60;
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

export class AuthService {
  /** Hash verified when the account does not exist, so response time does not reveal it. */
  private dummyHash: Promise<string> | null = null;

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= argon2.hash(randomToken(16), ARGON2_OPTIONS);
    return this.dummyHash;
  }

  hashPassword(password: string): Promise<string> {
    return argon2.hash(password, ARGON2_OPTIONS);
  }

  // ── Email + password ────────────────────────────────────────────────────

  async loginWithPassword(req: LoginRequest, client: ClientInfo): Promise<LoginOutcome> {
    await ensureCatalog();
    // Per email, from any address (the route also limits each address, generously, because one
    // office address is shared by many colleagues).
    await enforce([{ bucket: "login-email", key: req.email.toLowerCase(), limit: 10, windowMs: 15 * MINUTE }], { failClosed: true });
    const user = await userDirectoryService.findByEmail(req.email);
    if (!user || !user.passwordHash) {
      await argon2.verify(await this.getDummyHash(), req.password).catch(() => false);
      await this.recordAuthEvent("auth.login_failed", null, client.ip, { reason: "unknown_account" });
      throw Errors.invalidCredentials();
    }

    // Five failures from one address start a 15-minute cool-down for that email and address only:
    // a stranger cannot lock the owner out. The reply and the work done match a wrong password.
    const coolKey = `login-fail:${user._id}:${client.ip ?? "-"}`;
    const cooling = (await this.peek(coolKey)) >= MAX_FAILED_LOGINS;
    const valid = await argon2.verify(user.passwordHash, req.password).catch(() => false);
    if (!valid || cooling) {
      await this.registerFailedLogin(user, coolKey, client.ip, cooling);
      throw Errors.invalidCredentials();
    }
    if (user.status !== "active") throw Errors.accountDisabled();

    await sys("auth_counters").deleteOne({ _id: coolKey });
    if (user.failedLoginCount || user.lockedUntil) await sys("users").updateOne({ _id: user._id }, { $set: { failedLoginCount: 0, lockedUntil: null } });
    if (argon2.needsRehash(user.passwordHash, ARGON2_OPTIONS)) {
      const rehashed = await this.hashPassword(req.password);
      await sys("users").updateOne({ _id: user._id }, { $set: { passwordHash: rehashed } });
    }

    if (user.mfaEnabled) return { kind: "mfa", mfaToken: await this.openMfaChallenge(user._id, client.clientType) };
    return { kind: "tokens", tokens: await this.startSession(user, client, false, "password") };
  }

  async verifyMfa(mfaToken: string, code: string, client: ClientInfo): Promise<IssuedTokens> {
    await ensureCatalog();
    const claims = await tokenService.verifyMfa(mfaToken);
    // Port of the Redis counter `mfa-pending:<jti>`: created with 1 when the challenge opens; each
    // attempt increments it. A missing (expired/consumed) challenge or too many attempts fails.
    const challenges = sys("auth_challenges");
    const pending = await challenges.findOneAndUpdate(
      { _id: `mfa-pending:${claims.jti}`, expiresAt: { $gt: new Date() } },
      { $inc: { attempts: 1 } },
      { returnDocument: "after" },
    );
    const attempts = (pending?.attempts as number | undefined) ?? 1;
    if (!pending || attempts > MFA_MAX_ATTEMPTS + 1) {
      await challenges.deleteOne({ _id: `mfa-pending:${claims.jti}` });
      throw Errors.mfaInvalid();
    }

    const user = await userDirectoryService.findById(claims.sub);
    if (!user || user.status !== "active") throw Errors.mfaInvalid();

    const ok = await tx(() => mfaService.verifyCode(user._id, code));
    if (!ok) {
      await this.auditUser(user, null, "auth.mfa_failed", {});
      throw Errors.mfaInvalid();
    }
    await challenges.deleteOne({ _id: `mfa-pending:${claims.jti}` });
    return this.startSession(user, { ...client, clientType: claims.clientType }, true, "mfa");
  }

  // ── Phone OTP (drivers) ─────────────────────────────────────────────────

  /** Always succeeds from the caller's point of view, so it cannot be used to discover phone numbers. */
  async requestOtp(phone: string, ip: string | null): Promise<void> {
    if (!smsService.available) throw Errors.forbidden("Sign-in with a text-message code is not set up yet. Sign in with your email and password.");
    await ensureCatalog();
    await enforce([{ bucket: "otp", key: phone, limit: 5, windowMs: 15 * MINUTE }], { failClosed: true });
    const sentInWindow = await this.hit(`otp-window:${phone}`, OTP_WINDOW_SECONDS);
    if (sentInWindow > OTP_MAX_PER_WINDOW) return;

    const user = await userDirectoryService.findByPhone(phone);
    if (!user || user.status !== "active") return;

    const code = randomDigits(6);
    const id = uuidv7();
    await tx(async () => {
      await sys("otp_challenges").updateMany({ phone, consumedAt: null }, { $set: { consumedAt: new Date() } });
      await sys("otp_challenges").insertOne({
        id,
        phone,
        userId: user._id,
        codeHash: sha256Hex(`${id}:${code}`),
        ip,
        expiresAt: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
      });
    });
    await smsService.send({ to: phone, text: `${code} is your VMS sign-in code. It expires in 5 minutes. Do not share it.` });
  }

  async verifyOtp(req: OtpVerifyRequest, client: ClientInfo): Promise<LoginOutcome> {
    await ensureCatalog();
    await enforce([{ bucket: "otp-verify", key: req.phone, limit: 10, windowMs: 15 * MINUTE }], { failClosed: true });
    const challenge = await tx(async () => {
      const row = await sys("otp_challenges").findOne(
        { phone: req.phone, consumedAt: null, expiresAt: { $gt: new Date() } },
        { sort: { createdAt: -1 } },
      );
      if (!row || (row.attempts as number) >= OTP_MAX_ATTEMPTS) return null;
      const matches = safeEqual(row.codeHash as string, sha256Hex(`${row._id}:${req.code}`));
      // Writing the row makes two concurrent attempts conflict, so one is retried (the old FOR UPDATE).
      await sys("otp_challenges").updateOne(
        { _id: row._id },
        matches ? { $set: { consumedAt: new Date() } } : { $set: { attempts: (row.attempts as number) + 1 } },
      );
      return matches ? row : null;
    });
    if (!challenge?.userId) throw Errors.otpInvalid();

    const user = await userDirectoryService.findById(challenge.userId as string);
    if (!user || user.status !== "active") throw Errors.otpInvalid();
    if (user.mfaEnabled) return { kind: "mfa", mfaToken: await this.openMfaChallenge(user._id, client.clientType) };
    return { kind: "tokens", tokens: await this.startSession(user, client, false, "otp") };
  }

  // ── Session lifecycle ───────────────────────────────────────────────────

  async refresh(rawToken: string): Promise<IssuedTokens> {
    await ensureCatalog();
    const result = await sessionService.rotate(rawToken);
    if (result.status === "invalid") throw Errors.tokenInvalid("Your session has expired. Sign in again.");
    if (result.status === "reused") {
      await sessionService.revoke(result.sessionId, "refresh_token_reuse");
      const user = await userDirectoryService.getSummary(result.userId);
      await tx(() =>
        auditService.record({
          tenantId: null,
          action: "auth.refresh_token_reuse",
          entityType: "session",
          entityId: result.sessionId,
          actor: { type: "user", id: result.userId, name: user?.name ?? null },
        }),
      );
      console.warn(`Refresh token reuse detected — session ${result.sessionId} revoked`);
      throw Errors.sessionRevoked();
    }

    const { session } = result;
    const user = await userDirectoryService.getSummary(session.userId);
    if (!user || user.status !== "active") {
      await sessionService.revoke(session.id, "user_disabled");
      throw Errors.sessionRevoked();
    }
    // Membership may have been disabled since the last refresh.
    let membership: MembershipAccess | null = null;
    if (session.membershipId) {
      membership = await accessService.getMembershipAccess(session.membershipId, session.userId);
      if (!membership || membership.status !== "active" || membership.tenantStatus !== "active") {
        const fallback = await this.pickMembership(session.userId, null);
        if (!fallback && !user.isPlatformAdmin) {
          await sessionService.revoke(session.id, "access_removed");
          throw Errors.sessionRevoked();
        }
        membership = fallback;
        await sessionService.switchTenant(session.id, fallback?.tenantId ?? null, fallback?.membershipId ?? null);
      }
    }
    return this.issueAccess({ ...session, tenantId: membership?.tenantId ?? null, membershipId: membership?.membershipId ?? null }, result.refreshToken);
  }

  async logout(sessionId: string): Promise<void> {
    await sessionService.revoke(sessionId, "logout");
    const auth = requestContext.get()?.auth;
    await tx(() => auditService.record({ action: "auth.logout", entityType: "session", entityId: sessionId, tenantId: auth?.tenantId ?? null }));
  }

  async switchTenant(auth: AuthContext, tenantId: string, refreshToken: string | null): Promise<IssuedTokens> {
    const choices = await accessService.listTenantChoices(auth.userId);
    const choice = choices.find((c) => c.tenantId === tenantId);
    if (!choice) throw Errors.notFound("Organization");
    await sessionService.switchTenant(auth.sessionId, choice.tenantId, choice.membershipId);
    const state = await sessionService.getState(auth.sessionId);
    if (!state) throw Errors.sessionRevoked();
    await tx(() => auditService.record({ tenantId, action: "auth.tenant_switched", entityType: "session", entityId: auth.sessionId }));
    return this.issueAccess(state, refreshToken ?? "");
  }

  private async deskCustomers(tenantId: string, ids: string[]): Promise<{ id: string; name: string }[]> {
    if (!ids.length) return [];
    const rows = await sys("customers").find({ tenantId, _id: { $in: ids }, deletedAt: null }, { projection: { name: 1 } }).toArray();
    return rows.map((r) => ({ id: String(r._id), name: String(r.name) }));
  }

  async me(userId: string, session: Pick<SessionState, "membershipId" | "mfaVerified">): Promise<MeResponse> {
    const user = await userDirectoryService.getSummary(userId);
    if (!user) throw Errors.unauthenticated();
    const membership = session.membershipId ? await accessService.getMembershipAccess(session.membershipId, userId) : null;
    const choices = await accessService.listTenantChoices(userId);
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
      tenant: membership ? await this.tenantInfo(membership) : null,
      membership: membership
        ? {
            id: membership.membershipId,
            roleKey: membership.roleKey,
            roleName: membership.roleName,
            scopeType: membership.scope,
            vendorIds: membership.vendorIds,
            // A Trip Desk's clients (its ticks and their children): the client dropdowns list these.
            customers: membership.scope === "desk" ? await this.deskCustomers(membership.tenantId, membership.customerIds) : [],
          }
        : null,
      permissions: [...(membership?.permissions ?? []), ...(user.isPlatformAdmin ? AccessService.platformPermissions() : [])],
      mfaSetupRequired: mfaEnforced() && privileged && !user.mfaEnabled,
      tenants: choices.map((c) => ({ id: c.tenantId, name: c.name, slug: c.slug, roleName: c.roleName })),
    };
  }

  // ── Passwords ───────────────────────────────────────────────────────────

  /** Always succeeds from the caller's point of view (no account enumeration). */
  async forgotPassword(email: string, ip: string | null): Promise<void> {
    await enforce([
      { bucket: "forgot-email", key: email.toLowerCase(), limit: 3, windowMs: 60 * MINUTE },
      ...(ip ? [{ bucket: "forgot-ip", key: ip, limit: 20, windowMs: 60 * MINUTE }] : []),
    ]);
    // The reply goes out before any lookup, so known and unknown emails answer in the same time.
    afterResponse("Password reset email", () => this.sendPasswordReset(email));
  }

  private async sendPasswordReset(email: string): Promise<void> {
    const user = await userDirectoryService.findByEmail(email);
    if (!user || user.status !== "active" || !user.email) return;
    const token = await this.createPasswordToken(user._id, "reset");
    const url = `${env().WEB_APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
    await mailService.send({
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

  /**
   * A new set-password link for an invited user, for an administrator to pass on when email is not
   * set up. One-time, 7 days; it replaces any earlier invitation link of that user.
   */
  async inviteLink(userId: string, membershipId: string): Promise<{ url: string; expiresAt: string }> {
    const token = await this.createPasswordToken(userId, "invite", membershipId);
    return { url: `${env().WEB_APP_URL}/reset-password?invite=1&token=${encodeURIComponent(token)}`, expiresAt: new Date(Date.now() + INVITE_TOKEN_TTL_SECONDS * 1000).toISOString() };
  }

  async sendInvite(userId: string, email: string, name: string, tenantName: string, membershipId: string): Promise<void> {
    const token = await this.createPasswordToken(userId, "invite", membershipId);
    const url = `${env().WEB_APP_URL}/reset-password?invite=1&token=${encodeURIComponent(token)}`;
    await mailService.send({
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
    await ensureCatalog();
    const tokenHash = sha256Hex(rawToken);
    // Hashed before the transaction (argon2 is slow; the callback may be retried).
    const newHash = await this.hashPassword(newPassword);
    const consumed = await tx(async () => {
      const row = await sys("password_tokens").findOneAndUpdate(
        { tokenHash, usedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { usedAt: new Date() } },
        { returnDocument: "after" },
      );
      if (!row) return null;
      const user = await userDirectoryService.findById(row.userId as string);
      if (!user || user.status !== "active") return null;
      this.assertPasswordAllowed(newPassword, user);
      await sys("users").updateOne(
        { _id: user._id },
        { $set: { passwordHash: newHash, passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null }, $inc: { version: 1 } },
      );
      // Invalidate any other outstanding tokens for this user, and end any sign-in cool-down.
      await sys("password_tokens").updateMany({ userId: user._id, usedAt: null }, { $set: { usedAt: new Date() } });
      await sys("auth_counters").deleteMany({ _id: { $regex: `^login-fail:${user._id}:` } });
      if (row.purpose === "invite") await this.acceptInvites(user._id, (row.membershipId as string | undefined) ?? null);
      await auditService.record({
        tenantId: null,
        action: row.purpose === "invite" ? "auth.invite_accepted" : "auth.password_reset",
        entityType: "user",
        entityId: user._id,
        actor: { type: "user", id: user._id, name: user.name },
      });
      return user;
    });
    if (!consumed) throw Errors.tokenInvalid();
    await sessionService.revokeAllForUser(consumed._id, "password_reset");
    await userDirectoryService.invalidate(consumed._id);
  }

  async changePassword(auth: AuthContext, currentPassword: string, newPassword: string): Promise<void> {
    const user = await userDirectoryService.findById(auth.userId);
    if (!user?.passwordHash || !(await argon2.verify(user.passwordHash, currentPassword).catch(() => false))) {
      throw Errors.validation([{ path: "currentPassword", message: "The current password is incorrect" }]);
    }
    this.assertPasswordAllowed(newPassword, user);
    const hash = await this.hashPassword(newPassword);
    await tx(async () => {
      await sys("users").updateOne({ _id: user._id }, { $set: { passwordHash: hash, passwordChangedAt: new Date() }, $inc: { version: 1 } });
      await auditService.record({ action: "auth.password_changed", entityType: "user", entityId: user._id });
    });
    await sessionService.revokeAllForUser(user._id, "password_changed", auth.sessionId);
  }

  // ── MFA enrollment ──────────────────────────────────────────────────────

  async startTotpSetup(auth: AuthContext) {
    const user = await userDirectoryService.getSummary(auth.userId);
    return tx(() => mfaService.startSetup(auth.userId, user?.email ?? user?.phone ?? auth.userName));
  }

  async confirmTotpSetup(auth: AuthContext, code: string): Promise<string[]> {
    const codes = await tx(async () => {
      const recovery = await mfaService.confirmSetup(auth.userId, code);
      await auditService.record({ action: "auth.mfa_enabled", entityType: "user", entityId: auth.userId });
      return recovery;
    });
    await sessionService.markMfaVerified(auth.sessionId);
    // Sessions signed in before two-factor was on never passed it: end them all but this one.
    await sessionService.revokeAllForUser(auth.userId, "mfa_enabled", auth.sessionId);
    await userDirectoryService.invalidate(auth.userId);
    return codes;
  }

  async disableTotp(auth: AuthContext, password: string, code: string): Promise<void> {
    const user = await userDirectoryService.findById(auth.userId);
    if (!user?.passwordHash || !(await argon2.verify(user.passwordHash, password).catch(() => false))) {
      throw Errors.validation([{ path: "password", message: "The password is incorrect" }]);
    }
    // A stolen password alone must not remove the second step.
    if (!(await tx(() => mfaService.verifyCode(auth.userId, code)))) throw Errors.mfaInvalid();
    await tx(async () => {
      await mfaService.disable(auth.userId);
      await auditService.record({ action: "auth.mfa_disabled", entityType: "user", entityId: auth.userId });
    });
    await userDirectoryService.invalidate(auth.userId);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private async openMfaChallenge(userId: string, clientType: "web" | "mobile"): Promise<string> {
    const { token, jti } = await tokenService.signMfa(userId, clientType);
    await sys("auth_challenges").insertOne({ _id: `mfa-pending:${jti}`, attempts: 1, expiresAt: new Date(Date.now() + MFA_PENDING_SECONDS * 1000) });
    return token;
  }

  /** INCR with expiry set when the key is created (the old RedisService.hit). Returns the new count. */
  private async hit(key: string, windowSeconds: number): Promise<number> {
    const counters = sys("auth_counters");
    const now = new Date();
    await counters.deleteOne({ _id: key, expiresAt: { $lte: now } });
    const bump = () =>
      counters.findOneAndUpdate(
        { _id: key },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + windowSeconds * 1000) } },
        { upsert: true, returnDocument: "after" },
      );
    let doc;
    try {
      doc = await bump();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      doc = await bump(); // concurrent first hit created the key
    }
    return (doc?.count as number | undefined) ?? 1;
  }

  /**
   * Activates the one invitation the link was issued for. A link only ever opens the membership it
   * names, so an organization cannot activate someone's invitation to another one. Links issued
   * before tokens named their membership (at most 7 days old) still open all pending invitations.
   */
  private async acceptInvites(userId: string, membershipId: string | null): Promise<number> {
    const filter = membershipId ? { _id: membershipId, userId, status: "invited" } : { userId, status: "invited" };
    const res = await sys("memberships").updateMany(filter, { $set: { status: "active" }, $inc: { version: 1 } });
    return res.modifiedCount;
  }

  private async startSession(user: UserRow, client: ClientInfo, mfaVerified: boolean, method: string): Promise<IssuedTokens> {
    const membership = await this.pickMembership(user._id, null);
    if (!membership && !user.isPlatformAdmin) {
      throw Errors.forbidden("Your account does not have access to any organization. Contact your administrator.");
    }
    const tenantId = membership?.tenantId ?? null;
    const created = await tx(async () => {
      const result = await sessionService.create({
        userId: user._id,
        tenantId,
        membershipId: membership?.membershipId ?? null,
        clientType: client.clientType,
        mfaVerified,
        userAgent: client.userAgent,
        ip: client.ip,
      });
      await sys("users").updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
      await auditService.record({
        tenantId,
        action: "auth.login",
        entityType: "session",
        entityId: result.session.id,
        after: { method, clientType: client.clientType, mfa: mfaVerified },
        actor: { type: "user", id: user._id, name: user.name },
      });
      return result;
    });
    return this.issueAccess(created.session, created.refreshToken);
  }

  /** The membership of the user's most recent session if still valid, otherwise the first available. */
  private async pickMembership(userId: string, preferredTenantId: string | null): Promise<MembershipAccess | null> {
    const choices = await accessService.listTenantChoices(userId);
    if (choices.length === 0) return null;
    let preferred = preferredTenantId;
    if (!preferred) {
      const last = await sys("sessions").findOne({ userId }, { sort: { lastSeenAt: -1 }, projection: { tenantId: 1 } });
      preferred = (last?.tenantId as string | null | undefined) ?? null;
    }
    const choice = choices.find((c) => c.tenantId === preferred) ?? choices[0]!;
    return accessService.getMembershipAccess(choice.membershipId, userId);
  }

  private async issueAccess(
    session: Pick<SessionState, "id" | "userId" | "tenantId" | "membershipId" | "mfaVerified">,
    refreshToken: string,
  ): Promise<IssuedTokens> {
    const access = await tokenService.signAccess({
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
    const t = await sys("tenants").findOne({ _id: m.tenantId }, { projection: { countryCode: 1, currency: 1, timezone: 1 } });
    return {
      id: m.tenantId,
      name: m.tenantName,
      slug: m.tenantSlug,
      countryCode: (t?.countryCode as string | undefined) ?? "IN",
      currency: (t?.currency as string | undefined) ?? "INR",
      timezone: (t?.timezone as string | undefined) ?? "Asia/Kolkata",
    };
  }

  /**
   * Counts a failure atomically (parallel guesses each count) on the account and on its
   * email-and-address cool-down, and records it outside the audit chain.
   */
  private async registerFailedLogin(user: UserRow, coolKey: string, ip: string | null, cooling: boolean): Promise<void> {
    const row = await sys("users").findOneAndUpdate({ _id: user._id }, { $inc: { failedLoginCount: 1 } }, { returnDocument: "after", projection: { failedLoginCount: 1 } });
    const failed = (row?.failedLoginCount as number | undefined) ?? 1;
    const inPair = await this.hit(coolKey, LOCKOUT_SECONDS);
    const startsCoolDown = !cooling && inPair === MAX_FAILED_LOGINS;
    await this.recordAuthEvent(startsCoolDown ? "auth.account_locked" : "auth.login_failed", user._id, ip, { failedAttempts: failed, ...(cooling ? { coolingDown: true } : {}) });
  }

  /** The current value of an auth counter (0 when absent or expired). */
  private async peek(key: string): Promise<number> {
    const doc = await sys("auth_counters").findOne({ _id: key, expiresAt: { $gt: new Date() } }, { projection: { count: 1 } });
    return (doc?.count as number | undefined) ?? 0;
  }

  private async recordAuthEvent(action: string, userId: string | null, ip: string | null, details: Record<string, unknown>): Promise<void> {
    await sys("auth_events").insertOne({ _id: uuidv7(), action, userId, ip, details, at: new Date() });
  }

  private async createPasswordToken(userId: string, purpose: "reset" | "invite", membershipId: string | null = null): Promise<string> {
    const token = randomToken(32);
    const ttl = purpose === "reset" ? RESET_TOKEN_TTL_SECONDS : INVITE_TOKEN_TTL_SECONDS;
    await tx(async () => {
      // A new link replaces the earlier one of the same kind (for an invitation: of the same membership).
      await sys("password_tokens").updateMany({ userId, purpose, usedAt: null, ...(membershipId ? { membershipId } : {}) }, { $set: { usedAt: new Date() } });
      await sys("password_tokens").insertOne({
        id: uuidv7(),
        userId,
        purpose,
        membershipId,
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

  private async auditUser(user: UserRow, tenantId: string | null, action: string, after: Record<string, unknown>) {
    await tx(() =>
      auditService.record({ tenantId, action, entityType: "user", entityId: user._id, after, actor: { type: "user", id: user._id, name: user.name } }),
    );
  }

}

export const authService = new AuthService();
