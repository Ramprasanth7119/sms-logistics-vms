import { type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { Errors } from "./errors";

/** ILIKE pattern for user search input, with LIKE wildcards escaped. */
export function likeTerm(search: string): string {
  return `%${search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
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

/** `version = version + 1` for UPDATE statements. */
export const bumpVersion = (column: AnyPgColumn): SQL => sql`${column} + 1`;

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

/**
 * Await queries one after another. Drop-in for Promise.all inside a transaction: a transaction
 * has one connection, and node-postgres no longer allows overlapping queries on it. Drizzle
 * queries start when awaited, so they run in order here.
 */
export async function inOrder<T extends readonly unknown[]>(items: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const results: unknown[] = [];
  for (const item of items) results.push(await item);
  return results as { -readonly [K in keyof T]: Awaited<T[K]> };
}
