import "server-only";
import type { ErrorCode } from "@vms/contracts";

// Copied unchanged from apps/api/src/common/errors.ts.

/**
 * Application error with a stable machine-readable code. Rendered as RFC 9457
 * problem+json by ProblemDetailsFilter. Never put secrets or internal details in `detail`.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly title: string,
    readonly detail?: string,
    readonly errors?: { path: string; message: string }[],
    readonly headers?: Record<string, string>,
  ) {
    super(detail ?? title);
  }
}

export const Errors = {
  validation: (errors: { path: string; message: string }[], detail = "The request is invalid.") =>
    new AppError(422, "validation_failed", "Validation failed", detail, errors),
  unauthenticated: (detail = "Sign in to continue.") => new AppError(401, "unauthenticated", "Unauthenticated", detail),
  invalidCredentials: () =>
    new AppError(401, "invalid_credentials", "Invalid credentials", "The email or password is incorrect."),
  accountLocked: (retryAfterSeconds: number) =>
    new AppError(
      423,
      "account_locked",
      "Account temporarily locked",
      "Too many failed sign-in attempts. Try again later or reset your password.",
      undefined,
      { "Retry-After": String(retryAfterSeconds) },
    ),
  accountDisabled: () => new AppError(403, "account_disabled", "Account disabled", "This account has been disabled."),
  mfaRequired: () =>
    new AppError(403, "mfa_required", "MFA required", "Set up two-factor authentication to continue."),
  mfaInvalid: () => new AppError(401, "mfa_invalid", "Invalid code", "The verification code is incorrect or expired."),
  otpInvalid: () => new AppError(401, "otp_invalid", "Invalid code", "The code is incorrect or has expired."),
  tokenInvalid: (detail = "The link or token is invalid or has expired.") =>
    new AppError(401, "token_invalid", "Invalid token", detail),
  sessionRevoked: () => new AppError(401, "session_revoked", "Session ended", "Your session has ended. Sign in again."),
  forbidden: (detail = "You do not have permission to perform this action.") =>
    new AppError(403, "forbidden", "Forbidden", detail),
  notFound: (what = "Resource") => new AppError(404, "not_found", "Not found", `${what} was not found.`),
  conflict: (detail: string) => new AppError(409, "conflict", "Conflict", detail),
  versionConflict: () =>
    new AppError(
      409,
      "version_conflict",
      "Version conflict",
      "This record was changed by someone else. Reload and try again.",
    ),
  idempotencyConflict: (detail: string) => new AppError(409, "idempotency_conflict", "Idempotency conflict", detail),
  rateLimited: (retryAfterSeconds?: number) =>
    new AppError(
      429,
      "rate_limited",
      "Too many requests",
      "Slow down and try again shortly.",
      undefined,
      retryAfterSeconds ? { "Retry-After": String(retryAfterSeconds) } : undefined,
    ),
  unsupportedMediaType: (detail: string) =>
    new AppError(415, "unsupported_media_type", "Unsupported media type", detail),
};
