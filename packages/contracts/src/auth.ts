import { z } from "zod";
import { SCOPE_TYPES } from "@vms/permissions";
import { email, isoDateTime, mfaCode, otpCode, password, phoneE164, uuid } from "./common";

export const loginRequest = z.object({
  email,
  password: z.string().min(1, "Enter your password").max(128),
});
export type LoginRequest = z.infer<typeof loginRequest>;

export const otpRequest = z.object({ phone: phoneE164 });
export type OtpRequest = z.infer<typeof otpRequest>;

export const otpVerifyRequest = z.object({ phone: phoneE164, code: otpCode });
export type OtpVerifyRequest = z.infer<typeof otpVerifyRequest>;

export const mfaVerifyRequest = z.object({
  mfaToken: z.string().min(20).max(500),
  code: mfaCode,
});
export type MfaVerifyRequest = z.infer<typeof mfaVerifyRequest>;

/** Web clients send the refresh token as an httpOnly cookie; mobile clients send it in the body. */
export const refreshRequest = z.object({ refreshToken: z.string().min(20).max(200).optional() });
export type RefreshRequest = z.infer<typeof refreshRequest>;

export const switchTenantRequest = z.object({ tenantId: uuid });
export type SwitchTenantRequest = z.infer<typeof switchTenantRequest>;

export const forgotPasswordRequest = z.object({ email });
export type ForgotPasswordRequest = z.infer<typeof forgotPasswordRequest>;

export const resetPasswordRequest = z.object({
  token: z.string().min(20).max(200),
  newPassword: password,
});
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequest>;

export const changePasswordRequest = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: password,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequest>;

export const totpSetupResponse = z.object({ secret: z.string(), otpauthUrl: z.string() });
export type TotpSetupResponse = z.infer<typeof totpSetupResponse>;

export const totpConfirmRequest = z.object({ code: otpCode });
export type TotpConfirmRequest = z.infer<typeof totpConfirmRequest>;

export const totpConfirmResponse = z.object({ recoveryCodes: z.array(z.string()) });
export type TotpConfirmResponse = z.infer<typeof totpConfirmResponse>;

/** Turning two-factor off needs the password and a current code (or a recovery code). */
export const totpDisableRequest = z.object({ password: z.string().min(1).max(128), code: z.string().trim().min(6).max(20) });
export type TotpDisableRequest = z.infer<typeof totpDisableRequest>;

export const meResponse = z.object({
  user: z.object({
    id: uuid,
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    mfaEnabled: z.boolean(),
    isPlatformAdmin: z.boolean(),
  }),
  tenant: z
    .object({
      id: uuid,
      name: z.string(),
      slug: z.string(),
      countryCode: z.string(),
      currency: z.string(),
      timezone: z.string(),
    })
    .nullable(),
  membership: z
    .object({
      id: uuid,
      roleKey: z.string(),
      roleName: z.string(),
      scopeType: z.enum(SCOPE_TYPES),
      vendorIds: z.array(uuid),
      /** Trip Desk logins: the clients it works for (empty for every other login). */
      customers: z.array(z.object({ id: uuid, name: z.string() })).default([]),
    })
    .nullable(),
  permissions: z.array(z.string()),
  /** True when the role requires MFA and the user has not enrolled yet: only MFA setup is allowed. */
  mfaSetupRequired: z.boolean(),
  tenants: z.array(z.object({ id: uuid, name: z.string(), slug: z.string(), roleName: z.string() })),
});
export type MeResponse = z.infer<typeof meResponse>;

export const authTokensResponse = z.object({
  status: z.literal("ok"),
  accessToken: z.string(),
  accessTokenExpiresAt: isoDateTime,
  /** Only returned to mobile clients (X-Client-Type: mobile). Web clients receive a cookie. */
  refreshToken: z.string().optional(),
  me: meResponse,
});
export type AuthTokensResponse = z.infer<typeof authTokensResponse>;

export const mfaRequiredResponse = z.object({
  status: z.literal("mfa_required"),
  mfaToken: z.string(),
});
export type MfaRequiredResponse = z.infer<typeof mfaRequiredResponse>;

export const loginResponse = z.discriminatedUnion("status", [authTokensResponse, mfaRequiredResponse]);
export type LoginResponse = z.infer<typeof loginResponse>;

export const sessionItem = z.object({
  id: uuid,
  current: z.boolean(),
  deviceLabel: z.string().nullable(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: isoDateTime,
  lastSeenAt: isoDateTime,
  expiresAt: isoDateTime,
});
export type SessionItem = z.infer<typeof sessionItem>;

export const CLIENT_TYPE_HEADER = "x-client-type";
export const REFRESH_COOKIE = "vms_rt";
/** Custom header required on cookie-authenticated endpoints (CSRF defence: forces a CORS preflight). */
export const CSRF_HEADER = "x-requested-with";
export const CSRF_HEADER_VALUE = "vms";
