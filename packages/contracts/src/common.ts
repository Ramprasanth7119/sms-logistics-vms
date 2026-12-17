import { z } from "zod";

export const uuid = z.uuid();

/** Normalized lowercase email. */
export const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: "Enter a valid email address" }).max(254));

/** Phone number in E.164 format, e.g. +919876543210. */
export const phoneE164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, "Enter the phone number in international format, e.g. +919876543210");

export const PASSWORD_MIN_LENGTH = 10;

export const password = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(128, "Use at most 128 characters");

export const otpCode = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code");

/** TOTP code, or a recovery code in the form xxxxx-xxxxx. */
export const mfaCode = z
  .string()
  .trim()
  .regex(/^(\d{6}|[a-z0-9]{5}-[a-z0-9]{5})$/i, "Enter the 6-digit code or a recovery code");

export const isoDateTime = z.iso.datetime({ offset: true });

/** A real calendar day (2026-02-30 is refused), as YYYY-MM-DD. */
export const calendarDay = z.iso.date({ error: "Use a date like 2026-10-08" });

/** A month as YYYY-MM, 01 to 12. */
export const calendarMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-10");

export const cursorPageQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type CursorPageQuery = z.infer<typeof cursorPageQuery>;

export function pageOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** RFC 9457 problem details, as returned by every API error. */
export const problemDetails = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  code: z.string(),
  correlationId: z.string().optional(),
  errors: z
    .array(z.object({ path: z.string(), message: z.string() }))
    .optional(),
});
export type ProblemDetails = z.infer<typeof problemDetails>;

/** Stable machine-readable error codes. */
export const ERROR_CODES = [
  "validation_failed",
  "unauthenticated",
  "invalid_credentials",
  "account_locked",
  "account_disabled",
  "mfa_required",
  "mfa_invalid",
  "otp_invalid",
  "token_invalid",
  "session_revoked",
  "forbidden",
  "not_found",
  "method_not_allowed",
  "conflict",
  "version_conflict",
  "idempotency_conflict",
  "rate_limited",
  "payload_too_large",
  "unsupported_media_type",
  "internal_error",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
