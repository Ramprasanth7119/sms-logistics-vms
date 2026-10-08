import "server-only";
import {
  type DashboardFleet,
  type DashboardMoney,
  type DashboardMoneyTotals,
  type DashboardQuery,
  type DashboardTripBucket,
  type DashboardVehiclePerformance,
  FUEL_FLAG_LABELS,
  REQUIRED_DOCUMENTS,
} from "@vms/contracts";
import { EXPIRING_SOON_DAYS, todayIn } from "@vms/domain";
import type { Document } from "mongodb";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { col } from "../../core/mongo";
import { addDays, tenantSettings } from "../../core/tenant-settings";
import { maintenanceService } from "../maintenance/maintenance.service";
import { num, routeEnds, zonedMidnight } from "../reports/shared";

/**
 * Fleet intelligence dashboard. Money is read from posted finance entries (so it reconciles with
 * the P&L and the reports), operations from trips, fuel fills, service plans and documents.
 * Anything that needs data nobody has recorded yet (km, expected arrival, fuel) comes back null.
 */

const OPEN: string[] = ["assigned", "dispatched", "running", "arrived"];
const MAX_DAYS = 400;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const pct = (a: number, b: number) => (b ? round((a / b) * 100, 1) : null);

type Range = { from: string; to: string };

interface Scope {
  tz: string;
  today: string;
  range: Range;
  previous: Range;
  /** Filter on vendor / vehicle / driver, shared by trips, finance entries, fuel and advances. */
  base: Document;
  /** Trips on the chosen route (null: no route filter). */
  routeTripIds: string[] | null;
  /** Active vehicles in scope. */
  vehicles: { id: string; registrationNumber: string }[];
}

function daysBetween(r: Range): number {
  return Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000) + 1;
}

function* eachDay(r: Range): Generator<string> {
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) yield d;
}

/** Km of a trip: recorded km, else the odometer difference; null when neither was recorded. */
function tripKm(t: Document): number | null {
  if (t.actualDistanceKm !== null && t.actualDistanceKm !== undefined) return num(t.actualDistanceKm);
  if (t.endOdometerKm != null && t.startOdometerKm != null) {
    const km = num(t.endOdometerKm) - num(t.startOdometerKm);
    return km > 0 ? km : null;
  }
  return null;
}

const routeLabel = (e: { origin: string | null; destination: string | null } | undefined) => `${e?.origin ?? "—"} → ${e?.destination ?? "—"}`;

export class DashboardService {
  private async scope(q: DashboardQuery): Promise<Scope> {
    if (q.to < q.from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    const range = { from: q.from, to: q.to };
    if (daysBetween(range) > MAX_DAYS) throw Errors.validation([{ path: "from", message: "Choose at most 400 days" }]);
    const settings = await tenantSettings();
    const n = daysBetween(range);
    const previous = { from: addDays(q.from, -n), to: addDays(q.from, -1) };
    const base: Document = {};
    if (q.vendorId) base.vendorId = q.vendorId;
    if (q.vehicleId) base.vehicleId = q.vehicleId;
    if (q.driverId) base.driverId = q.driverId;

    let routeTripIds: string[] | null = null;
    if (q.route) {
      const trips = await col("trips").find({ deletedAt: null, ...base }, { projection: { _id: 1 } }).toArray();
      const ends = await routeEnds(trips.map((t) => String(t._id)));
      routeTripIds = [...ends.entries()].filter(([, e]) => routeLabel(e) === q.route).map(([id]) => id);
    }
    const vehicleFilter: Document = { deletedAt: null, lifecycleStatus: "active" };
    if (q.vendorId) vehicleFilter.vendorId = q.vendorId;
    if (q.vehicleId) vehicleFilter._id = q.vehicleId;
    const vehicles = (await col("vehicles").find(vehicleFilter, { projection: { registrationNumber: 1 }, sort: { registrationNumber: 1 } }).toArray()).map((v) => ({
      id: String(v._id),
      registrationNumber: String(v.registrationNumber),
    }));
    return { tz: settings.timezone, today: settings.today, range, previous, base, routeTripIds, vehicles };
  }

  private tsRange(s: Scope, r: Range) {
    return { $gte: zonedMidnight(r.from, s.tz), $lt: zonedMidnight(addDays(r.to, 1), s.tz) };
  }

  private tripMatch(s: Scope): Document {
    return { deletedAt: null, ...s.base, ...(s.routeTripIds ? { _id: { $in: s.routeTripIds } } : {}) };
  }

  private financeMatch(s: Scope, r: Range): Document {
    return { status: "posted", deletedAt: null, entryDate: { $gte: r.from, $lte: r.to }, ...s.base, ...(s.routeTripIds ? { tripId: { $in: s.routeTripIds } } : {}) };
  }

  /** Vehicles on a trip per day (start → arrival, or completion, or now). */
  private async busyByDay(s: Scope, r: Range): Promise<Map<string, Set<string>>> {
    const last = r.to < s.today ? r.to : s.today;
    const out = new Map<string, Set<string>>();
    if (last < r.from) return out;
    const end = zonedMidnight(addDays(last, 1), s.tz);
    const trips = await col("trips")
      .find(
        { ...this.tripMatch(s), vehicleId: { $ne: null }, status: { $ne: "cancelled" }, $or: [{ startedAt: { $lt: end } }, { dispatchedAt: { $lt: end } }] },
        { projection: { vehicleId: 1, startedAt: 1, dispatchedAt: 1, arrivedAt: 1, completedAt: 1 } },
      )
      .toArray();
    const now = new Date();
    for (const day of eachDay({ from: r.from, to: last })) {
      const dayStart = zonedMidnight(day, s.tz);
      const dayEnd = zonedMidnight(addDays(day, 1), s.tz);
      const busy = new Set<string>();
      for (const t of trips) {
        const start = (t.startedAt ?? t.dispatchedAt) as Date | null;
        const stop = (t.arrivedAt ?? t.completedAt ?? now) as Date;
        if (start && start < dayEnd && stop >= dayStart) busy.add(String(t.vehicleId));
      }
      out.set(day, busy);
    }
    return out;
  }

  // ── money ──

  private async moneyTotals(s: Scope, r: Range, category: string | undefined, categoryIds: Map<string, string>): Promise<{ totals: DashboardMoneyTotals; entries: number }> {
    const catId = category ? categoryIds.get(category) : undefined;
    const rows = await col("finance_entries").aggregate<{ _id: { kind: string; cat: string | null }; amount: unknown; n: number }>([
      { $match: this.financeMatch(s, r) },
      { $group: { _id: { kind: "$kind", cat: "$categoryId" }, amount: { $sum: { $toDecimal: "$amount" } }, n: { $sum: 1 } } },
    ]);
    const revenue = rows.filter((x) => x._id.kind === "income").reduce((t, x) => t + num(x.amount), 0);
    const expenses = rows.filter((x) => x._id.kind === "expense" && (!catId || x._id.cat === catId)).reduce((t, x) => t + num(x.amount), 0);
    const trips = await col("trips")
      .find({ ...this.tripMatch(s), status: "completed", completedAt: this.tsRange(s, r) }, { projection: { actualDistanceKm: 1, startOdometerKm: 1, endOdometerKm: 1 } })
      .toArray();
    const kms = trips.map(tripKm).filter((k): k is number => k !== null);
    const distanceKm = kms.length ? round(kms.reduce((a, b) => a + b, 0), 1) : null;
    return {
      entries: rows.reduce((t, x) => t + x.n, 0),
      totals: {
        revenue: round(revenue),
        expenses: round(expenses),
        profit: round(revenue - expenses),
        marginPct: revenue ? pct(revenue - expenses, revenue) : null,
        trips: trips.length,
        distanceKm,
        costPerKm: distanceKm ? round(expenses / distanceKm) : null,
      },
    };
  }

  async money(_actor: AuthContext, q: DashboardQuery): Promise<DashboardMoney> {
    const s = await this.scope(q);
    const cats = await col("finance_categories").find({}, { projection: { code: 1, name: 1, kind: 1 } }).toArray();
    const catById = new Map(cats.map((c) => [String(c._id), { code: String(c.code), name: String(c.name) }]));
    const categoryIds = new Map(cats.map((c) => [String(c.code), String(c._id)]));
    const miscId = categoryIds.get("misc") ?? null;
    const tollId = categoryIds.get("toll") ?? null;
    const catId = q.category ? categoryIds.get(q.category) : undefined;

    const [current, prev, grouped, trips, fuel, busy] = await Promise.all([
      this.moneyTotals(s, s.range, q.category, categoryIds),
      this.moneyTotals(s, s.previous, q.category, categoryIds),
      col("finance_entries").aggregate<{ _id: { d: string; kind: string; cat: string | null; veh: string | null; desc: string | null }; amount: unknown; n: number }>([
        { $match: this.financeMatch(s, s.range) },
        {
          $group: {
            _id: { d: "$entryDate", kind: "$kind", cat: "$categoryId", veh: "$vehicleId", desc: { $cond: [{ $eq: ["$categoryId", miscId] }, "$description", null] } },
            amount: { $sum: { $toDecimal: "$amount" } },
            n: { $sum: 1 },
          },
        },
      ]),
      col("trips")
        .find({ ...this.tripMatch(s), status: { $ne: "cancelled" }, $or: [{ completedAt: this.tsRange(s, s.range) }, { plannedDepartureAt: this.tsRange(s, s.range) }] }, { projection: { vehicleId: 1, status: 1, completedAt: 1, actualDistanceKm: 1, startOdometerKm: 1, endOdometerKm: 1 } })
        .toArray(),
      col("fuel_transactions")
        .find({ ...s.base, status: { $ne: "rejected" }, deletedAt: null, filledAt: this.tsRange(s, s.range) }, { projection: { vehicleId: 1, litres: 1, odometerKm: 1, filledAt: 1 }, sort: { filledAt: 1 } })
        .toArray(),
      this.busyByDay(s, s.range),
    ]);

    // Daily series (every day of the period, zero where nothing was posted).
    const daily = new Map<string, { revenue: number; expenses: number }>([...eachDay(s.range)].map((d) => [d, { revenue: 0, expenses: 0 }]));
    const expenseMap = new Map<string, { key: string; label: string; categoryCode: string; amount: number }>();
    const byVehicle = new Map<string, { revenue: number; expenses: number }>();
    let tollTotal = 0;
    let tollEntries = 0;
    const tollByVehicle = new Map<string, number>();
    for (const g of grouped) {
      const amount = num(g.amount);
      const isExpense = g._id.kind === "expense";
      if (isExpense && catId && g._id.cat !== catId) continue;
      const day = daily.get(g._id.d);
      if (day) {
        if (g._id.kind === "income") day.revenue += amount;
        else if (isExpense) day.expenses += amount;
      }
      if (g._id.veh) {
        const v = byVehicle.get(g._id.veh) ?? { revenue: 0, expenses: 0 };
        if (g._id.kind === "income") v.revenue += amount;
        else if (isExpense) v.expenses += amount;
        byVehicle.set(g._id.veh, v);
      }
      if (isExpense) {
        const cat = catById.get(g._id.cat ?? "") ?? { code: "other", name: "Other" };
        // Miscellaneous is split by what it was for, so "loading" or "commission" is visible.
        const label = g._id.desc && g._id.cat === miscId ? g._id.desc.replace(/\s*\(.*\)$/, "") : cat.name;
        const key = `${cat.code}:${label}`;
        const acc = expenseMap.get(key) ?? { key, label, categoryCode: cat.code, amount: 0 };
        acc.amount += amount;
        expenseMap.set(key, acc);
        if (g._id.cat === tollId) {
          tollTotal += amount;
          tollEntries += g.n;
          if (g._id.veh) tollByVehicle.set(g._id.veh, (tollByVehicle.get(g._id.veh) ?? 0) + amount);
        }
      }
    }

    // Per vehicle: trips, km, fuel efficiency (fills with odometer readings), days on a trip.
    const tripsBy = new Map<string, { trips: number; km: number; kmKnown: boolean }>();
    for (const t of trips) {
      if (!t.vehicleId || t.status !== "completed") continue;
      const id = String(t.vehicleId);
      const acc = tripsBy.get(id) ?? { trips: 0, km: 0, kmKnown: false };
      acc.trips += 1;
      const km = tripKm(t);
      if (km !== null) {
        acc.km += km;
        acc.kmKnown = true;
      }
      tripsBy.set(id, acc);
    }
    const fuelBy = new Map<string, { litres: number; odo: { at: number; km: number; litres: number }[] }>();
    for (const f of fuel) {
      const id = String(f.vehicleId);
      const acc = fuelBy.get(id) ?? { litres: 0, odo: [] };
      acc.litres += num(f.litres);
      if (f.odometerKm != null) acc.odo.push({ at: (f.filledAt as Date).getTime(), km: num(f.odometerKm), litres: num(f.litres) });
      fuelBy.set(id, acc);
    }
    const kmPerLitre = (odo: { km: number; litres: number }[]) => {
      if (odo.length < 2) return null;
      const km = odo[odo.length - 1]!.km - odo[0]!.km;
      const litres = odo.slice(1).reduce((t, x) => t + x.litres, 0);
      return km > 0 && litres > 0 ? round(km / litres) : null;
    };
    const elapsed = busy.size;
    const busyDays = new Map<string, number>();
    for (const set of busy.values()) for (const id of set) busyDays.set(id, (busyDays.get(id) ?? 0) + 1);
    const vehicles: DashboardVehiclePerformance[] = s.vehicles.map((v) => {
      const m = byVehicle.get(v.id) ?? { revenue: 0, expenses: 0 };
      const t = tripsBy.get(v.id);
      const f = fuelBy.get(v.id);
      const distanceKm = t?.kmKnown ? round(t.km, 1) : null;
      return {
        id: v.id,
        registrationNumber: v.registrationNumber,
        trips: t?.trips ?? 0,
        revenue: round(m.revenue),
        expenses: round(m.expenses),
        profit: round(m.revenue - m.expenses),
        distanceKm,
        costPerKm: distanceKm ? round(m.expenses / distanceKm) : null,
        kmPerLitre: f ? kmPerLitre(f.odo.sort((a, b) => a.at - b.at)) : null,
        fuelLitres: round(f?.litres ?? 0),
        utilizationPct: elapsed ? pct(busyDays.get(v.id) ?? 0, elapsed) : null,
      };
    });

    // Route and category options for the filters (within vendor / vehicle / driver, ignoring the route itself).
    const optionTrips = await col("trips")
      .find({ deletedAt: null, ...s.base, $or: [{ completedAt: this.tsRange(s, s.range) }, { plannedDepartureAt: this.tsRange(s, s.range) }] }, { projection: { _id: 1 } })
      .toArray();
    const ends = await routeEnds(optionTrips.map((t) => String(t._id)));
    const routeCounts = new Map<string, number>();
    for (const e of ends.values()) routeCounts.set(routeLabel(e), (routeCounts.get(routeLabel(e)) ?? 0) + 1);
    const usedCats = new Set(grouped.filter((g) => g._id.kind === "expense").map((g) => g._id.cat));
    const regOf = new Map(s.vehicles.map((v) => [v.id, v.registrationNumber]));

    return {
      from: s.range.from,
      to: s.range.to,
      previous: s.previous,
      totals: current.totals,
      previousTotals: prev.entries ? prev.totals : null,
      daily: [...daily.entries()].map(([date, d]) => ({ date, revenue: round(d.revenue), expenses: round(d.expenses), profit: round(d.revenue - d.expenses) })),
      expenses: [...expenseMap.values()].map((e) => ({ ...e, amount: round(e.amount) })).sort((a, b) => b.amount - a.amount),
      vehicles,
      toll: tollEntries
        ? {
            total: round(tollTotal),
            entries: tollEntries,
            perTrip: current.totals.trips ? round(tollTotal / current.totals.trips) : null,
            byVehicle: [...tollByVehicle.entries()]
              .map(([id, amount]) => ({ id, registrationNumber: regOf.get(id) ?? "—", amount: round(amount) }))
              .sort((a, b) => b.amount - a.amount)
              .slice(0, 8),
          }
        : null,
      routes: [...routeCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([r]) => r),
      categories: cats.filter((c) => usedCats.has(String(c._id))).map((c) => ({ code: String(c.code), name: String(c.name) })),
    };
  }

  // ── fleet & operations ──

  async fleet(actor: AuthContext, q: DashboardQuery): Promise<DashboardFleet> {
    const s = await this.scope(q);
    const can = (p: string) => actor.permissions.has(p as never);
    const fleetSize = s.vehicles.length;
    const vehicleIds = s.vehicles.map((v) => v.id);
    const regOf = new Map(s.vehicles.map((v) => [v.id, v.registrationNumber]));
    const inRange = this.tsRange(s, s.range);

    const [busy, prevBusy, trips] = await Promise.all([
      this.busyByDay(s, s.range),
      this.busyByDay(s, s.previous),
      col("trips")
        .find(
          {
            ...this.tripMatch(s),
            $or: [{ status: { $in: OPEN } }, { plannedDepartureAt: inRange }, { completedAt: inRange }, { cancelledAt: inRange }, { status: "scheduled", plannedDepartureAt: { $lt: inRange.$lt } }],
          },
          { projection: { code: 1, status: 1, vehicleId: 1, startedAt: 1, dispatchedAt: 1, arrivedAt: 1, expectedArrivalAt: 1, plannedDepartureAt: 1 } },
        )
        .toArray(),
    ]);
    const daily = [...busy.entries()].map(([date, set]) => ({ date, busy: set.size, pct: fleetSize ? round((set.size / fleetSize) * 100, 1) : 0 }));
    const avg = (rows: { pct: number }[]) => (rows.length && fleetSize ? round(rows.reduce((t, x) => t + x.pct, 0) / rows.length, 1) : null);
    const prevDaily = [...prevBusy.values()].map((set) => ({ pct: fleetSize ? (set.size / fleetSize) * 100 : 0 }));
    const prevHadTrips = [...prevBusy.values()].some((set) => set.size > 0);

    const buckets: Record<DashboardTripBucket, number> = { completed: 0, in_transit: 0, waiting_loading: 0, waiting_unloading: 0, needs_vehicle: 0, cancelled: 0 };
    for (const t of trips) {
      const st = String(t.status);
      if (st === "completed") buckets.completed++;
      else if (st === "running") buckets.in_transit++;
      else if (st === "arrived") buckets.waiting_unloading++;
      else if (st === "assigned" || st === "dispatched") buckets.waiting_loading++;
      else if (st === "scheduled") buckets[t.vehicleId ? "waiting_loading" : "needs_vehicle"]++;
      else if (st === "cancelled") buckets.cancelled++;
    }
    const open = trips.filter((t) => OPEN.includes(String(t.status)));
    const withEta = open.filter((t) => t.expectedArrivalAt);
    const now = new Date();
    const delayed = withEta.length ? withEta.filter((t) => ["dispatched", "running"].includes(String(t.status)) && (t.expectedArrivalAt as Date) < now).length : null;
    const activeRows = open
      .filter((t) => ["running", "arrived", "dispatched"].includes(String(t.status)))
      .sort((a, b) => ((b.startedAt ?? b.dispatchedAt ?? 0) as Date).valueOf() - ((a.startedAt ?? a.dispatchedAt ?? 0) as Date).valueOf())
      .slice(0, 5);
    const activeEnds = await routeEnds(activeRows.map((t) => String(t._id)));
    const active = activeRows.map((t) => ({
      id: String(t._id),
      code: String(t.code),
      vehicleId: t.vehicleId ? String(t.vehicleId) : null,
      vehicle: t.vehicleId ? (regOf.get(String(t.vehicleId)) ?? null) : null,
      route: routeLabel(activeEnds.get(String(t._id))),
      status: String(t.status),
      since: ((t.arrivedAt ?? t.startedAt ?? t.dispatchedAt) as Date | null)?.toISOString() ?? null,
    }));

    const [fuel, maintenance, documents, activity] = await Promise.all([
      can("fuel.read") ? this.fuel(s, regOf) : Promise.resolve(null),
      can("maintenance.read") ? this.maintenance(s, vehicleIds) : Promise.resolve(null),
      can("document.read") ? this.documents(s, vehicleIds) : Promise.resolve(null),
      this.activity(s, actor, regOf),
    ]);

    return {
      from: s.range.from,
      to: s.range.to,
      vehicles: fleetSize,
      utilization: { avgPct: avg(daily), previousAvgPct: prevHadTrips ? avg(prevDaily) : null, daily },
      trips: { buckets, total: Object.values(buckets).reduce((a, b) => a + b, 0), delayed, active },
      fuel,
      maintenance,
      documents,
      activity,
    };
  }

  private async fuel(s: Scope, regOf: Map<string, string>): Promise<NonNullable<DashboardFleet["fuel"]>> {
    const fills = async (r: Range) =>
      col("fuel_transactions")
        .find({ ...s.base, status: { $ne: "rejected" }, deletedAt: null, filledAt: this.tsRange(s, r) }, { projection: { vehicleId: 1, litres: 1, totalCost: 1, odometerKm: 1, filledAt: 1, flags: 1 }, sort: { filledAt: 1 } })
        .toArray();
    const [cur, prev] = await Promise.all([fills(s.range), fills(s.previous)]);
    const efficiency = (rows: Document[]) => {
      let km = 0;
      let litres = 0;
      const byVehicle = new Map<string, Document[]>();
      for (const f of rows) if (f.odometerKm != null) byVehicle.set(String(f.vehicleId), [...(byVehicle.get(String(f.vehicleId)) ?? []), f]);
      for (const list of byVehicle.values()) {
        if (list.length < 2) continue;
        const d = num(list[list.length - 1]!.odometerKm) - num(list[0]!.odometerKm);
        if (d <= 0) continue;
        km += d;
        litres += list.slice(1).reduce((t, x) => t + num(x.litres), 0);
      }
      return km && litres ? round(km / litres) : null;
    };
    const daily = new Map<string, { litres: number; cost: number }>([...eachDay(s.range)].map((d) => [d, { litres: 0, cost: 0 }]));
    for (const f of cur) {
      const d = daily.get(todayIn(s.tz, f.filledAt as Date));
      if (d) {
        d.litres += num(f.litres);
        d.cost += num(f.totalCost);
      }
    }
    return {
      litres: round(cur.reduce((t, f) => t + num(f.litres), 0)),
      cost: round(cur.reduce((t, f) => t + num(f.totalCost), 0)),
      fills: cur.length,
      kmPerLitre: efficiency(cur),
      previousKmPerLitre: efficiency(prev),
      daily: [...daily.entries()].map(([date, d]) => ({ date, litres: round(d.litres), cost: round(d.cost) })),
      flagged: cur
        .filter((f) => Array.isArray(f.flags) && f.flags.length)
        .slice(-5)
        .reverse()
        .map((f) => ({
          id: String(f._id),
          vehicleId: String(f.vehicleId),
          registrationNumber: regOf.get(String(f.vehicleId)) ?? "—",
          reason: (f.flags as string[]).map((x) => FUEL_FLAG_LABELS[x] ?? x).join(", "),
        })),
    };
  }

  private async maintenance(s: Scope, vehicleIds: string[]): Promise<NonNullable<DashboardFleet["maintenance"]>> {
    const rows = await col("maintenance_plans").find({ deletedAt: null, status: "active", vehicleId: { $in: vehicleIds } }).toArray();
    const items = rows.length ? await maintenanceService.planItems(rows as never) : [];
    const worst = new Map<string, number>();
    const rank = { ok: 0, due_soon: 1, overdue: 2 } as const;
    for (const p of items) worst.set(p.vehicle.id, Math.max(worst.get(p.vehicle.id) ?? 0, rank[p.dueStatus]));
    const cats = (await col("finance_categories").find({ code: { $in: ["maintenance", "repair", "tyre"] } }, { projection: { _id: 1 } }).toArray()).map((c) => String(c._id));
    const cost = async (r: Range) =>
      (
        await col("finance_entries").aggregate<{ amount: unknown }>([
          { $match: { ...this.financeMatch(s, r), categoryId: { $in: cats } } },
          { $group: { _id: null, amount: { $sum: { $toDecimal: "$amount" } } } },
        ])
      ).reduce((t, x) => t + num(x.amount), 0);
    const [c, p] = await Promise.all([cost(s.range), cost(s.previous)]);
    const statuses = [...worst.values()];
    return {
      plans: items.length,
      healthy: statuses.filter((x) => x === 0).length,
      dueSoon: statuses.filter((x) => x === 1).length,
      overdue: statuses.filter((x) => x === 2).length,
      noPlan: vehicleIds.length - worst.size,
      cost: round(c),
      previousCost: round(p),
    };
  }

  /** Vehicle document health, as on the compliance screen, for the vehicles in scope. */
  private async documents(s: Scope, vehicleIds: string[]): Promise<NonNullable<DashboardFleet["documents"]>> {
    const required = REQUIRED_DOCUMENTS.vehicle ?? [];
    const soon = addDays(s.today, EXPIRING_SOON_DAYS);
    const docs = vehicleIds.length
      ? await col("documents").find({ ownerType: "vehicle", ownerId: { $in: vehicleIds }, isCurrent: 1, deletedAt: null }, { projection: { ownerId: 1, docType: 1, expiresOn: 1 } }).toArray()
      : [];
    const byVehicle = new Map<string, Document[]>();
    for (const d of docs) byVehicle.set(String(d.ownerId), [...(byVehicle.get(String(d.ownerId)) ?? []), d]);
    const out = { valid: 0, expiring: 0, expired: 0, missing: 0 };
    for (const id of vehicleIds) {
      const own = byVehicle.get(id) ?? [];
      const present = new Set(own.filter((d) => required.includes(String(d.docType))).map((d) => String(d.docType)));
      if (own.some((d) => d.expiresOn && d.expiresOn < s.today)) out.expired++;
      else if (present.size < required.length) out.missing++;
      else if (own.some((d) => d.expiresOn && d.expiresOn <= soon)) out.expiring++;
      else out.valid++;
    }
    return out;
  }

  /** The latest movements: trips, advances, diesel and expenses, newest first. */
  private async activity(s: Scope, actor: AuthContext, regOf: Map<string, string>): Promise<DashboardFleet["activity"]> {
    const can = (p: string) => actor.permissions.has(p as never);
    const reg = (id: unknown) => (id ? (regOf.get(String(id)) ?? null) : null);
    const [trips, advances, fills, expenses] = await Promise.all([
      col("trips")
        .find({ ...this.tripMatch(s), status: { $in: ["running", "arrived", "completed"] } }, { projection: { code: 1, status: 1, vehicleId: 1, startedAt: 1, arrivedAt: 1, completedAt: 1 }, sort: { updatedAt: -1 }, limit: 8 })
        .toArray(),
      can("advance.read")
        ? col("driver_advances").find({ deletedAt: null, ...s.base, status: { $in: ["requested", "paid"] } }, { projection: { code: 1, status: 1, amount: 1, type: 1, vehicleId: 1, requestedAt: 1, decidedAt: 1, payeeName: 1 }, sort: { updatedAt: -1 }, limit: 6 }).toArray()
        : Promise.resolve([]),
      can("fuel.read")
        ? col("fuel_transactions").find({ deletedAt: null, ...s.base, status: { $ne: "rejected" } }, { projection: { litres: 1, totalCost: 1, vehicleId: 1, filledAt: 1 }, sort: { filledAt: -1 }, limit: 6 }).toArray()
        : Promise.resolve([]),
      can("finance.read")
        ? col("finance_entries").find({ deletedAt: null, ...s.base, kind: "expense", source: "manual", status: "posted", tripId: null }, { projection: { amount: 1, description: 1, vehicleId: 1, createdAt: 1 }, sort: { createdAt: -1 }, limit: 6 }).toArray()
        : Promise.resolve([]),
    ]);
    const rupees = (v: unknown) => `₹${num(v).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
    const items: DashboardFleet["activity"] = [];
    for (const t of trips) {
      const at = (t.status === "completed" ? t.completedAt : t.status === "arrived" ? t.arrivedAt : t.startedAt) as Date | null;
      if (!at) continue;
      const verb = t.status === "completed" ? "completed" : t.status === "arrived" ? "reached destination" : "started";
      items.push({ at: at.toISOString(), kind: "trip", title: `Trip ${t.code} ${verb}`, detail: reg(t.vehicleId), href: `/trips/view?id=${String(t._id)}` });
    }
    for (const a of advances) {
      const paid = a.status === "paid";
      const at = (paid ? a.decidedAt : a.requestedAt) as Date | null;
      if (!at) continue;
      items.push({ at: at.toISOString(), kind: "advance", title: `Advance ${rupees(a.amount)} ${paid ? "paid" : "requested"}`, detail: [a.code, reg(a.vehicleId)].filter(Boolean).join(" · "), href: "/advances" });
    }
    for (const f of fills) items.push({ at: (f.filledAt as Date).toISOString(), kind: "fuel", title: `Diesel ${num(f.litres)} L · ${rupees(f.totalCost)}`, detail: reg(f.vehicleId), href: "/fuel" });
    for (const e of expenses) items.push({ at: (e.createdAt as Date).toISOString(), kind: "expense", title: `${String(e.description ?? "Expense")} ${rupees(e.amount)}`, detail: reg(e.vehicleId), href: "/finance" });
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
  }
}

export const dashboardService = new DashboardService();
