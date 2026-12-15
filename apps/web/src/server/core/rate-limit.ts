import "server-only";
import { createHash } from "node:crypto";
import { Errors } from "./errors";
import { isUniqueViolation, sys } from "./mongo";

/**
 * Request limits shared by every server instance: a fixed-window counter per bucket and key in
 * `rate_limits` (one document per window, removed by a TTL index). Keys are stored hashed, so the
 * collection holds no emails, phone numbers or addresses.
 */
export interface Limit {
  bucket: string;
  key: string;
  limit: number;
  windowMs: number;
}

/** Heavy work (exports, imports, PDFs): per signed-in user. */
export const HEAVY_THROTTLE = { limit: 10, ttlMs: 60_000, by: "user" } as const;

let failClosedErrors = 0;

/**
 * Counts one request against `limit`. Returns the seconds until its window ends when the limit is
 * exceeded, otherwise null. A database failure lets the request through (logged), except with
 * `failClosed`, which refuses after three failures in a row (sign-in must not become unlimited).
 */
export async function consume(l: Limit, opts: { failClosed?: boolean } = {}): Promise<number | null> {
  const now = Date.now();
  const window = Math.floor(now / l.windowMs);
  const endsAt = (window + 1) * l.windowMs;
  const _id = `${l.bucket}:${createHash("sha256").update(l.key).digest("base64url").slice(0, 22)}:${window}`;
  const bump = () =>
    sys("rate_limits").findOneAndUpdate({ _id }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(endsAt) } }, { upsert: true, returnDocument: "after" });
  try {
    let doc;
    try {
      doc = await bump();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      doc = await bump(); // a concurrent first hit created the window
    }
    if (opts.failClosed) failClosedErrors = 0;
    return ((doc?.count as number | undefined) ?? 1) > l.limit ? Math.max(1, Math.ceil((endsAt - now) / 1000)) : null;
  } catch (err) {
    console.error(`Rate limit check failed (${l.bucket})`, err instanceof Error ? err.message : err);
    if (opts.failClosed && ++failClosedErrors >= 3) return 60;
    return null;
  }
}

/** Counts the request against every limit and refuses with 429 when any is exceeded. */
export async function enforce(limits: Limit[], opts: { failClosed?: boolean } = {}): Promise<void> {
  const retries = await Promise.all(limits.map((l) => consume(l, opts)));
  const retry = Math.max(...retries.map((r) => r ?? 0));
  if (retry > 0) throw Errors.rateLimited(retry);
}
