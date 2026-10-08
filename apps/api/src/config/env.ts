import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const base64Pem = z
  .string()
  .min(40, "Run `npm run keys:generate` to create development keys")
  .transform((v) => Buffer.from(v, "base64").toString("utf8"));

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

    API_PORT: z.coerce.number().int().default(4000),
    API_PUBLIC_URL: z.url().default("http://localhost:4000"),
    WEB_ORIGINS: z
      .string()
      .default("http://localhost:3000")
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
    WEB_APP_URL: z.url().default("http://localhost:3000"),
    TRUST_PROXY: bool.default(false),
    ENABLE_API_DOCS: bool.optional(),

    DATABASE_URL: z.string().min(1),
    DATABASE_WORKER_URL: z.string().min(1).optional(),
    /** Connections per API instance; each request holds one for its transaction. */
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),

    REDIS_URL: z.string().min(1),

    S3_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().default("ap-south-1"),
    S3_BUCKET: z.string().min(3),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: bool.default(false),

    SMTP_URL: z.string().default("smtp://localhost:1026"),
    MAIL_FROM: z.string().default("VMS <no-reply@vms.local>"),
    SMS_PROVIDER: z.enum(["log"]).default("log"),
    /** Alert notifications: provider API base URLs (overridable for tests and proxies). */
    TELEGRAM_API_URL: z.url().default("https://api.telegram.org"),
    WHATSAPP_API_URL: z.url().default("https://graph.facebook.com/v21.0"),
    /** WhatsApp Cloud API webhook: verify token for the subscription and app secret for signatures. */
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

    /** Requests per minute per signed-in user (per IP for anonymous requests) across the API. */
    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).max(100_000).default(600),
    /** Per-IP limit for sign-in endpoints (password reset and OTP requests get a third of it). */
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(5).max(1000).default(30),
    /** Require MFA for privileged roles (tenant admin, finance manager, platform admin). */
    MFA_ENFORCEMENT: bool.default(true),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") return;
    if (!env.MFA_ENFORCEMENT) {
      ctx.addIssue({ code: "custom", path: ["MFA_ENFORCEMENT"], message: "MFA enforcement cannot be disabled in production" });
    }
    if (env.SMS_PROVIDER === "log") {
      ctx.addIssue({ code: "custom", path: ["SMS_PROVIDER"], message: "The log SMS provider is for development only" });
    }
    if (env.WEB_ORIGINS.some((o) => !o.startsWith("https://"))) {
      ctx.addIssue({ code: "custom", path: ["WEB_ORIGINS"], message: "Production origins must use https" });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return parsed.data;
}

export const ENV = Symbol("ENV");
