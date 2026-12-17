import "server-only";
import {
  type AuthTokensResponse,
  changePasswordRequest,
  CLIENT_TYPE_HEADER,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  forgotPasswordRequest,
  type LoginResponse,
  loginRequest,
  type MeResponse,
  mfaVerifyRequest,
  otpRequest,
  otpVerifyRequest,
  REFRESH_COOKIE,
  refreshRequest,
  resetPasswordRequest,
  type SessionItem,
  switchTenantRequest,
  totpConfirmRequest,
  type TotpConfirmResponse,
  totpDisableRequest,
  type TotpSetupResponse,
} from "@vms/contracts";
import { env } from "@/server/core/env";
import { Errors } from "@/server/core/errors";
import { type CookieOptions, route, type RouteRequest } from "@/server/core/router";
import { authService, type ClientInfo, type IssuedTokens, type LoginOutcome } from "./auth.service";
import { REFRESH_TOKEN_TTL_SECONDS, sessionService } from "./session.service";

// Port of apps/api/src/modules/auth/auth.controller.ts.

/**
 * Per-IP limits for unauthenticated auth endpoints. Kept moderate because many users can share
 * one IP (office NAT, mobile carriers); per-account lockout and per-phone OTP limits stop guessing.
 */
const AUTH_LIMIT = Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE ?? 30);
const STRICT = { limit: AUTH_LIMIT, ttlMs: 60_000 };
const VERY_STRICT = { limit: Math.max(5, Math.floor(AUTH_LIMIT / 3)), ttlMs: 60_000 };

// ── helpers ──

function client(req: RouteRequest<unknown, unknown>): ClientInfo {
  return {
    clientType: req.header(CLIENT_TYPE_HEADER) === "mobile" ? "mobile" : "web",
    ip: req.ip,
    userAgent: req.header("user-agent")?.slice(0, 400) ?? null,
  };
}

function cookieOptions(): CookieOptions {
  const e = env();
  return {
    httpOnly: true,
    secure: e.NODE_ENV === "production" || e.WEB_APP_URL.startsWith("https://"),
    sameSite: "strict",
    path: "/api/v1/auth",
    maxAge: REFRESH_TOKEN_TTL_SECONDS,
  };
}

function clearCookie(req: RouteRequest<unknown, unknown>): void {
  const { maxAge: _maxAge, ...options } = cookieOptions();
  req.clearCookie(REFRESH_COOKIE, options);
}

function respond(outcome: LoginOutcome, req: RouteRequest<unknown, unknown>): LoginResponse {
  if (outcome.kind === "mfa") return { status: "mfa_required", mfaToken: outcome.mfaToken };
  const t: IssuedTokens = outcome.tokens;
  const mobile = req.header(CLIENT_TYPE_HEADER) === "mobile";
  if (!mobile && t.refreshToken) req.setCookie(REFRESH_COOKIE, t.refreshToken, cookieOptions());
  return {
    status: "ok",
    accessToken: t.accessToken,
    accessTokenExpiresAt: t.accessTokenExpiresAt,
    ...(mobile && t.refreshToken ? { refreshToken: t.refreshToken } : {}),
    me: t.me,
  };
}

/** Reads the refresh cookie, enforcing the CSRF header and an allowed Origin. */
function cookieToken(req: RouteRequest<unknown, unknown>): string | undefined {
  const token = req.cookies[REFRESH_COOKIE];
  if (!token) return undefined;
  if (req.header(CSRF_HEADER) !== CSRF_HEADER_VALUE) throw Errors.forbidden("Missing CSRF header.");
  const origin = req.header("origin");
  // The API is now served by the web app itself: its own origin is always allowed (a same-origin
  // request cannot be a cross-site forgery), plus the configured WEB_ORIGINS as before.
  if (origin && !env().WEB_ORIGINS.includes(origin) && origin !== ownOrigin(req)) throw Errors.forbidden("Origin not allowed.");
  return token;
}

function ownOrigin(req: RouteRequest<unknown, unknown>): string | null {
  try {
    return new URL(req.request.url).origin;
  } catch {
    return null;
  }
}

// ── routes ──

route({
  method: "POST",
  path: "/auth/login",
  access: "public",
  throttle: STRICT,
  status: 200,
  body: loginRequest,
  handler: async (req): Promise<LoginResponse> => respond(await authService.loginWithPassword(req.body, client(req)), req),
});

route({
  method: "POST",
  path: "/auth/mfa/verify",
  access: "public",
  throttle: STRICT,
  status: 200,
  body: mfaVerifyRequest,
  handler: async (req): Promise<LoginResponse> => {
    const tokens = await authService.verifyMfa(req.body.mfaToken, req.body.code, client(req));
    return respond({ kind: "tokens", tokens }, req);
  },
});

route({
  method: "POST",
  path: "/auth/otp/request",
  access: "public",
  throttle: VERY_STRICT,
  status: 202,
  body: otpRequest,
  handler: async (req): Promise<{ status: "sent" }> => {
    await authService.requestOtp(req.body.phone, req.ip);
    return { status: "sent" };
  },
});

route({
  method: "POST",
  path: "/auth/otp/verify",
  access: "public",
  throttle: STRICT,
  status: 200,
  body: otpVerifyRequest,
  handler: async (req): Promise<LoginResponse> => respond(await authService.verifyOtp(req.body, client(req)), req),
});

/** Web: refresh token in the httpOnly cookie (CSRF-checked). Mobile: refresh token in the body. */
// Called on every page load; only a valid high-entropy refresh token succeeds, so a generous per-IP limit is safe.
route({
  method: "POST",
  path: "/auth/refresh",
  access: "public",
  throttle: { limit: AUTH_LIMIT * 10, ttlMs: 60_000 },
  status: 200,
  body: refreshRequest,
  handler: async (req): Promise<AuthTokensResponse> => {
    const token = req.body.refreshToken ?? cookieToken(req);
    if (!token) throw Errors.tokenInvalid("No session to refresh. Sign in again.");
    try {
      const tokens = await authService.refresh(token);
      return respond({ kind: "tokens", tokens }, req) as AuthTokensResponse;
    } catch (err) {
      if (!req.body.refreshToken) clearCookie(req);
      throw err;
    }
  },
});

route({
  method: "POST",
  path: "/auth/logout",
  access: "authenticated",
  allowWithoutMfa: true,
  allowWithoutTenant: true,
  status: 204,
  handler: async (req): Promise<void> => {
    await authService.logout(req.auth!.sessionId);
    clearCookie(req);
  },
});

route({
  method: "POST",
  path: "/auth/switch-tenant",
  access: "authenticated",
  allowWithoutTenant: true,
  status: 200,
  body: switchTenantRequest,
  handler: async (req): Promise<AuthTokensResponse> => {
    const tokens = await authService.switchTenant(req.auth!, req.body.tenantId, null);
    return respond({ kind: "tokens", tokens }, req) as AuthTokensResponse;
  },
});

route({
  method: "GET",
  path: "/auth/me",
  access: "authenticated",
  allowWithoutMfa: true,
  allowWithoutTenant: true,
  handler: ({ auth }): Promise<MeResponse> => authService.me(auth!.userId, { membershipId: auth!.membershipId, mfaVerified: auth!.mfaVerified }),
});

route({
  method: "POST",
  path: "/auth/password/forgot",
  access: "public",
  throttle: VERY_STRICT,
  status: 202,
  body: forgotPasswordRequest,
  handler: async ({ body, ip }): Promise<{ status: "sent" }> => {
    await authService.forgotPassword(body.email, ip);
    return { status: "sent" };
  },
});

route({
  method: "POST",
  path: "/auth/password/reset",
  access: "public",
  throttle: STRICT,
  status: 204,
  body: resetPasswordRequest,
  handler: async ({ body }): Promise<void> => {
    await authService.resetPassword(body.token, body.newPassword);
  },
});

route({
  method: "POST",
  path: "/auth/password/change",
  access: "authenticated",
  allowWithoutMfa: true,
  allowWithoutTenant: true,
  throttle: STRICT,
  status: 204,
  body: changePasswordRequest,
  handler: async ({ auth, body }): Promise<void> => {
    await authService.changePassword(auth!, body.currentPassword, body.newPassword);
  },
});

route({
  method: "POST",
  path: "/auth/mfa/totp/setup",
  access: "authenticated",
  allowWithoutMfa: true,
  allowWithoutTenant: true,
  status: 200,
  handler: ({ auth }): Promise<TotpSetupResponse> => authService.startTotpSetup(auth!),
});

route({
  method: "POST",
  path: "/auth/mfa/totp/confirm",
  access: "authenticated",
  allowWithoutMfa: true,
  allowWithoutTenant: true,
  throttle: STRICT,
  status: 200,
  body: totpConfirmRequest,
  handler: async ({ auth, body }): Promise<TotpConfirmResponse> => ({ recoveryCodes: await authService.confirmTotpSetup(auth!, body.code) }),
});

route({
  method: "POST",
  path: "/auth/mfa/totp/disable",
  access: "authenticated",
  allowWithoutTenant: true,
  throttle: STRICT,
  status: 204,
  body: totpDisableRequest,
  handler: async ({ auth, body }): Promise<void> => {
    await authService.disableTotp(auth!, body.password, body.code);
  },
});

route({
  method: "GET",
  path: "/auth/sessions",
  access: "authenticated",
  allowWithoutMfa: true,
  allowWithoutTenant: true,
  handler: ({ auth }): Promise<SessionItem[]> => sessionService.listActive(auth!.userId, auth!.sessionId),
});

route({
  method: "DELETE",
  path: "/auth/sessions/:id",
  access: "authenticated",
  allowWithoutMfa: true,
  allowWithoutTenant: true,
  uuidParams: ["id"],
  status: 204,
  handler: async ({ auth, params }): Promise<void> => {
    const id = params.id!;
    const owned = await sessionService.findOwned(auth!.userId, id);
    if (!owned) throw Errors.notFound("Session");
    await sessionService.revoke(id, auth!.sessionId === id ? "logout" : "revoked_by_user");
  },
});
