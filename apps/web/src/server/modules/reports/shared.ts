import "server-only";
import { todayIn } from "@vms/domain";
import type { Document } from "mongodb";
import { col, type Doc } from "@/server/core/mongo";
import { addDays } from "@/server/core/tenant-settings";

export { zonedMidnight } from "@vms/domain";

// Helpers for the MongoDB translation of the report SQL (joins and time-zone day bounds in code).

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

/** When a trip ended: its arrival, else its completion; one still under way counts up to `now`. */
export const tripEnd = (t: Document, now: Date): Date => (t.arrivedAt ?? t.completedAt ?? now) as Date;

/** The lower bound of "trips under way in a period": not ended (see `tripEnd`) before `from`. */
export const notEndedBefore = (from: Date): Document => ({
  $or: [{ arrivedAt: { $gte: from } }, { arrivedAt: null, completedAt: { $gte: from } }, { arrivedAt: null, completedAt: null }],
});

/**
 * Vehicles on a trip per calendar day of [from, to] in `tz`: each trip marks every day from the day
 * it started to the day it ended (the same as "started before the day ends and ended after it began").
 */
export function busyDays(trips: { vehicleId: unknown; start: Date | null; end: Date }[], from: string, to: string, tz: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (let d = from; d <= to; d = addDays(d, 1)) out.set(d, new Set());
  for (const t of trips) {
    if (!t.start) continue;
    const first = todayIn(tz, t.start);
    const last = todayIn(tz, t.end);
    for (let d = first < from ? from : first; d <= last && d <= to; d = addDays(d, 1)) out.get(d)!.add(String(t.vehicleId));
  }
  return out;
}

/** First and last stop names per trip (order by seq / order by seq desc, limit 1). */
type LatLng = { lat: number; lng: number };
const latLng = (lat: unknown, lng: unknown): LatLng | null => (lat == null || lng == null ? null : { lat: Number(lat), lng: Number(lng) });

export async function routeEnds(tripIds: string[]): Promise<Map<string, { origin: string | null; destination: string | null; originAt: LatLng | null; destinationAt: LatLng | null }>> {
  if (!tripIds.length) return new Map();
  const rows = await col("trip_stops").aggregate<Document>([
    { $match: { tripId: { $in: tripIds } } },
    { $sort: { tripId: 1, seq: 1 } },
    { $group: { _id: "$tripId", origin: { $first: "$name" }, destination: { $last: "$name" }, oLat: { $first: "$latitude" }, oLng: { $first: "$longitude" }, dLat: { $last: "$latitude" }, dLng: { $last: "$longitude" } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), { origin: (r.origin as string | null) ?? null, destination: (r.destination as string | null) ?? null, originAt: latLng(r.oLat, r.oLng), destinationAt: latLng(r.dLat, r.dLng) }]));
}

/** numeric / Decimal128 / null → number (null → 0), like Number(row.x) on a pg result. */
export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(String(v)));

/** `x is not null` inside an aggregation expression (a missing field counts as null). */
export const notNull = (field: string) => ({ $ne: [{ $ifNull: [`$${field}`, null] }, null] });

/** Sort key that puts nulls first (PostgreSQL DESC) or last (ASC) with $sort: 1 / -1 on the flag. */
export const isNullFlag = (field: string) => ({ $cond: [notNull(field), 0, 1] });
