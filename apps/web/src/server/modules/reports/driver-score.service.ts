import "server-only";
import { MOVING_SPEED_KPH, todayIn } from "@vms/domain";
import { col, type Doc } from "@/server/core/mongo";
import { addDays, tenantSettings } from "@/server/core/tenant-settings";
import { DRIVER_SCORE, type DriverScoreQuery, type DriverScoreRow, type DriverScoreSheet, periodRange, scoreDriver } from "@/lib/driver-score";
import { busyDays, idsOf, lookup, num, tripEnd, zonedMidnight } from "./shared";

/** Trips whose GPS positions are read at the same time. */
const GPS_BATCH = 8;

interface TripGps {
  points: number;
  ignition: number;
  idleMs: number;
}

/** Positions of one trip, summed in the database: how many, and how long it stood with the engine on. */
async function tripGps(t: Doc): Promise<TripGps | null> {
  if (!t.vehicleId || !t.startedAt) return null;
  const [row] = await col("telemetry_points").aggregate([
    { $match: { vehicleId: t.vehicleId, quality: "ok", ts: { $gte: t.startedAt, $lt: tripEnd(t, new Date()) } } },
    { $setWindowFields: { sortBy: { ts: 1 }, output: { nextTs: { $shift: { output: "$ts", by: 1 } } } } },
    {
      $group: {
        _id: null,
        points: { $sum: 1 },
        ignition: { $sum: { $cond: [{ $eq: [{ $type: "$ignition" }, "bool"] }, 1, 0] } },
        idleMs: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ["$ignition", true] }, { $lt: [{ $ifNull: ["$speedKph", 0] }, MOVING_SPEED_KPH] }] },
              // The last position has no next one: it adds nothing.
              { $min: [{ $subtract: [{ $ifNull: ["$nextTs", "$ts"] }, "$ts"] }, DRIVER_SCORE.idleMaxGapMinutes * 60_000] },
              0,
            ],
          },
        },
      },
    },
  ]);
  return row ? { points: row.points as number, ignition: row.ignition as number, idleMs: row.idleMs as number } : null;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Weekly or monthly driver score sheet. Trips, on-time, distance, alerts and idling are those of
 * the trips completed in the period; days worked are the days a trip was under way. No amounts.
 * Every read is scoped by col() to the caller's tenant and vendor.
 */
export class DriverScoreService {
  async sheet(q: DriverScoreQuery): Promise<DriverScoreSheet> {
    const { from, to } = periodRange(q.period, q.date);
    const { timezone: tz } = await tenantSettings();
    const fromTs = zonedMidnight(from, tz);
    const toTs = zonedMidnight(addDays(to, 1), tz);
    const now = new Date();
    const today = todayIn(tz, now);
    const lastDay = today < to ? today : to;
    const elapsedDays = lastDay < from ? 0 : Math.round((Date.parse(lastDay) - Date.parse(from)) / 86_400_000) + 1;

    const tripFields = { driverId: 1, vehicleId: 1, startedAt: 1, arrivedAt: 1, completedAt: 1, expectedArrivalAt: 1, actualDistanceKm: 1 };
    const [done, active, fuel] = await Promise.all([
      col("trips").find({ deletedAt: null, status: "completed", completedAt: { $gte: fromTs, $lt: toTs }, driverId: { $ne: null } }, { projection: tripFields }).toArray(),
      // On the road at some time in the period, finished or not.
      col("trips")
        .find(
          {
            deletedAt: null,
            driverId: { $ne: null },
            status: { $nin: ["cancelled", "aborted"] },
            startedAt: { $lt: toTs },
            $or: [{ arrivedAt: { $gte: fromTs } }, { arrivedAt: null, completedAt: { $gte: fromTs } }, { arrivedAt: null, completedAt: null }],
          },
          { projection: tripFields },
        )
        .toArray(),
      col("fuel_transactions").aggregate([
        { $match: { status: { $ne: "rejected" }, deletedAt: null, filledAt: { $gte: fromTs, $lt: toTs }, driverId: { $ne: null } } },
        { $group: { _id: "$driverId", litres: { $sum: { $toDecimal: "$litres" } } } },
      ]),
    ]);

    const worked = busyDays(
      active.map((t) => ({ vehicleId: t.driverId, start: t.startedAt as Date, end: tripEnd(t, now) })),
      from,
      lastDay < from ? from : lastDay,
      tz,
    );
    const daysWorked = new Map<string, number>();
    if (elapsedDays) for (const ids of worked.values()) for (const id of ids) daysWorked.set(id, (daysWorked.get(id) ?? 0) + 1);

    const activeDrivers = new Set([...idsOf(done, "driverId"), ...daysWorked.keys()]);
    const drivers = await col("drivers")
      .find({ deletedAt: null, $or: [{ status: { $ne: "inactive" } }, { _id: { $in: [...activeDrivers] } }] }, { projection: { name: 1, code: 1, vendorId: 1 } })
      .toArray();
    const driverIds = new Set(drivers.map((d) => String(d._id)));
    const trips = done.filter((t) => driverIds.has(String(t.driverId)));

    const gps = new Map<string, TripGps>();
    for (let i = 0; i < trips.length; i += GPS_BATCH) {
      await Promise.all(
        trips.slice(i, i + GPS_BATCH).map(async (t) => {
          const g = await tripGps(t);
          if (g) gps.set(String(t._id), g);
        }),
      );
    }

    const alerts = trips.length
      ? await col("alerts")
          .find(
            {
              vehicleId: { $in: idsOf(trips, "vehicleId") },
              lastDetectedAt: { $gte: new Date(Math.min(...trips.map((t) => ((t.startedAt ?? t.completedAt) as Date).getTime()))) },
              tripId: { $in: trips.map((t) => String(t._id)) },
              type: { $in: ["overspeed", "driver_event"] },
            },
            { projection: { tripId: 1, type: 1, "data.event": 1, occurrences: 1 } },
          )
          .toArray()
      : [];
    const overspeed = new Map<string, number>();
    const harsh = new Map<string, number>();
    const alerted = new Set<string>();
    for (const a of alerts) {
      const tripId = String(a.tripId);
      alerted.add(tripId);
      const target = a.type === "overspeed" ? overspeed : (a.data as { event?: string } | undefined)?.event === "harsh_braking" ? harsh : null;
      target?.set(tripId, (target.get(tripId) ?? 0) + Number(a.occurrences ?? 1));
    }

    const [vehicles, vendors] = await Promise.all([lookup("vehicles", idsOf(trips, "vehicleId"), { vehicleType: 1 }), lookup("vendors", idsOf(drivers, "vendorId"), { name: 1 })]);
    const litres = new Map(fuel.map((f) => [String(f._id), num(f.litres)]));
    const sum = <T>(rows: T[], f: (row: T) => number) => rows.reduce((s, r) => s + f(r), 0);
    const kmOf = (t: Doc) => num(t.actualDistanceKm);

    const measured = drivers.map((d) => {
      const id = String(d._id);
      const own = trips.filter((t) => String(t.driverId) === id);
      const tracked = own.filter((t) => gps.has(String(t._id)) || alerted.has(String(t._id)));
      const engine = own.filter((t) => (gps.get(String(t._id))?.ignition ?? 0) > 0);
      const timed = own.filter((t) => t.expectedArrivalAt && t.arrivedAt);
      const km = sum(own, kmOf);
      const l = litres.get(id) ?? 0;
      const types = own.map((t) => vehicles.get(String(t.vehicleId))?.vehicleType as string | undefined).filter((x): x is string => !!x);
      // The vehicle type the driver ran most in the period.
      const type = [...types].sort((a, b) => types.filter((x) => x === b).length - types.filter((x) => x === a).length)[0] ?? null;
      return {
        d,
        id,
        type,
        measures: {
          trips: own.length,
          km: Math.round(km),
          timedTrips: timed.length,
          onTimeTrips: timed.filter((t) => (t.arrivedAt as Date).getTime() <= (t.expectedArrivalAt as Date).getTime() + DRIVER_SCORE.onTimeGraceMinutes * 60_000).length,
          trackedTrips: tracked.length,
          trackedKm: sum(tracked, kmOf),
          overspeed: tracked.length ? sum(tracked, (t) => overspeed.get(String(t._id)) ?? 0) : null,
          harshBraking: tracked.length ? sum(tracked, (t) => harsh.get(String(t._id)) ?? 0) : null,
          idleMinutes: engine.length ? Math.round(sum(engine, (t) => gps.get(String(t._id))!.idleMs) / 60_000) : null,
          idleKm: sum(engine, kmOf),
          kmPerLitre: l > 0 && km > 0 ? Math.round((km / l) * 100) / 100 : null,
          daysWorked: daysWorked.get(id) ?? 0,
          elapsedDays,
        },
      };
    });

    // Typical mileage per vehicle type: the middle figure of drivers with enough distance.
    const peers = new Map<string, number[]>();
    for (const r of measured) {
      if (r.type && r.measures.kmPerLitre !== null && r.measures.km >= DRIVER_SCORE.mileageMinKm) peers.set(r.type, [...(peers.get(r.type) ?? []), r.measures.kmPerLitre]);
    }

    const rows: DriverScoreRow[] = measured.map(({ d, id, type, measures }) => {
      const list = type ? peers.get(type) : undefined;
      const typicalKmPerLitre = list && list.length >= DRIVER_SCORE.mileageMinPeers ? Math.round(median(list) * 100) / 100 : null;
      const { idleKm, elapsedDays: elapsed, ...shown } = measures;
      return {
        id,
        name: d.name as string,
        code: d.code as string,
        vendorName: (vendors.get(String(d.vendorId))?.name as string | undefined) ?? null,
        ...shown,
        onTimePct: measures.timedTrips ? Math.round((measures.onTimeTrips / measures.timedTrips) * 1000) / 10 : null,
        ...scoreDriver({ ...shown, idleKm, elapsedDays: elapsed, typicalKmPerLitre }),
      };
    });
    rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.trips - a.trips || a.name.localeCompare(b.name));
    return { period: q.period, from, to, rows };
  }
}

export const driverScoreService = new DriverScoreService();
