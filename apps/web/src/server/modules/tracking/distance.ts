import "server-only";
import { type DrivenDistance, extendDrivenDistance } from "@vms/domain";
import type { TrackResponse } from "@vms/contracts";
import { requestContext } from "@/server/core/context";
import { col, currentSession, sys } from "@/server/core/mongo";

/**
 * GPS distance of trip segments, kept as positions arrive so a trip never loads its whole track to
 * close (a multi-day trip is tens of thousands of points). Only "ok" positions count; the telemetry
 * consumer stores those strictly in time order per vehicle, so the running total equals one pass
 * over the stored points (`extendDrivenDistance`).
 */

/** Running distance kept on an open segment. `seenAt`: the latest position already counted. */
export interface SegmentGps {
  km: number;
  points: number;
  lat: number | null;
  lng: number | null;
  ts: Date | null;
  seenAt: Date;
}

type Point = { latitude: number; longitude: number; timestamp: Date; speedKph: number | null };

const toState = (g: SegmentGps): DrivenDistance => ({ km: g.km, last: g.ts && g.lat !== null && g.lng !== null ? { latitude: g.lat, longitude: g.lng, timestamp: g.ts } : null });

type Counted = { state: DrivenDistance; points: number };

/**
 * One streamed pass over the vehicle's stored "ok" positions in [from, to) (or (after, to) when
 * continuing `base`), never the whole track in memory.
 */
async function storedDistance(vehicleId: string, from: Date, to: Date, base?: Counted & { after: Date }): Promise<Counted> {
  // The driven distance of a trip is worked out for whoever closes it, also a Trip Desk (which cannot read GPS itself).
  const auth = requestContext.get()?.auth;
  const cursor = await (auth?.scope === "desk" ? sys("telemetry_points") : col("telemetry_points"))
    .find({ ...(auth?.scope === "desk" ? { tenantId: auth.tenantId } : {}), vehicleId, quality: "ok", ts: { ...(base ? { $gt: base.after } : { $gte: from }), $lt: to } }, { sort: { ts: 1 }, projection: { _id: 0, ts: 1, latitude: 1, longitude: 1, speedKph: 1 } })
    .cursor();
  let state: DrivenDistance = base?.state ?? { km: 0, last: null };
  let points = base?.points ?? 0;
  for await (const r of cursor) {
    state = extendDrivenDistance(state, [{ latitude: r.latitude as number, longitude: r.longitude as number, timestamp: r.ts as Date, speedKph: (r.speedKph as number | null) ?? null }]);
    points++;
  }
  return { state, points };
}

/**
 * Telemetry consumer, inside its transaction after the batch's positions were stored: add the new
 * "ok" positions (time order) to every open segment of the vehicle. A segment seen for the first
 * time counts the positions stored since it started (a start entered after the fact) once.
 */
export async function keepSegmentDistance(tenantId: string, vehicleId: string, points: readonly Point[]): Promise<void> {
  if (!points.length) return;
  // Written past the scoped collection on purpose: the running total is internal and must not add a
  // sync change-log entry (offline devices re-downloading the trip) for every telemetry batch.
  const raw = await sys("trip_segments").raw();
  const session = currentSession();
  const open = await raw.find({ tenantId, vehicleId, endsAt: null }, { projection: { startsAt: 1, gps: 1 }, ...(session ? { session } : {}) }).toArray();
  for (const s of open) {
    const gps = (s.gps as SegmentGps | undefined) ?? null;
    const fresh = points.filter((p) => p.timestamp >= (s.startsAt as Date) && (!gps || p.timestamp > gps.seenAt));
    if (!fresh.length) continue;
    const base = gps ? { state: toState(gps), points: gps.points } : await storedDistance(vehicleId, s.startsAt as Date, fresh[0]!.timestamp);
    const next = extendDrivenDistance(base.state, fresh);
    const value: SegmentGps = {
      km: next.km,
      points: base.points + fresh.length,
      lat: next.last?.latitude ?? null,
      lng: next.last?.longitude ?? null,
      ts: next.last?.timestamp ?? null,
      seenAt: fresh[fresh.length - 1]!.timestamp,
    };
    await raw.updateOne({ _id: s._id, endsAt: null }, { $set: { gps: value } }, session ? { session } : {});
  }
}

/**
 * Distance of a segment closing at `at`, as stored on segments ("12.3", null without two positions).
 * Continues the running total with the few positions stored since it was last kept (the batch being
 * processed when the trip closes itself); recounts everything only for a segment without a total
 * (opened before it was kept) or one closed at a time before positions it already counted.
 */
export async function segmentDistanceKm(segment: { vehicleId: string; startsAt: Date; gps?: SegmentGps | null }, at: Date): Promise<string | null> {
  const gps = segment.gps ?? null;
  const to = new Date(at.getTime() + 1);
  const base = gps && gps.seenAt.getTime() <= at.getTime() ? { state: toState(gps), points: gps.points, after: gps.seenAt } : undefined;
  const { state, points } = await storedDistance(segment.vehicleId, segment.startsAt, to, base);
  return points < 2 ? null : (Math.round(state.km * 10) / 10).toFixed(1);
}

/**
 * The positions of one or more time windows, thinned by time (the first position of each equal time
 * bucket, plus the very last) to at most about `maxPoints`, with the driven distance over all of them.
 * Streamed, so a long window never sits in memory whole.
 */
export async function sampledTrack(windows: { vehicleId: string; from: Date; to: Date }[], maxPoints: number): Promise<TrackResponse> {
  const span = windows.reduce((t, w) => t + Math.max(0, w.to.getTime() - w.from.getTime()), 0);
  const bucketMs = Math.max(1, Math.ceil(span / Math.max(1, maxPoints - 1)));
  const out: TrackResponse["points"] = [];
  let km = 0;
  let sampled = false;
  for (const w of windows) {
    // Each window is its own vehicle segment: the hop from one vehicle to the next is not driven.
    let state: DrivenDistance = { km: 0, last: null };
    const cursor = await col("telemetry_points")
      .find({ vehicleId: w.vehicleId, quality: "ok", ts: { $gte: w.from, $lte: w.to } }, { sort: { ts: 1 }, projection: { _id: 0, ts: 1, latitude: 1, longitude: 1, speedKph: 1, ignition: 1 } })
      .cursor();
    let bucket = -1;
    let held: TrackResponse["points"][number] | null = null;
    for await (const r of cursor) {
      const ts = r.ts as Date;
      const p = { ts: ts.toISOString(), latitude: r.latitude as number, longitude: r.longitude as number, speedKph: (r.speedKph as number | null) ?? null, ignition: (r.ignition as boolean | null) ?? null };
      state = extendDrivenDistance(state, [{ latitude: p.latitude, longitude: p.longitude, timestamp: ts, speedKph: p.speedKph }]);
      const b = Math.floor((ts.getTime() - w.from.getTime()) / bucketMs);
      if (b !== bucket) {
        bucket = b;
        out.push(p);
        held = null;
      } else {
        held = p;
        sampled = true;
      }
    }
    if (held) out.push(held); // the window's last position, so the line ends where the vehicle is
    km += state.km;
  }
  return { points: out, distanceKm: Math.round(km * 10) / 10, sampled };
}
