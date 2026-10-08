import "server-only";
import type { Document } from "mongodb";
import { col, type Doc } from "@/server/core/mongo";

// Helpers for the MongoDB translation of the report SQL (joins and time-zone day bounds in code).

/** (day::date)::timestamp AT TIME ZONE tz → the UTC instant of local midnight. */
export function zonedMidnight(day: string, timeZone: string): Date {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const offset = (t: number) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
    const get = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
    return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - t;
  };
  let at = guess - offset(guess);
  at = guess - offset(at); // second pass for a DST change between the guess and the result
  return new Date(at);
}

/** Distinct non-null string values of a field. */
export function idsOf(rows: Document[], field: string): string[] {
  return [...new Set(rows.map((r) => r[field]).filter((v) => v !== null && v !== undefined).map(String))];
}

/** Rows of a (scoped) collection by id: the SQL join. Rows outside the caller's scope are absent, as under RLS. */
export async function lookup(name: string, ids: string[], projection?: Document): Promise<Map<string, Doc>> {
  if (!ids.length) return new Map();
  const rows = await col(name).find({ _id: { $in: ids } }, projection ? { projection } : undefined).toArray();
  return new Map(rows.map((r) => [String(r._id), r]));
}

/** First and last stop names per trip (order by seq / order by seq desc, limit 1). */
export async function routeEnds(tripIds: string[]): Promise<Map<string, { origin: string | null; destination: string | null }>> {
  if (!tripIds.length) return new Map();
  const rows = await col("trip_stops").aggregate<{ _id: string; origin: string | null; destination: string | null }>([
    { $match: { tripId: { $in: tripIds } } },
    { $sort: { tripId: 1, seq: 1 } },
    { $group: { _id: "$tripId", origin: { $first: "$name" }, destination: { $last: "$name" } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), { origin: r.origin ?? null, destination: r.destination ?? null }]));
}

/** numeric / Decimal128 / null → number (null → 0), like Number(row.x) on a pg result. */
export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(String(v)));

/** `x is not null` inside an aggregation expression (a missing field counts as null). */
export const notNull = (field: string) => ({ $ne: [{ $ifNull: [`$${field}`, null] }, null] });

/** Sort key that puts nulls first (PostgreSQL DESC) or last (ASC) with $sort: 1 / -1 on the flag. */
export const isNullFlag = (field: string) => ({ $cond: [notNull(field), 0, 1] });
