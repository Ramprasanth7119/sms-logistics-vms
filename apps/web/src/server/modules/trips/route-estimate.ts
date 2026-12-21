import { haversineKm, ROAD_FACTOR, runningLateMinutes } from "@vms/domain";
import { placeOf } from "../reports/toll-estimate";

/**
 * Automatic trip location for trucks without a GPS tracker (POC): the position is worked out from
 * the departure time, a steady average road speed and the straight line between the two places,
 * and named after the towns on the way ("Near Dharmapuri, next Krishnagiri 45 km"). Nobody has to
 * update anything. When a real GPS position exists the same naming is used for it.
 */

type LL = [number, number];

/** Towns on the south-Indian freight corridors the client runs (approximate centres). */
const TOWNS: Record<string, LL> = {
  Chennai: [13.08, 80.27], Poonamallee: [13.05, 80.1], Sriperumbudur: [12.97, 79.95], Kanchipuram: [12.83, 79.7], Arakkonam: [13.08, 79.67],
  Walajapet: [12.92, 79.37], Vellore: [12.92, 79.13], Ambur: [12.79, 78.72], Vaniyambadi: [12.68, 78.62], Krishnagiri: [12.52, 78.21],
  Hosur: [12.74, 77.83], Bangalore: [12.97, 77.59], Dharmapuri: [12.13, 78.16], Thoppur: [11.97, 78.05], Salem: [11.66, 78.15],
  Sankagiri: [11.48, 77.87], Namakkal: [11.22, 78.17], Karur: [10.96, 78.08], Erode: [11.34, 77.72], Perundurai: [11.28, 77.59],
  Tiruppur: [11.11, 77.34], Coimbatore: [11.02, 76.96], Palakkad: [10.78, 76.65], Trichy: [10.8, 78.69], Perambalur: [11.23, 78.88],
  Ulundurpet: [11.67, 79.28], Villupuram: [11.94, 79.49], Tindivanam: [12.24, 79.65], Chengalpattu: [12.69, 79.98], Pondicherry: [11.93, 79.83],
  Dindigul: [10.37, 77.98], Madurai: [9.93, 78.12], Tirunelveli: [8.73, 77.7], Kochi: [9.97, 76.27], Mysore: [12.3, 76.64],
  Tirupati: [13.63, 79.42], Nellore: [14.44, 79.99], Vijayawada: [16.51, 80.65], Hyderabad: [17.39, 78.49], Hubli: [15.36, 75.12],
};

const TOWN_LIST = Object.entries(TOWNS);
const lookup = (name: string | null): LL | null => {
  if (!name) return null;
  const hit = placeOf(name);
  if (hit) return hit;
  const n = name.toLowerCase();
  const town = TOWN_LIST.find(([t]) => n.includes(t.toLowerCase()));
  return town ? town[1] : null;
};
/** Coordinates for a trip stop: its own, else the place its name refers to. */
export function stopPoint(s: { name: string; latitude: number | null; longitude: number | null } | undefined): LL | null {
  if (!s) return null;
  if (s.latitude != null && s.longitude != null) return [s.latitude, s.longitude];
  return lookup(s.name);
}

export interface Journey {
  /** "gps" = from the truck's real position; "estimated" = worked out from time and distance. */
  source: "gps" | "estimated";
  headline: string;
  near: string | null;
  nextTown: string | null;
  nextKm: number | null;
  passed: string[];
  ahead: string[];
  latitude: number;
  longitude: number;
  progressPct: number;
  remainingKm: number;
  totalKm: number;
  /** Only with a GPS position: otherwise the screens show the planned arrival. */
  etaAt: string | null;
  /** Minutes past the planned arrival (0 until it passes, or without a plan). */
  behindMinutes: number;
  averageKph: number | null;
}

const toRad = (d: number) => (d * Math.PI) / 180;
const title = (n: string) => n.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}
/** Where a point sits along a→b (0..1) and how far (km) it lies off that line. */
function along(a: LL, b: LL, p: LL): { t: number; offKm: number } {
  const k = Math.cos(toRad((a[0] + b[0]) / 2));
  const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  const t = ((px - ax) * dx + (py - ay) * dy) / len2;
  const tc = Math.max(0, Math.min(1, t));
  const cp: LL = [a[0] + (b[0] - a[0]) * tc, a[1] + (b[1] - a[1]) * tc];
  return { t, offKm: haversineKm({ lat: p[0], lng: p[1] }, { lat: cp[0], lng: cp[1] }) };
}

export function buildJourney(input: {
  tripId: string;
  origin: LL;
  destination: LL;
  startedAt: Date;
  expectedArrivalAt: Date | null;
  /** Place names as the dispatcher typed them, used so the headline always names somewhere. */
  originName?: string;
  destinationName?: string;
  /** The truck's real position, when it has a tracker. */
  gps?: LL | null;
  /** The arrival already worked out from that position (trip-progress.ts), so every screen shows the same one. */
  measured?: { etaAt: Date; averageKph: number; remainingKm: number } | null;
  now?: Date;
}): Journey | null {
  const now = input.now ?? new Date();
  const { origin: a, destination: b } = input;
  const straight = haversineKm({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] });
  if (straight < 3) return null;
  const totalKm = straight * ROAD_FACTOR;
  // A loaded truck averages 38 to 52 km/h door to door (tolls, traffic, driver rests): steady per trip.
  const averageKph = input.measured?.averageKph ?? Math.round(38 + hash(input.tripId) * 14);
  // Demo time-lapse: JOURNEY_TIME_SCALE=60 plays one hour of driving per minute (default 1 = real time).
  const scale = Math.max(1, Number(process.env.JOURNEY_TIME_SCALE) || 1);
  const hours = (Math.max(0, now.getTime() - input.startedAt.getTime()) / 3_600_000) * scale;

  let t: number;
  let pos: LL;
  if (input.gps) {
    pos = input.gps;
    t = Math.max(0, Math.min(0.99, along(a, b, pos).t));
  } else {
    // Trips that have a plan follow the plan window; others use the typical speed.
    const planH = input.expectedArrivalAt ? ((input.expectedArrivalAt.getTime() - input.startedAt.getTime()) / 3_600_000) * scale : 0;
    const byPlan = planH > 1 ? hours / planH : null;
    t = Math.max(0, Math.min(0.98, byPlan !== null && byPlan <= 1 ? byPlan : (hours * averageKph) / totalKm));
    pos = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  const remainingKm = input.measured ? Math.round(input.measured.remainingKm) : Math.max(0, Math.round(totalKm * (1 - t)));
  const etaAt = input.measured ? input.measured.etaAt : input.gps ? new Date(now.getTime() + ((remainingKm / averageKph) * 3_600_000) / scale) : null;

  // Towns along the way (within 30 km of the line), in driving order.
  const onRoute = TOWN_LIST.map(([name, p]) => ({ name, p, ...along(a, b, p) }))
    .filter((x) => x.offKm <= 30 && x.t > 0.04 && x.t < 0.96 && haversineKm({ lat: x.p[0], lng: x.p[1] }, { lat: a[0], lng: a[1] }) > 15 && haversineKm({ lat: x.p[0], lng: x.p[1] }, { lat: b[0], lng: b[1] }) > 15)
    .sort((x, y) => x.t - y.t);
  const passed = onRoute.filter((x) => x.t <= t).map((x) => x.name);
  const ahead = onRoute.filter((x) => x.t > t).map((x) => x.name);
  const nearest = onRoute.map((x) => ({ ...x, d: haversineKm({ lat: x.p[0], lng: x.p[1] }, { lat: pos[0], lng: pos[1] }) })).sort((x, y) => x.d - y.d)[0];
  const near = nearest && nearest.d <= 25 ? nearest.name : null;
  const next = onRoute.find((x) => x.t > t && x.name !== near);
  const nextKm = next ? Math.max(1, Math.round(haversineKm({ lat: next.p[0], lng: next.p[1] }, { lat: pos[0], lng: pos[1] }) * ROAD_FACTOR)) : null;
  const lastPassed = passed.filter((n) => n !== near).at(-1);
  const dest = input.destinationName ? title(input.destinationName) : "the destination";
  const orig = input.originName ? title(input.originName) : "the pickup";
  const headline =
    t >= 0.95 ? `Reaching ${dest}`
    : near ? `Near ${near}`
    : lastPassed && next ? `Between ${lastPassed} and ${next.name}`
    : next ? `On the way to ${next.name}`
    : t < 0.12 ? `Just left ${orig}`
    : `On the way to ${dest}`;
  const behindMinutes = runningLateMinutes({ status: "running", expectedArrivalAt: input.expectedArrivalAt }, now);
  return {
    source: input.gps ? "gps" : "estimated",
    headline,
    near,
    nextTown: next?.name ?? null,
    nextKm,
    passed: passed.filter((n) => n !== near),
    ahead: ahead.filter((n) => n !== near),
    latitude: Math.round(pos[0] * 1e4) / 1e4,
    longitude: Math.round(pos[1] * 1e4) / 1e4,
    progressPct: Math.round(t * 100),
    remainingKm,
    totalKm: Math.round(totalKm),
    etaAt: etaAt?.toISOString() ?? null,
    behindMinutes,
    averageKph: etaAt ? averageKph : null,
  };
}
