import "server-only";
import { z } from "zod";

// Port of apps/api/src/config/env.ts for the standalone (Next.js + MongoDB) backend.
// Postgres/Redis/S3 settings are replaced by MongoDB; everything else keeps the same names.

const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");
const base64Pem = z
  .string()
  .min(40, "Run `npm run keys:generate` to create development keys")
  .transform((v) => Buffer.from(v, "base64").toString("utf8"));

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

    /** Public URL of this app (used in e-mailed links). */
    WEB_APP_URL: z.url().default("http://localhost:3000"),
    /** Browser origins allowed to call the API with the refresh cookie (CSRF origin check). */
    WEB_ORIGINS: z
      .string()
      .default("http://localhost:3000")
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),

    MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017/?replicaSet=rs0"),
    /** Live business data. */
    MONGODB_DB: z.string().min(1).default("vms"),
    /** Demo Data mode: a separate database filled from the bundled sample dataset. */

    SMTP_URL: z.string().default("smtp://localhost:1026"),
    MAIL_FROM: z.string().default("VMS <no-reply@vms.local>"),
    /** log: development only (codes go to the server log). none: no SMS; text-message sign-in is off. Default: log in development, none in production. */
    SMS_PROVIDER: z.enum(["log", "none"]).optional(),
    TELEGRAM_API_URL: z.url().default("https://api.telegram.org"),
    WHATSAPP_API_URL: z.url().default("https://graph.facebook.com/v21.0"),
    WHATSAPP_VERIFY_TOKEN: z.string().min(8).optional(),
    WHATSAPP_APP_SECRET: z.string().min(8).optional(),

    JWT_ISSUER: z.string().default("vms-api"),
    JWT_AUDIENCE: z.string().default("vms"),
    JWT_PRIVATE_KEY: base64Pem,
    JWT_PUBLIC_KEY: base64Pem,
    DATA_ENCRYPTION_KEY: z
      .string()
      .transform((v) => Buffer.from(v, "base64"))
      .refine((b) => b.length === 32, "DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded"),

    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).max(100_000).default(600),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(5).max(1000).default(30),
    MFA_ENFORCEMENT: bool.default(true),

    /** Shared secret for /api/v1/internal/cron/* (scheduled jobs on hosts without a long-running process). */
    CRON_SECRET: z.string().min(16).optional(),
    /** Run the background jobs (alert scanner, housekeeping…) inside this server process. */
    RUN_JOBS_IN_PROCESS: bool.default(true),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") return;
    if (!env.MFA_ENFORCEMENT) ctx.addIssue({ code: "custom", path: ["MFA_ENFORCEMENT"], message: "MFA enforcement cannot be disabled in production" });
    if (env.SMS_PROVIDER === "log") ctx.addIssue({ code: "custom", path: ["SMS_PROVIDER"], message: "The log SMS provider is for development only" });
  })
  .transform((env) => ({ ...env, SMS_PROVIDER: env.SMS_PROVIDER ?? (env.NODE_ENV === "production" ? "none" : "log") }));

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

/** Validated environment, loaded once per process. */
export function env(): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  cached = parsed.data;
  return cached;
}
