import "server-only";
import type { BoardStatus, DashboardOverview, DashboardOverviewLiveTruck, DashboardOverviewQuery } from "@vms/contracts";
import { decOut, zonedMidnight } from "@vms/domain";
import type { Document } from "mongodb";
import type { AuthContext } from "../../core/context";
import { col } from "../../core/mongo";
import { addDays, tenantSettings } from "../../core/tenant-settings";
import { boardService } from "../board/board.service";
import { num } from "../reports/shared";
import { tripProgress } from "../trips/trip-progress";

/**
 * The home dashboard ("Fleet overview"): completed trips per month, this month's busiest lanes, the
 * trucks that need watching on the daily board, the trucks on a trip with their GPS, papers and
 * diesel, and this month's revenue against last month. Everything is read from trips, the board,
 * GPS positions, fuel fills, documents and posted finance entries; a figure without source data
 * is null, never estimated.
 */

const MONTHS = 7;
const LIVE_WITHIN_MS = 10 * 60_000;
/** Gaps between GPS positions longer than this are not counted as driving (the tracker was off). */
const MAX_DRIVE_GAP_MS = 10 * 60_000;
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const money = (n: number) => n.toFixed(2);
const URGENCY: Record<BoardStatus, number> = { waiting_unloading: 0, in_transit: 1, no_driver: 2, waiting_loading: 3, maintenance: 4, available: 5 };
const PAPERS: { key: string; label: string; types: string[] }[] = [
  { key: "insurance", label: "Insurance", types: ["insurance"] },
  { key: "permit", label: "Permit", types: ["permit_national", "permit_state"] },
  { key: "fitness", label: "Fitness", types: ["fitness"] },
  { key: "puc", label: "PUC", types: ["puc"] },
];

const monthOf = (day: string) => day.slice(0, 7);
function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}
const daysIn = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
};
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Recorded km of a trip, else its odometer difference (the dashboard's rule; null when neither). */
const KM_EXPR = {
  $cond: [
    { $ne: [{ $ifNull: ["$actualDistanceKm", null] }, null] },
    { $toDouble: "$actualDistanceKm" },
    {
      $cond: [
        { $and: [{ $ne: [{ $ifNull: ["$endOdometerKm", null] }, null] }, { $ne: [{ $ifNull: ["$startOdometerKm", null] }, null] }] },
        { $max: [0, { $subtract: [{ $toDouble: "$endOdometerKm" }, { $toDouble: "$startOdometerKm" }] }] },
        null,
      ],
    },
  ],
};

export async function dashboardOverview(actor: AuthContext, q: DashboardOverviewQuery): Promise<DashboardOverview> {
  const can = (p: string) => actor.permissions.has(p as never);
  const { timezone: tz, today } = await tenantSettings();
  const base: Document = q.vendorId ? { vendorId: q.vendorId } : {};
  const month = monthOf(today);
  const first = shiftMonth(month, -(MONTHS - 1));

  const [monthRows, laneRows, board, live, finance] = await Promise.all([
    col("trips")
      .aggregate<{ _id: string; trips: number; km: number; kmKnown: number }>([
        { $match: { deletedAt: null, ...base, status: "completed", completedAt: { $gte: zonedMidnight(`${first}-01`, tz) } } },
        { $set: { km: KM_EXPR } },
        {
          $group: {
            _id: { $dateToString: { date: "$completedAt", format: "%Y-%m", timezone: tz } },
            trips: { $sum: 1 },
            km: { $sum: { $ifNull: ["$km", 0] } },
            kmKnown: { $sum: { $cond: [{ $eq: ["$km", null] }, 0, 1] } },
          },
        },
      ]),
    col("trips")
      .aggregate<{ _id: { o: string; d: string }; trips: number }>([
        { $match: { deletedAt: null, ...base, status: "completed", completedAt: { $gte: zonedMidnight(`${month}-01`, tz) }, originName: { $type: "string" }, destinationName: { $type: "string" } } },
        { $group: { _id: { o: "$originName", d: "$destinationName" }, trips: { $sum: 1 } } },
        { $sort: { trips: -1, "_id.o": 1 } },
        { $limit: 2 },
      ]),
    boardRows(can, q.vendorId),
    liveTrucks(can, base, today, tz),
    can("finance.read") ? financeSummary(can, base, today) : Promise.resolve(null),
  ]);

  const byMonth = new Map(monthRows.map((r) => [r._id, r]));
  const months = Array.from({ length: MONTHS }, (_, i) => {
    const m = shiftMonth(first, i);
    const r = byMonth.get(m);
    return { month: m, trips: r?.trips ?? 0, km: r && r.kmKnown ? Math.round(r.km) : null };
  });
  const complete = months.slice(0, -1);
  const changes = complete.slice(1).flatMap((m, i) => (complete[i]!.trips ? [((m.trips - complete[i]!.trips) / complete[i]!.trips) * 100] : []));
  const current = months.at(-1)!;

  return {
    generatedAt: new Date().toISOString(),
    today,
    months,
    thisMonth: { ...current, elapsedDays: Number(today.slice(8, 10)), daysInMonth: daysIn(month) },
    averageChangePct: changes.length ? round(changes.reduce((s, c) => s + c, 0) / changes.length) : null,
    lanes: laneRows.map((l) => ({
      route: `${l._id.o} → ${l._id.d}`,
      origin: l._id.o,
      destination: l._id.d,
      trips: l.trips,
      sharePct: current.trips ? Math.round((l.trips / current.trips) * 100) : 0,
    })),
    board,
    live,
    finance,
  };
}

async function boardRows(can: (p: string) => boolean, vendorId?: string): Promise<DashboardOverview["board"]> {
  const b = await boardService.board(vendorId ? { vendorId } : {});
  // One truck of each state in turn (most urgent state first), so a long queue of one kind does not hide the rest.
  const queues = new Map<BoardStatus, typeof b.rows>();
  for (const r of [...b.rows].sort((x, y) => y.advancesPendingCount - x.advancesPendingCount || x.registrationNumber.localeCompare(y.registrationNumber))) {
    if (r.status !== "available") queues.set(r.status, [...(queues.get(r.status) ?? []), r]);
  }
  const order = [...queues.keys()].sort((x, y) => URGENCY[x] - URGENCY[y]);
  const picked: typeof b.rows = [];
  while (picked.length < 5 && order.some((s) => queues.get(s)!.length)) for (const s of order) if (picked.length < 5 && queues.get(s)!.length) picked.push(queues.get(s)!.shift()!);
  const tripIds = picked.flatMap((r) => (r.trip ? [r.trip.id] : []));
  const driverIds = picked.flatMap((r) => (r.driver ? [r.driver.id] : []));
  const [trips, vehicles, advances] = await Promise.all([
    col("trips").find({ _id: { $in: tripIds } }, { projection: { cargoWeightTonnes: 1 } }).toArray(),
    col("vehicles").find({ _id: { $in: picked.map((r) => r.vehicleId) } }, { projection: { capacityTonnes: 1 } }).toArray(),
    can("advance.read") && driverIds.length
      ? col("driver_advances").find({ deletedAt: null, status: "requested", driverId: { $in: driverIds } }, { projection: { code: 1, amount: 1, driverId: 1 }, sort: { requestedAt: 1 } }).toArray()
      : Promise.resolve([] as Document[]),
  ]);
  const tonnes = new Map(trips.map((t) => [String(t._id), t.cargoWeightTonnes == null ? null : num(t.cargoWeightTonnes)]));
  const capacity = new Map(vehicles.map((v) => [String(v._id), v.capacityTonnes == null ? null : num(v.capacityTonnes)]));
  const advanceOf = new Map<string, Document>();
  for (const a of advances) if (!advanceOf.has(String(a.driverId))) advanceOf.set(String(a.driverId), a);

  return {
    counts: b.counts,
    total: b.total,
    rows: picked.map((r) => {
      const t = r.trip;
      const lane = t?.origin && t.destination ? `${t.origin} → ${t.destination}` : null;
      const place =
        r.status === "in_transit" ? lane : r.status === "waiting_unloading" ? (t?.destination ?? r.location) : r.status === "waiting_loading" ? (t?.origin ?? r.location) : r.location;
      const since = r.status === "in_transit" ? t?.startedAt : r.status === "waiting_unloading" ? t?.reachedAt : r.status === "waiting_loading" ? t?.loadingAt : r.locationAt;
      const a = r.driver ? advanceOf.get(r.driver.id) : undefined;
      return {
        vehicleId: r.vehicleId,
        registrationNumber: r.registrationNumber,
        status: r.status,
        place: place ?? null,
        since: since ?? null,
        trip: t ? { id: t.id, code: t.code, origin: t.origin, destination: t.destination, tonnes: tonnes.get(t.id) ?? null, capacityTonnes: capacity.get(r.vehicleId) ?? null } : null,
        advance: a ? { id: String(a._id), code: String(a.code), amount: String(a.amount), driverName: r.driver?.name ?? null } : null,
      };
    }),
  };
}

async function liveTrucks(can: (p: string) => boolean, base: Document, today: string, tz: string): Promise<DashboardOverviewLiveTruck[]> {
  const trips = await col("trips")
    .find(
      { deletedAt: null, ...base, status: { $in: ["running", "arrived", "dispatched"] }, vehicleId: { $type: "string" } },
      { projection: { code: 1, status: 1, vehicleId: 1, driverId: 1, startedAt: 1, arrivedAt: 1, plannedDepartureAt: 1, expectedArrivalAt: 1, cargoWeightTonnes: 1 } },
    )
    .toArray();
  const order = { running: 0, arrived: 1, dispatched: 2 } as Record<string, number>;
  trips.sort((a, b) => order[String(a.status)]! - order[String(b.status)]! || Number(b.startedAt ?? 0) - Number(a.startedAt ?? 0));
  const picked = trips.slice(0, 8);
  if (!picked.length) return [];
  const vehicleIds = picked.map((t) => String(t.vehicleId));
  const monthStart = zonedMidnight(`${today.slice(0, 7)}-01`, tz);
  const dayStart = zonedMidnight(today, tz);

  const [vehicles, drivers, stops, states, points, fills, docs, plans] = await Promise.all([
    col("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { registrationNumber: 1, make: 1, model: 1, capacityTonnes: 1 } }).toArray(),
    col("drivers").find({ _id: { $in: picked.flatMap((t) => (t.driverId ? [String(t.driverId)] : [])) } }, { projection: { name: 1 } }).toArray(),
    col("trip_stops").find({ tripId: { $in: picked.map((t) => String(t._id)) } }, { projection: { tripId: 1, seq: 1, name: 1, latitude: 1, longitude: 1 }, sort: { seq: 1 } }).toArray(),
    can("tracking.read") ? col("vehicle_states").find({ _id: { $in: vehicleIds } }).toArray() : Promise.resolve([] as Document[]),
    can("tracking.read")
      ? col("telemetry_points").find({ vehicleId: { $in: vehicleIds }, ts: { $gte: dayStart } }, { projection: { vehicleId: 1, ts: 1, speedKph: 1 }, sort: { ts: 1 } }).toArray()
      : Promise.resolve([] as Document[]),
    can("fuel.read")
      ? col("fuel_transactions").find({ vehicleId: { $in: vehicleIds }, deletedAt: null, status: { $ne: "rejected" } }, { projection: { vehicleId: 1, filledAt: 1, litres: 1, odometerKm: 1, fullTank: 1 }, sort: { filledAt: 1 } }).toArray()
      : Promise.resolve(null),
    can("document.read")
      ? col("documents").find({ ownerType: "vehicle", ownerId: { $in: vehicleIds }, isCurrent: 1, deletedAt: null }, { projection: { ownerId: 1, docType: 1, issuedOn: 1, expiresOn: 1 } }).toArray()
      : Promise.resolve(null),
    can("maintenance.read")
      ? col("maintenance_plans").find({ vehicleId: { $in: vehicleIds }, deletedAt: null, status: "active", nextDueOn: { $type: "string" } }, { projection: { vehicleId: 1, nextDueOn: 1, intervalDays: 1 } }).toArray()
      : Promise.resolve(null),
  ]);
  const vehicleById = new Map(vehicles.map((v) => [String(v._id), v]));
  const driverName = new Map(drivers.map((d) => [String(d._id), String(d.name)]));
  const stateOf = new Map(states.map((s) => [String(s._id), s]));
  const group = <T extends Document>(rows: T[] | null, key: string) => {
    const m = new Map<string, T[]>();
    for (const r of rows ?? []) m.set(String(r[key]), [...(m.get(String(r[key])) ?? []), r]);
    return m;
  };
  const stopsOf = group(stops, "tripId");
  const pointsOf = group(points, "vehicleId");
  const fillsOf = group(fills, "vehicleId");
  const docsOf = group(docs, "ownerId");
  const plansOf = group(plans, "vehicleId");
  const now = Date.now();

  return picked.map((t) => {
    const vid = String(t.vehicleId);
    const v = vehicleById.get(vid);
    const ts = stopsOf.get(String(t._id)) ?? [];
    const origin = ts[0];
    const dest = ts.length > 1 ? ts[ts.length - 1] : undefined;
    const coord = (s: Document | undefined) => (s && s.latitude != null && s.longitude != null ? { lat: Number(s.latitude), lng: Number(s.longitude) } : null);
    const from = coord(origin);
    const to = coord(dest);
    const s = stateOf.get(vid);
    const at = s?.lastAt as Date | undefined;
    const position = s && at ? { lat: Number(s.latitude), lng: Number(s.longitude), at: at.toISOString(), speedKph: s.speedKph == null ? null : Math.round(Number(s.speedKph)), moving: s.motion === "moving", live: now - at.getTime() <= LIVE_WITHIN_MS } : null;
    const progress = tripProgress({
      status: t.status,
      plannedDepartureAt: (t.plannedDepartureAt as Date | null) ?? null,
      expectedArrivalAt: (t.expectedArrivalAt as Date | null) ?? null,
      startedAt: (t.startedAt as Date | null) ?? null,
      arrivedAt: (t.arrivedAt as Date | null) ?? null,
      origin: origin ? { latitude: (origin.latitude as number | null) ?? null, longitude: (origin.longitude as number | null) ?? null } : undefined,
      destination: dest ? { latitude: (dest.latitude as number | null) ?? null, longitude: (dest.longitude as number | null) ?? null } : undefined,
      position: position ? { latitude: position.lat, longitude: position.lng } : null,
    });

    // Driving today: time between consecutive positions while the truck was moving.
    const track = pointsOf.get(vid) ?? [];
    let drivingMs = 0;
    for (let i = 1; i < track.length; i++) {
      const gap = (track[i]!.ts as Date).getTime() - (track[i - 1]!.ts as Date).getTime();
      if (gap <= MAX_DRIVE_GAP_MS && Number(track[i - 1]!.speedKph ?? 0) > 3) drivingMs += gap;
    }

    // km per litre between full tanks: the km since the previous full tank over the litres of this one.
    const fl = fillsOf.get(vid) ?? [];
    const mileage: number[] = [];
    let lastFull: number | null = null;
    let litresSince = 0;
    for (const f of fl) {
      litresSince += num(f.litres);
      if (!f.fullTank || f.odometerKm == null) continue;
      const odo = num(f.odometerKm);
      if (lastFull !== null && odo > lastFull && litresSince > 0) mileage.push(round((odo - lastFull) / litresSince));
      lastFull = odo;
      litresSince = 0;
    }
    const recent = mileage.slice(-8);

    let papers: DashboardOverviewLiveTruck["papers"] = null;
    if (docs) {
      const own = docsOf.get(vid) ?? [];
      papers = PAPERS.map((p) => {
        const d = own.filter((x) => p.types.includes(String(x.docType)) && x.expiresOn).sort((a, b) => String(b.expiresOn).localeCompare(String(a.expiresOn)))[0];
        if (!d) return { key: p.key, label: p.label, daysLeft: null, pct: null };
        const left = dayDiff(today, String(d.expiresOn));
        const span = d.issuedOn ? dayDiff(String(d.issuedOn), String(d.expiresOn)) : null;
        return { key: p.key, label: p.label, daysLeft: left, pct: span && span > 0 ? Math.max(0, Math.min(100, Math.round((left / span) * 100))) : null };
      });
      if (plans) {
        const next = (plansOf.get(vid) ?? []).sort((a, b) => String(a.nextDueOn).localeCompare(String(b.nextDueOn)))[0];
        if (next) {
          const left = dayDiff(today, String(next.nextDueOn));
          const span = Number(next.intervalDays ?? 0);
          papers.push({ key: "service", label: "Service", daysLeft: left, pct: span > 0 ? Math.max(0, Math.min(100, Math.round((left / span) * 100))) : null });
        }
      }
    }

    const capacity = v?.capacityTonnes == null ? null : num(v.capacityTonnes);
    const tonnes = t.cargoWeightTonnes == null ? null : num(t.cargoWeightTonnes);
    return {
      vehicleId: vid,
      registrationNumber: String(v?.registrationNumber ?? "—"),
      model: [v?.make, v?.model].filter(Boolean).join(" ") || null,
      driver: t.driverId ? { id: String(t.driverId), name: driverName.get(String(t.driverId)) ?? "—" } : null,
      trip: {
        id: String(t._id),
        code: String(t.code),
        status: String(t.status),
        origin: (origin?.name as string | undefined) ?? null,
        destination: (dest?.name as string | undefined) ?? null,
        startedAt: (t.startedAt as Date | null)?.toISOString() ?? null,
        reachedAt: (t.arrivedAt as Date | null)?.toISOString() ?? null,
      },
      route: from && to ? { from, to } : null,
      position,
      kmLeft: progress.remainingKm === null ? null : Math.round(progress.remainingKm),
      drivingMinutesToday: track.length > 1 ? Math.round(drivingMs / 60_000) : null,
      payload: tonnes !== null && capacity ? { tonnes, capacityTonnes: capacity } : null,
      mileage: recent,
      kmPerLitre: recent.length ? round(recent.reduce((s, x) => s + x, 0) / recent.length) : null,
      litresThisMonth: fills ? round(fl.filter((f) => (f.filledAt as Date) >= monthStart).reduce((s, f) => s + num(f.litres), 0)) : null,
      papers,
    };
  });
}

async function financeSummary(can: (p: string) => boolean, base: Document, today: string): Promise<DashboardOverview["finance"]> {
  const month = monthOf(today);
  const prev = shiftMonth(month, -1);
  const dayOfMonth = Number(today.slice(8, 10));
  const prevSameEnd = `${prev}-${String(Math.min(dayOfMonth, daysIn(prev))).padStart(2, "0")}`;
  const income = async (from: string, to: string) => {
    const [r] = await col("finance_entries")
      .aggregate<{ total: unknown }>([
        { $match: { deletedAt: null, ...base, kind: "income", status: "posted", entryDate: { $gte: from, $lte: to } } },
        { $group: { _id: null, total: { $sum: { $toDecimal: "$amount" } } } },
      ]);
    return r ? Number(decOut(r.total)) : 0;
  };
  const advances = can("advance.read")
    ? col("driver_advances")
        .aggregate<{ _id: string; total: unknown; n: number }>([
          { $match: { deletedAt: null, ...base, $or: [{ status: "paid", paidOn: { $gte: `${month}-01`, $lte: today } }, { status: "requested" }] } },
          { $group: { _id: "$status", total: { $sum: { $toDecimal: "$amount" } }, n: { $sum: 1 } } },
        ])
    : Promise.resolve(null);
  // Income per day over both months, for the pace line; expenses so far this month by category.
  const daily = col("finance_entries").aggregate<{ _id: string; total: unknown }>([
    { $match: { deletedAt: null, ...base, kind: "income", status: "posted", entryDate: { $gte: `${prev}-01`, $lte: today } } },
    { $group: { _id: "$entryDate", total: { $sum: { $toDecimal: "$amount" } } } },
  ]);
  const spent = col("finance_entries").aggregate<{ _id: { categoryId: unknown; advance: boolean }; total: unknown }>([
    { $match: { deletedAt: null, ...base, kind: "expense", status: "posted", entryDate: { $gte: `${month}-01`, $lte: today } } },
    { $group: { _id: { categoryId: "$categoryId", advance: { $eq: ["$source", "advance"] } }, total: { $sum: { $toDecimal: "$amount" } } } },
  ]);
  const cats = col("finance_categories").find({}, { projection: { name: 1 } }).toArray();
  const [mtd, prevSame, prevTotal, adv, days, spentRows, catRows] = await Promise.all([
    income(`${month}-01`, today),
    income(`${prev}-01`, prevSameEnd),
    income(`${prev}-01`, addDays(`${month}-01`, -1)),
    advances,
    daily,
    spent,
    cats,
  ]);
  const byDay = new Map(days.map((d) => [String(d._id), Number(decOut(d.total))]));
  const running = (m: string, last: number) => {
    let sum = 0;
    return Array.from({ length: last }, (_, i) => {
      sum += byDay.get(`${m}-${String(i + 1).padStart(2, "0")}`) ?? 0;
      return money(sum);
    });
  };
  const catName = new Map(catRows.map((c) => [String(c._id), String(c.name)]));
  const byCat = new Map<string, number>();
  for (const r of spentRows) {
    const name = r._id.advance ? "Driver advances" : (catName.get(String(r._id.categoryId)) ?? "Other");
    byCat.set(name, (byCat.get(name) ?? 0) + Number(decOut(r.total)));
  }
  const spending = [...byCat].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const spentTotal = spending.reduce((s, [, v]) => s + v, 0);
  const paid = adv?.find((a) => a._id === "paid");
  const requested = adv?.find((a) => a._id === "requested");
  return {
    month,
    monthToDate: money(mtd),
    previousSameDays: money(prevSame),
    previousMonth: prev,
    previousMonthTotal: money(prevTotal),
    projected: money((mtd / dayOfMonth) * daysIn(month)),
    changePct: prevSame ? round(((mtd - prevSame) / prevSame) * 100) : null,
    pace: { current: running(month, dayOfMonth), previous: running(prev, daysIn(prev)) },
    spent: {
      total: money(spentTotal),
      kept: money(mtd - spentTotal),
      // The four biggest by name; the rest as one line, so the card keeps its height.
      categories: [...spending.slice(0, 4).map(([label, v]) => ({ label, amount: money(v) })), ...(spending.length > 4 ? [{ label: `${spending.length - 4} other costs`, amount: money(spending.slice(4).reduce((s, [, v]) => s + v, 0)) }] : [])],
    },
    advances: adv
      ? {
          paidThisMonth: paid ? decOut(paid.total) : "0.00",
          paidCount: paid?.n ?? 0,
          requestedCount: requested?.n ?? 0,
          requestedAmount: requested ? decOut(requested.total) : "0.00",
        }
      : null,
  };
}
