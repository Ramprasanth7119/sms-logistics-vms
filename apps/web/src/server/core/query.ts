import "server-only";
import { Errors } from "./errors";

// Port of apps/api/src/common/query.ts (Drizzle helpers → MongoDB equivalents).

/** Case-insensitive "contains" regex for user search input (the old ILIKE %term%), special characters escaped. */
export function likeRegex(search: string): RegExp {
  return new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

/** Throw a 404 when a lookup returned nothing. */
export function found<T>(row: T | undefined | null, what: string): T {
  if (!row) throw Errors.notFound(what);
  return row;
}

/** Optimistic concurrency: the caller must send the version it last read. */
export function assertVersion(current: { version: number }, expected: number): void {
  if (current.version !== expected) throw Errors.versionConflict();
}

/** `version = version + 1` → use in an update: { $inc: bumpVersion } */
export const bumpVersion = { version: 1 } as const;

/** Drop keys whose value is undefined, so PATCH only touches provided fields. */
export function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Shallow diff for audit snapshots: only fields that changed. */
export function changes(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      b[key] = before[key] ?? null;
      a[key] = after[key] ?? null;
    }
  }
  return { before: b, after: a };
}

/** Kept for parity with the old code (sequential awaits inside a transaction). */
export async function inOrder<T extends readonly unknown[]>(items: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const results: unknown[] = [];
  for (const item of items) results.push(await item);
  return results as { -readonly [K in keyof T]: Awaited<T[K]> };
}

/** Document → id string (documents carry _id === id). */
export const idOf = (doc: { _id?: unknown; id?: unknown }) => String(doc.id ?? doc._id);

/** Sum decimal strings exactly (money/quantities are stored as decimal strings). Use in place of SQL sum(). */
export { Money } from "@vms/domain";
