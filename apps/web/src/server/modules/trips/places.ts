import "server-only";
import type { TripPlace } from "@vms/contracts";
import { placeList, type StopCount } from "@vms/domain";
import { col } from "../../core/mongo";
import { scopeKey, TtlCache } from "../auth/cache";

/** Kept 60 s per scope: every create-trip dialog asks (through lane costs), and places change rarely. */
const placesCache = new TtlCache<TripPlace[]>("trip-places", 60_000, 2_000);

/**
 * Places for the trip form, taken from what the office already uses: the pickup and drop names on
 * recorded trips (imported from the sheets as written), customer sites, geofences and the rate card.
 * Plant codes come from the bookings' "Plant / billing: MRF AKM" note. Nothing is invented.
 */
export async function tripPlaces(): Promise<TripPlace[]> {
  const key = scopeKey();
  const hit = placesCache.get(key);
  if (hit) return hit;
  const places = await loadPlaces();
  placesCache.set(key, places);
  return places;
}

async function loadPlaces(): Promise<TripPlace[]> {
  const [stops, billed, sites, fences, rates] = await Promise.all([
    col("trip_stops").aggregate<{ _id: { name: string; kind: string }; n: number }>([
      { $match: { kind: { $in: ["pickup", "drop"] } } },
      { $group: { _id: { name: "$name", kind: "$kind" }, n: { $sum: 1 } } },
    ]),
    col("trips")
      .find({ deletedAt: null, notes: { $regex: "Plant / billing: MRF [A-Z]+" } }, { projection: { notes: 1 } })
      .toArray()
      .then(async (trips) => {
        const code = new Map(trips.map((t) => [String(t._id), /Plant \/ billing: MRF ([A-Z]+)/.exec(String(t.notes))?.[1] ?? ""]));
        if (!code.size) return [];
        const pickups = await col("trip_stops").find({ tripId: { $in: [...code.keys()] }, kind: "pickup" }, { projection: { tripId: 1, name: 1 } }).toArray();
        return pickups.map((p) => ({ code: code.get(String(p.tripId))!, pickup: String(p.name) })).filter((x) => x.code);
      }),
    col("customer_sites").find({ deletedAt: null }, { projection: { name: 1 } }).toArray(),
    col("geofences").find({ deletedAt: null, status: "active" }, { projection: { name: 1 } }).toArray(),
    col("lane_rates").find({ deletedAt: null }, { projection: { origin: 1, destination: 1 } }).toArray(),
  ]);
  const counts: StopCount[] = stops.map((s) => ({ name: s._id.name, kind: s._id.kind as "pickup" | "drop", n: s.n }));
  return placeList(counts, billed, {
    sites: sites.map((s) => ({ ref: `site:${String(s._id)}`, name: String(s.name) })),
    fences: fences.map((g) => ({ ref: `fence:${String(g._id)}`, name: String(g.name) })),
    rateNames: rates.flatMap((r) => [String(r.origin ?? ""), String(r.destination ?? "")]).filter(Boolean),
  });
}
