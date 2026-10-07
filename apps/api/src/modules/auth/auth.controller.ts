import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import {
  type AuthTokensResponse,
  CLIENT_TYPE_HEADER,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type LoginResponse,
  type MeResponse,
  REFRESH_COOKIE,
  type SessionItem,
  type TotpConfirmResponse,
  type TotpSetupResponse,
} from "@vms/contracts";
import type { CookieOptions, Request, Response } from "express";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { ENV, type Env } from "../../config/env";
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  LoginDto,
  MfaVerifyDto,
  OtpRequestDto,
  OtpVerifyDto,
  RefreshDto,
  ResetPasswordDto,
  SwitchTenantDto,
  TotpConfirmDto,
  TotpDisableDto,
} from "./auth.dto";
import { AuthService, type ClientInfo, type IssuedTokens, type LoginOutcome } from "./auth.service";
import { AllowWithoutMfa, AllowWithoutTenant, Authenticated, CurrentAuth, Public } from "./decorators";
import { REFRESH_TOKEN_TTL_SECONDS, SessionService } from "./session.service";

/**
 * Per-IP limits for unauthenticated auth endpoints. Kept moderate because many users can share
 * one IP (office NAT, mobile carriers); per-account lockout and per-phone OTP limits stop guessing.
 */
const AUTH_LIMIT = Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE ?? 30);
const STRICT = { default: { limit: AUTH_LIMIT, ttl: 60_000 } };
const VERY_STRICT = { default: { limit: Math.max(5, Math.floor(AUTH_LIMIT / 3)), ttl: 60_000 } };

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Throttle(STRICT)
  @Post("login")
  @HttpCode(200)
  async login(@Body() body: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<LoginResponse> {
    return this.respond(await this.auth.loginWithPassword(body, this.client(req)), req, res);
  }

  @Public()
  @Throttle(STRICT)
  @Post("mfa/verify")
  @HttpCode(200)
  async verifyMfa(@Body() body: MfaVerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<LoginResponse> {
    const tokens = await this.auth.verifyMfa(body.mfaToken, body.code, this.client(req));
    return this.respond({ kind: "tokens", tokens }, req, res);
  }

  @Public()
  @Throttle(VERY_STRICT)
  @Post("otp/request")
  @HttpCode(202)
  async requestOtp(@Body() body: OtpRequestDto, @Req() req: Request): Promise<{ status: "sent" }> {
    await this.auth.requestOtp(body.phone, req.ip ?? null);
    return { status: "sent" };
  }

  @Public()
  @Throttle(STRICT)
  @Post("otp/verify")
  @HttpCode(200)
  async verifyOtp(@Body() body: OtpVerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<LoginResponse> {
    return this.respond(await this.auth.verifyOtp(body, this.client(req)), req, res);
  }

  /** Web: refresh token in the httpOnly cookie (CSRF-checked). Mobile: refresh token in the body. */
  // Called on every page load; only a valid high-entropy refresh token succeeds, so a generous per-IP limit is safe.
  @Public()
  @Throttle({ default: { limit: AUTH_LIMIT * 10, ttl: 60_000 } })
  @Post("refresh")
  @HttpCode(200)
  async refresh(@Body() body: RefreshDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<AuthTokensResponse> {
    const token = body.refreshToken ?? this.cookieToken(req);
    if (!token) throw Errors.tokenInvalid("No session to refresh. Sign in again.");
    try {
      const tokens = await this.auth.refresh(token);
      return this.respond({ kind: "tokens", tokens }, req, res) as AuthTokensResponse;
    } catch (err) {
      if (!body.refreshToken) this.clearCookie(res);
      throw err;
    }
  }

  @Authenticated()
  @AllowWithoutMfa()
  @AllowWithoutTenant()
  @Post("logout")
  @HttpCode(204)
  async logout(@CurrentAuth() auth: AuthContext, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(auth.sessionId);
    this.clearCookie(res);
  }

  @Authenticated()
  @AllowWithoutTenant()
  @Post("switch-tenant")
  @HttpCode(200)
  async switchTenant(
    @CurrentAuth() auth: AuthContext,
    @Body() body: SwitchTenantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokensResponse> {
    const tokens = await this.auth.switchTenant(auth, body.tenantId, null);
    return this.respond({ kind: "tokens", tokens }, req, res) as AuthTokensResponse;
  }

  @Authenticated()
  @AllowWithoutMfa()
  @AllowWithoutTenant()
  @Get("me")
  me(@CurrentAuth() auth: AuthContext): Promise<MeResponse> {
    return this.auth.me(auth.userId, { membershipId: auth.membershipId, mfaVerified: auth.mfaVerified });
  }

  @Public()
  @Throttle(VERY_STRICT)
  @Post("password/forgot")
  @HttpCode(202)
  async forgotPassword(@Body() body: ForgotPasswordDto): Promise<{ status: "sent" }> {
    await this.auth.forgotPassword(body.email);
    return { status: "sent" };
  }

  @Public()
  @Throttle(STRICT)
  @Post("password/reset")
  @HttpCode(204)
  async resetPassword(@Body() body: ResetPasswordDto): Promise<void> {
    await this.auth.resetPassword(body.token, body.newPassword);
  }

  @Authenticated()
  @AllowWithoutMfa()
  @AllowWithoutTenant()
  @Throttle(STRICT)
  @Post("password/change")
  @HttpCode(204)
  async changePassword(@CurrentAuth() auth: AuthContext, @Body() body: ChangePasswordDto): Promise<void> {
    await this.auth.changePassword(auth, body.currentPassword, body.newPassword);
  }

  @Authenticated()
  @AllowWithoutMfa()
  @AllowWithoutTenant()
  @Post("mfa/totp/setup")
  @HttpCode(200)
  startTotp(@CurrentAuth() auth: AuthContext): Promise<TotpSetupResponse> {
    return this.auth.startTotpSetup(auth);
  }

  @Authenticated()
  @AllowWithoutMfa()
  @AllowWithoutTenant()
  @Throttle(STRICT)
  @Post("mfa/totp/confirm")
  @HttpCode(200)
  async confirmTotp(@CurrentAuth() auth: AuthContext, @Body() body: TotpConfirmDto): Promise<TotpConfirmResponse> {
    return { recoveryCodes: await this.auth.confirmTotpSetup(auth, body.code) };
  }

  @Authenticated()
  @AllowWithoutTenant()
  @Throttle(STRICT)
  @Post("mfa/totp/disable")
  @HttpCode(204)
  async disableTotp(@CurrentAuth() auth: AuthContext, @Body() body: TotpDisableDto): Promise<void> {
    await this.auth.disableTotp(auth, body.password);
  }

  @Authenticated()
  @AllowWithoutMfa()
  @AllowWithoutTenant()
  @Get("sessions")
  listSessions(@CurrentAuth() auth: AuthContext): Promise<SessionItem[]> {
    return this.sessions.listActive(auth.userId, auth.sessionId);
  }

  @Authenticated()
  @AllowWithoutMfa()
  @AllowWithoutTenant()
  @Delete("sessions/:id")
  @HttpCode(204)
  async revokeSession(@CurrentAuth() auth: AuthContext, @Param("id", new ParseUUIDPipe()) id: string): Promise<void> {
    const owned = await this.sessions.findOwned(auth.userId, id);
    if (!owned) throw Errors.notFound("Session");
    await this.sessions.revoke(id, auth.sessionId === id ? "logout" : "revoked_by_user");
  }

  // ── helpers ──

  private client(req: Request): ClientInfo {
    return {
      clientType: req.header(CLIENT_TYPE_HEADER) === "mobile" ? "mobile" : "web",
      ip: req.ip ?? null,
      userAgent: req.header("user-agent")?.slice(0, 400) ?? null,
    };
  }

  private respond(outcome: LoginOutcome, req: Request, res: Response): LoginResponse {
    if (outcome.kind === "mfa") return { status: "mfa_required", mfaToken: outcome.mfaToken };
    const t: IssuedTokens = outcome.tokens;
    const mobile = req.header(CLIENT_TYPE_HEADER) === "mobile";
    if (!mobile && t.refreshToken) res.cookie(REFRESH_COOKIE, t.refreshToken, this.cookieOptions());
    return {
      status: "ok",
      accessToken: t.accessToken,
      accessTokenExpiresAt: t.accessTokenExpiresAt,
      ...(mobile && t.refreshToken ? { refreshToken: t.refreshToken } : {}),
      me: t.me,
    };
  }

  /** Reads the refresh cookie, enforcing the CSRF header and an allowed Origin. */
  private cookieToken(req: Request): string | undefined {
    const token = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    if (!token) return undefined;
    if (req.header(CSRF_HEADER) !== CSRF_HEADER_VALUE) throw Errors.forbidden("Missing CSRF header.");
    const origin = req.header("origin");
    if (origin && !this.env.WEB_ORIGINS.includes(origin)) throw Errors.forbidden("Origin not allowed.");
    return token;
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.env.NODE_ENV === "production" || this.env.API_PUBLIC_URL.startsWith("https://"),
      sameSite: "strict",
      path: "/api/v1/auth",
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
    };
  }

  private clearCookie(res: Response): void {
    const { maxAge: _maxAge, ...options } = this.cookieOptions();
    res.clearCookie(REFRESH_COOKIE, options);
  }
}
