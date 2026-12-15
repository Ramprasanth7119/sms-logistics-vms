import "server-only";
import type { LaneCharge, LaneCosts, LaneCostsQuery } from "@vms/contracts";
import { placeKey, typicalAmount } from "@vms/domain";
import { col } from "../../core/mongo";
import { advancesService } from "../advances/advances.service";
import { ratesService } from "../rates/rates.service";
import { tripPlaces } from "./places";

const CHARGE_BY_DESCRIPTION: Record<string, "loading" | "unloading" | "commission"> = {
  "Loading charges": "loading",
  "Unloading charges": "unloading",
  Commission: "commission",
};

const money = (n: number) => n.toFixed(2);

/**
 * What a trip on this lane usually costs, from the trips already recorded on it: the trip advance
 * paid to the driver, loading, unloading and commission (expense entries on the trip) and the
 * freight. The rate card wins for the trip advance, freight, loading and unloading when it has the lane. Where the
 * lane has no trip advance yet, the advance usually paid on any trip is offered instead.
 */
export async function laneCosts(q: LaneCostsQuery): Promise<LaneCosts> {
  // the same place under its other spellings or plant code ("AKM" = "ARAKKONAM")
  const places = await tripPlaces();
  const namesFor = (name: string) => {
    const k = placeKey(name);
    const p = places.find((x) => placeKey(x.name) === k);
    const code = p?.code ? placeKey(p.code) : null;
    return [...new Set([name, ...(p?.aliases ?? []), ...places.filter((x) => code && x.code && placeKey(x.code) === code).map((x) => x.name)])];
  };
  const [pickups, drops] = await Promise.all([
    col("trip_stops").find({ kind: "pickup", name: { $in: namesFor(q.origin) } }, { projection: { tripId: 1 } }).toArray(),
    col("trip_stops").find({ kind: "drop", name: { $in: namesFor(q.destination) } }, { projection: { tripId: 1 } }).toArray(),
  ]);
  const dropIds = new Set(drops.map((d) => String(d.tripId)));
  const candidate = [...new Set(pickups.map((p) => String(p.tripId)).filter((id) => dropIds.has(id)))];
  const trips = candidate.length
    ? await col("trips")
        .find({ _id: { $in: candidate }, deletedAt: null, status: { $nin: ["cancelled", "aborted"] } }, { projection: { rateAmount: 1, plannedDepartureAt: 1, createdAt: 1 } })
        .toArray()
    : [];
  const ids = trips.map((t) => String(t._id));
  const when = new Map(trips.map((t) => [String(t._id), new Date((t.plannedDepartureAt ?? t.createdAt) as Date).getTime()]));

  const [advances, entries, rate, limits, allAdvances] = await Promise.all([
    ids.length ? col("driver_advances").find({ tripId: { $in: ids }, type: "trip", deletedAt: null, status: { $in: ["requested", "paid"] } }, { projection: { tripId: 1, amount: 1 } }).toArray() : [],
    ids.length
      ? col("finance_entries").find({ tripId: { $in: ids }, kind: "expense", status: "posted", description: { $in: Object.keys(CHARGE_BY_DESCRIPTION) } }, { projection: { tripId: 1, description: 1, total: 1, amount: 1 } }).toArray()
      : [],
    ratesService.lookup({ origin: q.origin, destination: q.destination, customerId: q.customerId }),
    advancesService.limits(),
    col("driver_advances").find({ type: "trip", deletedAt: null, status: "paid" }, { projection: { amount: 1, requestDate: 1 }, sort: { requestDate: -1 }, limit: 200 }).toArray(),
  ]);

  const charges: LaneCharge[] = [];
  const add = (key: LaneCharge["key"], values: { amount: number; at: number }[], source: LaneCharge["source"] = "trips") => {
    const t = typicalAmount(values);
    if (t) charges.push({ key, amount: money(t.amount), min: money(t.min), max: money(t.max), trips: t.count, source });
  };
  const fromCard = (key: "loading" | "unloading" | "freight" | "tripAdvance", v: string | null | undefined) => {
    const n = Number(v ?? 0);
    if (n > 0) charges.push({ key, amount: money(n), min: money(n), max: money(n), trips: 0, source: "rate_card" });
    return n > 0;
  };

  const laneAdvances = advances.map((a) => ({ amount: Number(a.amount), at: when.get(String(a.tripId)) ?? 0 }));
  if (fromCard("tripAdvance", rate?.tripAdvance)) {
    // the rate card's trip advance for this lane is the default
  } else if (laneAdvances.length) add("tripAdvance", laneAdvances);
  else add("tripAdvance", allAdvances.map((a) => ({ amount: Number(a.amount), at: Date.parse(String(a.requestDate)) || 0 })), "all_trips");
  for (const key of ["loading", "unloading", "commission"] as const) {
    if (key !== "commission" && fromCard(key, rate?.[key])) continue;
    add(key, entries.filter((e) => CHARGE_BY_DESCRIPTION[String(e.description)] === key).map((e) => ({ amount: Number(e.total ?? e.amount), at: when.get(String(e.tripId)) ?? 0 })));
  }
  if (!fromCard("freight", rate?.freight)) add("freight", trips.map((t) => ({ amount: Number(t.rateAmount ?? 0), at: when.get(String(t._id)) ?? 0 })));

  let last = 0; // a loop: spreading thousands of values into Math.max overflows the call stack
  for (const t of when.values()) if (t > last) last = t;
  const limit = limits.trip;
  return {
    origin: q.origin,
    destination: q.destination,
    trips: trips.length,
    lastTripAt: last ? new Date(last).toISOString() : null,
    charges,
    advanceLimit: limit ? { min: money(limit.min), max: money(limit.max) } : null,
  };
}
