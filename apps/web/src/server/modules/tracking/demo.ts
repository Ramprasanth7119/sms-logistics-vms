import "server-only";
import { type TrackingDemoScenario, type TrackingDemoStatus } from "@vms/contracts";
import { bearingDeg, haversineKm, type LatLng, type NormalizedPosition } from "@vms/domain";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col, type Doc, tx } from "@/server/core/mongo";
import { alertsService } from "@/server/modules/alerts/alerts.service";
import { devicesService } from "@/server/modules/fleet/devices.service";
import { geofencesService } from "./geofences.service";
import { gpsService } from "./gps.service";
import { checkConnectivity } from "./jobs";
import { telemetryProcessor } from "./telemetry.service";

/**
 * Demo simulation for Live tracking and Geofencing. Seven existing vehicles get a demo GPS device
 * ("DEMO-SIM-n", provider mockgps) and their positions go through the real pipeline
 * (telemetryProcessor: vehicle state → geofence engine → alerts), so every enter / exit /
 * restricted-entry event and alert is computed by the application, not written by hand.
 * Connectivity (online / stale / offline) comes from the existing rule (checkConnectivity).
 *
 * Safety: only vehicles without a real tracker are used, and only vehicles whose open trip has no
 * stop coordinates (so the trip engine cannot move a real trip). No fuel level or odometer is sent
 * (no refill records, no odometer changes). Seeding again replaces the demo positions instead of
 * adding to them; "clear" removes every record the demo created.
 *
 * Movement while "on" is advanced by requests the tracking page already makes (throttled), so
 * there is no background timer: nothing moves while nobody is looking, and "off" stops it.
 */

const DEMO_PREFIX = "DEMO-SIM-";
const DEMO_NOTE = "Demo simulation: approximate location for demonstration, not surveyed. Removed with the demo.";
const ACCOUNT_NAME = "Demo simulation";
const STEP_EVERY_MS = 10_000;
/**
 * Work per request while loading. API requests on Vercel stop at 60 s (maxDuration), and loading
 * all seven histories takes minutes on a remote database, so loading goes in resumable stages and
 * the page asks again until it is done; a request cut off midway is simply continued.
 */
const LOAD_BUDGET_MS = 15_000;
/** The last stage (connectivity, acknowledgement) needs this much of the budget left, else it is the next request's. */
const FINISH_NEEDS_MS = 10_000;
/** Positions per pipeline call while loading (each call is one short transaction). */
const LOAD_BATCH = 4;
/** Alert types the demo's positions can raise (the ones removed with it). */
const DEMO_ALERT_TYPES = ["geofence_entry", "geofence_exit", "geofence_dwell", "gps_offline", "gps_stale", "overspeed", "route_deviation"];

type Path = LatLng[];
const p = (lat: number, lng: number): LatLng => ({ lat, lng });

// Approximate places around the MRF lanes (Tiruchirappalli, Perambalur road, Salem, Namakkal).
const PLANT = p(10.7735, 78.781);
const SALEM_FDC = p(11.654, 78.158);
const FENCES = {
  plant: { name: "MRF Tiruchirappalli plant (demo)", kind: "depot" as const, shape: "circle" as const, center: PLANT, radiusM: 900, dwellMinutes: 45 },
  salem: { name: "Salem FDC (demo)", kind: "delivery" as const, shape: "circle" as const, center: SALEM_FDC, radiusM: 600 },
  restricted: {
    name: "Trichy city no-entry zone (demo)",
    kind: "restricted" as const,
    shape: "polygon" as const,
    restricted: true,
    polygon: [
      [78.687, 10.828],
      [78.699, 10.828],
      [78.699, 10.836],
      [78.687, 10.836],
    ] as [number, number][],
  },
};
type FenceKey = keyof typeof FENCES;

/** Trichy → Perambalur (NH38). */
const NH38: Path = [p(10.837, 78.7), p(10.88, 78.718), p(10.923, 78.739), p(10.98, 78.77), p(11.042, 78.801), p(11.1, 78.84), p(11.234, 78.88)];
/** Plant gate road: from the plant to the Trichy side. */
const PLANT_ROAD: Path = [PLANT, p(10.78, 78.772), p(10.79, 78.755), p(10.805, 78.73)];
/** Into the city centre (the no-entry zone). */
const CITY_ROAD: Path = [p(10.805, 78.73), p(10.82, 78.715), p(10.832, 78.693)];
const NAMAKKAL_ROAD: Path = [p(11.0, 78.3), p(11.15, 78.22), p(11.22, 78.17)];
const SALEM_ROAD: Path = [p(11.6, 78.25), p(11.63, 78.2), SALEM_FDC];

const MIN = 60_000;

// ── path helpers ──
const lengthKm = (path: Path) => path.slice(1).reduce((s, q, i) => s + haversineKm(path[i]!, q), 0);
function along(path: Path, km: number): { at: LatLng; heading: number } {
  let left = Math.max(0, km);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const seg = haversineKm(a, b);
    if (left <= seg || i === path.length - 1) {
      const f = seg ? Math.min(1, left / seg) : 1;
      return { at: p(a.lat + (b.lat - a.lat) * f, a.lng + (b.lng - a.lng) * f), heading: bearingDeg(a, b) };
    }
    left -= seg;
  }
  return { at: path[path.length - 1]!, heading: 0 };
}
/** Back and forth along the path: the position after driving `km`. */
function pingPong(path: Path, km: number): { at: LatLng; heading: number } {
  const total = lengthKm(path);
  const d = km % (2 * total);
  if (d <= total) return along(path, d);
  const back = along(path, 2 * total - d);
  return { at: back.at, heading: (back.heading + 180) % 360 };
}

type Point = Omit<NormalizedPosition, "deviceIdentifier" | "timestamp"> & { t: number };
const fix = (n: number) => Math.round(n * 1e6) / 1e6;
const point = (t: number, at: LatLng, speedKph: number, heading: number, ignition: boolean): Point => ({
  t,
  latitude: fix(at.lat),
  longitude: fix(at.lng),
  speedKph,
  heading: Math.round(heading),
  ignition,
  odometerKm: null,
  fuelLevelPct: null,
  event: null,
});
/** Drive the path once from `from`, one point every `everyS`; returns the points and the arrival time. */
function drive(path: Path, from: number, speedKph: number, everyS: number): { points: Point[]; arrivedAt: number } {
  const total = lengthKm(path);
  const points: Point[] = [];
  for (let t = from; ; t += everyS * 1000) {
    const km = (speedKph * (t - from)) / 3_600_000;
    const at = along(path, Math.min(km, total));
    const speed = speedKph + Math.round(Math.sin(t / 97_000) * 4);
    if (km >= total) return { points: [...points, point(t, at.at, 0, at.heading, true)], arrivedAt: t };
    points.push(point(t, at.at, speed, at.heading, true));
  }
}
function park(at: LatLng, from: number, to: number, everyS: number, ignition: boolean, heading = 0): Point[] {
  const out: Point[] = [];
  for (let t = from; t <= to; t += everyS * 1000) out.push(point(t, at, 0, heading, ignition));
  // the last report is at the end of the window (online / stale / offline depend on it)
  if (to >= from && (out.length === 0 || out[out.length - 1]!.t < to)) out.push(point(to, at, 0, heading, ignition));
  return out;
}

/** Simulated movement for the vehicles that keep driving while the demo is on. */
const MOVERS: Partial<Record<TrackingDemoScenario, { path: Path; speedKph: number }>> = {
  moving: { path: NH38, speedKph: 48 },
  exited: { path: PLANT_ROAD, speedKph: 26 },
};
/** Vehicles standing still that keep reporting while the demo is on (position, engine). */
const HEARTBEAT: Partial<Record<TrackingDemoScenario, boolean>> = { stationary: true, inside: false, restricted: true };

interface DemoVehicle {
  vehicleId: string;
  /** Null until the device is installed (while loading). */
  deviceId: string | null;
  identifier: string;
  scenario: TrackingDemoScenario;
  /** Movers: the time their (virtual) drive started; shifted by pauses. */
  anchorAt?: number;
  /** Standing vehicles: where they stand. */
  at?: LatLng;
}
interface DemoDoc extends Doc {
  _id: string;
  on: boolean;
  accountId: string;
  vehicles: DemoVehicle[];
  geofenceIds: Partial<Record<FenceKey, string>>;
  seededAt: Date;
  since: Date;
  pausedAt: Date | null;
  lastStepAt: Date | null;
  notes: string[];
  /** The "now" the histories are planned from. */
  planNow: number;
  /** Loading: "devices" then "positions" (next vehicle in loadingNext); null when ready. */
  stage: "devices" | "positions" | null;
  loadingNext: number;
  /** Positions of vehicle loadingNext already fed. */
  loadingPoint?: number;
}

/** The scenario plan, relative to `now`: each vehicle's history and the state the simulation continues from. */
function plan(scenario: TrackingDemoScenario, now: number): { points: Point[]; anchorAt?: number; at?: LatLng } {
  switch (scenario) {
    case "moving": {
      // 40 minutes up NH38 from Trichy; keeps going while the demo is on.
      const anchorAt = now - 40 * MIN;
      const points: Point[] = [];
      for (let t = anchorAt; t <= now - 30_000; t += 120_000) {
        const s = pingPong(NH38, (48 * (t - anchorAt)) / 3_600_000);
        points.push(point(t, s.at, 48 + Math.round(Math.sin(t / 97_000) * 4), s.heading, true));
      }
      return { points, anchorAt };
    }
    case "stationary": {
      // Drove up NH38, standing at a roadside stop near Perambalur for 35 minutes, engine on.
      const stop = NH38[5]!;
      const d = drive([NH38[3]!, NH38[4]!, stop], now - 55 * MIN, 45, 120);
      return { points: [...d.points, ...park(stop, d.arrivedAt + 3 * MIN, now - MIN, 600, true)], at: stop };
    }
    case "inside": {
      // Came to the plant about 80 minutes ago and is waiting inside (engine off): longer than the plant's 45-minute dwell time.
      const road = [...PLANT_ROAD].reverse();
      const d = drive(road, now - 100 * MIN, 30, 120);
      const spot = p(PLANT.lat + 0.0006, PLANT.lng - 0.001);
      return { points: [...d.points, ...park(spot, d.arrivedAt + 5 * MIN, now - 2 * MIN, 600, false)], at: spot };
    }
    case "exited": {
      // Loaded at the plant, left it 18 minutes ago towards Trichy; keeps driving while the demo is on.
      const road = [...PLANT_ROAD].reverse();
      const arrive = drive(road, now - 130 * MIN, 30, 120);
      const depart = now - 18 * MIN;
      const points = [...arrive.points, ...park(PLANT, arrive.arrivedAt + 5 * MIN, depart - MIN, 900, false)];
      for (let t = depart; t <= now - 30_000; t += 60_000) {
        const s = pingPong(PLANT_ROAD, (26 * (t - depart)) / 3_600_000);
        points.push(point(t, s.at, 26, s.heading, true));
      }
      return { points, anchorAt: depart };
    }
    case "restricted": {
      // Drove into the city centre no-entry zone 15 minutes ago and is standing there, engine on.
      const d = drive(CITY_ROAD, now - 30 * MIN, 25, 60);
      const end = CITY_ROAD[CITY_ROAD.length - 1]!;
      return { points: [...d.points, ...park(end, d.arrivedAt + 3 * MIN, now - MIN, 300, true)], at: end };
    }
    case "offline": {
      // Last report three hours ago near Namakkal; nothing since.
      const d = drive(NAMAKKAL_ROAD, now - 230 * MIN, 45, 300);
      return { points: [...d.points, ...park(NAMAKKAL_ROAD[2]!, d.arrivedAt + 2 * MIN, now - 180 * MIN, 600, false)] };
    }
    case "completed": {
      // Delivered at Salem FDC, parked inside it (engine off); the tracker last reported 25 minutes ago.
      const d = drive(SALEM_ROAD, now - 100 * MIN, 30, 120);
      return { points: [...d.points, ...park(SALEM_FDC, d.arrivedAt + 5 * MIN, now - 25 * MIN, 900, false)] };
    }
    default:
      throw new Error(`Unknown demo scenario ${String(scenario)}`);
  }
}

class TrackingDemoService {
  private doc(): Promise<DemoDoc | null> {
    return col("tracking_demo").findOne({}) as Promise<DemoDoc | null>;
  }

  async status(): Promise<TrackingDemoStatus> {
    const d = await this.doc();
    if (!d) return { present: false, on: false, loading: null, seededAt: null, lastStepAt: null, vehicles: [], geofences: [], notes: [] };
    const [vehicles, fences] = await Promise.all([
      col("vehicles").find({ _id: { $in: d.vehicles.map((v) => v.vehicleId) } }, { projection: { registrationNumber: 1 } }).toArray(),
      col("geofences").find({ _id: { $in: Object.values(d.geofenceIds) }, deletedAt: null }, { projection: { name: 1 } }).toArray(),
    ]);
    const reg = new Map(vehicles.map((v) => [String(v._id), String(v.registrationNumber)]));
    const total = d.vehicles.length * 2;
    const done = d.vehicles.filter((v) => v.deviceId).length + (d.stage === "positions" ? d.loadingNext : 0);
    return {
      present: true,
      on: d.on,
      loading: d.stage ? { done, total } : null,
      seededAt: d.seededAt.toISOString(),
      lastStepAt: d.lastStepAt?.toISOString() ?? null,
      vehicles: d.vehicles.map((v) => ({ vehicleId: v.vehicleId, registrationNumber: reg.get(v.vehicleId) ?? "—", scenario: v.scenario })),
      geofences: fences.map((f) => ({ id: String(f._id), name: String(f.name) })),
      notes: d.notes ?? [],
    };
  }

  async act(actor: AuthContext, action: "seed" | "start" | "stop" | "clear"): Promise<TrackingDemoStatus> {
    if (actor.scope !== "tenant") throw Errors.forbidden("Only organization-wide users can run the demo simulation.");
    if (action === "seed") await this.seed(actor);
    else if (action === "clear") await this.clear(actor);
    else {
      const d = await this.doc();
      if (!d) throw Errors.conflict("Load the demo first.");
      if (d.stage) throw Errors.conflict("The demo is still loading.");
      const now = new Date();
      if (action === "start" && !d.on) {
        // Movers continue from where they stopped: shift their drive by the time they were paused.
        const paused = d.pausedAt ? now.getTime() - d.pausedAt.getTime() : 0;
        const vehicles = d.vehicles.map((v) => (v.anchorAt ? { ...v, anchorAt: v.anchorAt + paused } : v));
        await tx(() => col("tracking_demo").updateOne({ _id: d._id }, { $set: { on: true, pausedAt: null, vehicles, lastStepAt: now } }));
      } else if (action === "stop" && d.on) {
        await tx(() => col("tracking_demo").updateOne({ _id: d._id }, { $set: { on: false, pausedAt: now } }));
      }
    }
    return this.status();
  }

  /**
   * Advance the simulation to now (called by the tracking page's requests). At most once every
   * STEP_EVERY_MS: the claim on lastStepAt is atomic, so concurrent viewers do not double-step.
   */
  async stepIfDue(): Promise<void> {
    const now = new Date();
    const claimed = (await tx(() =>
      col("tracking_demo").findOneAndUpdate(
        { on: true, $or: [{ lastStepAt: null }, { lastStepAt: { $lt: new Date(now.getTime() - STEP_EVERY_MS) } }] },
        { $set: { lastStepAt: now } },
        { returnDocument: "before" },
      ),
    )) as DemoDoc | null;
    if (!claimed) return;
    const from = Math.max((claimed.lastStepAt ?? now).getTime(), now.getTime() - 20 * MIN);
    const positions: NormalizedPosition[] = [];
    for (const v of claimed.vehicles) {
      const mover = MOVERS[v.scenario];
      if (mover && v.anchorAt) {
        // a point every 30 s since the last step, and one for now
        const times: number[] = [];
        for (let t = from + 30_000; t < now.getTime() - 5_000; t += 30_000) times.push(t);
        times.push(now.getTime());
        for (const t of times) {
          const s = pingPong(mover.path, (mover.speedKph * (t - v.anchorAt)) / 3_600_000);
          positions.push({ ...point(t, s.at, mover.speedKph, s.heading, true), deviceIdentifier: v.identifier, timestamp: new Date(t) });
        }
      } else if (v.scenario in HEARTBEAT && v.at && now.getTime() - from >= 2 * MIN) {
        positions.push({ ...point(now.getTime(), v.at, 0, 0, HEARTBEAT[v.scenario]!), deviceIdentifier: v.identifier, timestamp: now });
      }
    }
    if (positions.length) await this.feed(claimed.tenantId as string, claimed.accountId, positions);
  }

  private async feed(tenantId: string, accountId: string, positions: NormalizedPosition[]): Promise<void> {
    await telemetryProcessor.process({
      tenantId,
      accountId,
      provider: "mockgps",
      receivedAt: new Date().toISOString(),
      positions: positions.map((x) => ({ ...x, timestamp: x.timestamp.toISOString() })),
    });
  }

  /**
   * Load (or reload) the demo in resumable stages within LOAD_BUDGET_MS; status().loading says
   * whether to call again. A "seed" while a load is under way continues it.
   */
  private async seed(actor: AuthContext): Promise<void> {
    const started = Date.now();
    const left = () => LOAD_BUDGET_MS - (Date.now() - started);
    let d = await this.doc();
    if (!d || !d.stage) {
      await this.setup(actor, d);
      d = (await this.doc())!;
    }
    // 1. a demo GPS device on each vehicle (through the device service)
    if (d.stage === "devices") {
      for (const [i, v] of d.vehicles.entries()) {
        if (v.deviceId) continue;
        if (left() <= 0) return;
        const deviceId = await this.ensureDevice(actor, v.identifier, v.vehicleId);
        await tx(() => col("tracking_demo").updateOne({ _id: d!._id }, { $set: { [`vehicles.${i}.deviceId`]: deviceId } }));
      }
      await tx(() => col("tracking_demo").updateOne({ _id: d!._id }, { $set: { stage: "positions", loadingNext: 0 } }));
      d = (await this.doc())!;
    }
    // 2. positions through the real pipeline, one vehicle after another, oldest first. Points stored
    //    by a request that was cut off are recognised as duplicates when the vehicle is fed again.
    for (let i = d.loadingNext; i < d.vehicles.length; i++) {
      const v = d.vehicles[i]!;
      const pts = plan(v.scenario, d.planNow).points.map(({ t, ...x }) => ({ ...x, deviceIdentifier: v.identifier, timestamp: new Date(t) }));
      for (let k = i === d.loadingNext ? (d.loadingPoint ?? 0) : 0; k < pts.length; k += LOAD_BATCH) {
        if (left() <= 0) return;
        await this.feed(actor.tenantId!, d.accountId, pts.slice(k, k + LOAD_BATCH));
        await tx(() => col("tracking_demo").updateOne({ _id: d!._id }, { $set: { loadingNext: i, loadingPoint: k + LOAD_BATCH } }));
      }
      await tx(() => col("tracking_demo").updateOne({ _id: d!._id }, { $set: { loadingNext: i + 1, loadingPoint: 0 } }));
    }
    if (left() < FINISH_NEEDS_MS) return;
    await this.finish(actor, d);
  }

  /** Start a new load: clear the previous demo's positions, set up the account, geofences and vehicles. */
  private async setup(actor: AuthContext, existing: DemoDoc | null): Promise<void> {
    const notes: string[] = [];
    // Off while loading: a simulation step taken now (any viewer's request) would post current
    // positions before the history, and the engine would then treat the history as late.
    if (existing) {
      await tx(() => col("tracking_demo").updateOne({ _id: existing._id }, { $set: { on: false } }));
      await this.purge(existing);
    }
    // GPS account the positions are booked to (its token is never used: positions do not come from outside).
    const accounts = await gpsService.listAccounts();
    const accountId = accounts.find((a) => a.name === ACCOUNT_NAME && a.provider === "mockgps")?.id ?? (await gpsService.createAccount(actor, { provider: "mockgps", name: ACCOUNT_NAME })).id;
    // Geofences: reuse the demo ones by name, else create them through the geofence service.
    const geofenceIds: Partial<Record<FenceKey, string>> = {};
    for (const key of Object.keys(FENCES) as FenceKey[]) {
      const f = FENCES[key];
      const found = await col("geofences").findOne({ name: f.name, deletedAt: null }, { projection: { _id: 1 } });
      geofenceIds[key] = found ? String(found._id) : (await geofencesService.create(actor, { ...f, vendorId: null, notes: DEMO_NOTE })).id;
    }
    const planNow = Date.now();
    const vehicles: DemoVehicle[] = (await this.pickVehicles(existing, notes)).map((v, i) => {
      const pl = plan(v.scenario, planNow);
      return { vehicleId: v.vehicleId, deviceId: null, identifier: `${DEMO_PREFIX}${i + 1}`, scenario: v.scenario, ...(pl.anchorAt ? { anchorAt: pl.anchorAt } : {}), ...(pl.at ? { at: pl.at } : {}) };
    });
    const since = existing?.since ?? new Date();
    await tx(() =>
      col("tracking_demo").updateOne(
        { _id: actor.tenantId! },
        { $set: { accountId, vehicles, geofenceIds, seededAt: new Date(), since, planNow, stage: "devices", loadingNext: 0, loadingPoint: 0, on: false, pausedAt: null, lastStepAt: null, notes } },
        { upsert: true },
      ),
    );
  }

  /** Histories in place: connectivity by the existing rule, one alert acknowledged, movement on. */
  private async finish(actor: AuthContext, d: DemoDoc): Promise<void> {
    // In the simulated timeline each position arrived when it was taken, and the timeline ends now
    // (loading may have taken minutes); then the existing rule decides online / stale / offline.
    const lag = Date.now() - d.planNow;
    await tx(async () => {
      for (const v of d.vehicles) {
        const s = await col("vehicle_states").findOne({ _id: v.vehicleId, deviceId: v.deviceId }, { projection: { lastAt: 1 } });
        if (s) await col("vehicle_states").updateOne({ _id: v.vehicleId }, { $set: { receivedAt: new Date((s.lastAt as Date).getTime() + lag) } });
      }
    });
    await checkConnectivity("live");
    // One alert acknowledged (dwell at the plant), the restricted-zone alert left open.
    const dwell = await col("alerts").findOne({ type: "geofence_dwell", status: "open", vehicleId: d.vehicles.find((v) => v.scenario === "inside")?.vehicleId ?? "-" });
    if (dwell) await alertsService.act(actor, String(dwell._id), "acknowledge", { note: "Demo: seen by the office" });
    // movement on, continuing from the planned "now"
    await tx(() => col("tracking_demo").updateOne({ _id: d._id }, { $set: { stage: null, on: true, lastStepAt: new Date(d.planNow) } }));
  }

  /** Seven distinct vehicles: open trips (without stop coordinates) for the moving ones, a completed trip for the last. */
  private async pickVehicles(existing: DemoDoc | null, notes: string[]): Promise<{ vehicleId: string; scenario: TrackingDemoScenario }[]> {
    const vehicles = await col("vehicles")
      .find({ deletedAt: null, lifecycleStatus: { $ne: "archived" } }, { projection: { _id: 1, vendorId: 1, registrationNumber: 1 }, sort: { registrationNumber: 1 } })
      .toArray();
    const demoDevices = new Set(
      (await col("devices").find({ provider: "mockgps", identifier: { $regex: `^${DEMO_PREFIX}` } }, { projection: { _id: 1 } }).toArray()).map((x) => String(x._id)),
    );
    // vehicles with a real tracker (installed device or a GPS state that is not the demo's) are left alone
    const realDevices = await col("device_assignments").find({ endsAt: null, deviceKind: "gps" }, { projection: { vehicleId: 1, deviceId: 1 } }).toArray();
    const realStates = await col("vehicle_states").find({}, { projection: { _id: 1, deviceId: 1 } }).toArray();
    const busy = new Set([
      ...realDevices.filter((a) => !demoDevices.has(String(a.deviceId))).map((a) => String(a.vehicleId)),
      ...realStates.filter((s) => !demoDevices.has(String(s.deviceId))).map((s) => String(s._id)),
    ]);
    const vendors = await col("vendors").find({}, { projection: { name: 1 } }).toArray();
    const mrf = new Set(vendors.filter((v) => /\bMRF\b/i.test(String(v.name))).map((v) => String(v._id)));
    const eligible = vehicles.filter((v) => !busy.has(String(v._id))).sort((a, b) => Number(mrf.has(String(b.vendorId))) - Number(mrf.has(String(a.vendorId))));

    const open = await col("trips").find({ deletedAt: null, status: { $in: ["dispatched", "running", "arrived", "on_hold"] }, vehicleId: { $in: eligible.map((v) => String(v._id)) } }, { projection: { vehicleId: 1, status: 1 } }).toArray();
    const located = new Set(
      (await col("trip_stops").find({ tripId: { $in: open.map((t) => String(t._id)) }, latitude: { $ne: null } }, { projection: { tripId: 1 } }).toArray()).map((s) => String(s.tripId)),
    );
    const running = new Set(open.filter((t) => t.status === "running" && !located.has(String(t._id))).map((t) => String(t.vehicleId)));
    const underway = new Set(open.map((t) => String(t.vehicleId)));
    // a trip with stop coordinates could be moved by the trip engine: those vehicles are skipped entirely
    const unsafe = new Set(open.filter((t) => located.has(String(t._id))).map((t) => String(t.vehicleId)));
    const completed = new Set(
      (await col("trips").find({ deletedAt: null, status: "completed", vehicleId: { $in: eligible.map((v) => String(v._id)) } }, { projection: { vehicleId: 1 } }).toArray()).map((t) => String(t.vehicleId)),
    );
    const ids = eligible.map((v) => String(v._id)).filter((id) => !unsafe.has(id));

    const taken = new Set<string>();
    const pick = (ok: (id: string) => boolean) => {
      const id = ids.find((x) => !taken.has(x) && ok(x)) ?? ids.find((x) => !taken.has(x) && !underway.has(x)) ?? ids.find((x) => !taken.has(x));
      if (id) taken.add(id);
      return id;
    };
    // keep the vehicles of the previous seed when they are still usable
    const before = new Map(existing?.vehicles.filter((v) => ids.includes(v.vehicleId)).map((v) => [v.scenario, v.vehicleId]) ?? []);
    for (const id of before.values()) taken.add(id);
    const want: [TrackingDemoScenario, (id: string) => boolean][] = [
      ["moving", (id) => running.has(id)],
      ["exited", (id) => running.has(id)],
      ["restricted", (id) => running.has(id)],
      ["completed", (id) => completed.has(id) && !underway.has(id)],
      ["stationary", (id) => !underway.has(id)],
      ["inside", (id) => !underway.has(id)],
      ["offline", (id) => !underway.has(id)],
    ];
    const out: { vehicleId: string; scenario: TrackingDemoScenario }[] = [];
    for (const [scenario, ok] of want) {
      const id = before.get(scenario) ?? pick(ok);
      if (id) out.push({ vehicleId: id, scenario });
      else notes.push(`No vehicle left for "${scenario}"`);
    }
    if (busy.size) notes.push(`${busy.size} vehicle(s) with a real GPS tracker were left out.`);
    if (unsafe.size) notes.push(`${unsafe.size} vehicle(s) on a trip with mapped stops were left out (the trip engine would act on them).`);
    return out;
  }

  /** The demo device for this slot, installed on the vehicle (created or moved through the device service). */
  private async ensureDevice(actor: AuthContext, identifier: string, vehicleId: string): Promise<string> {
    let device = await col("devices").findOne({ provider: "mockgps", identifier, deletedAt: null }, { projection: { _id: 1 } });
    if (!device) {
      const created = await devicesService.create(actor, { kind: "gps", provider: "mockgps", identifier, model: "Demo simulation", notes: DEMO_NOTE });
      device = { _id: created.id };
    }
    const id = String(device._id);
    const open = await col("device_assignments").findOne({ deviceId: id, endsAt: null }, { projection: { vehicleId: 1 } });
    if (open && String(open.vehicleId) === vehicleId) return id;
    if (open) await devicesService.remove(actor, id, { reason: "Demo simulation: moved to another vehicle" });
    await devicesService.install(actor, id, vehicleId, "Demo simulation");
    return id;
  }

  /** Remove the demo's GPS records (positions, states, events, alerts), keeping its set-up. */
  private async purge(d: DemoDoc): Promise<void> {
    const vehicleIds = d.vehicles.map((v) => v.vehicleId);
    const deviceIds = d.vehicles.map((v) => v.deviceId).filter((x): x is string => !!x);
    const fenceIds = Object.values(d.geofenceIds);
    await tx(async () => {
      await col("telemetry_points").deleteMany({ deviceId: { $in: deviceIds } });
      await col("vehicle_states").deleteMany({ _id: { $in: vehicleIds }, deviceId: { $in: deviceIds } });
      await col("geofence_events").deleteMany({ $or: [{ geofenceId: { $in: fenceIds } }, { vehicleId: { $in: vehicleIds }, createdAt: { $gte: d.since } }] });
      const alerts = await col("alerts").find({ vehicleId: { $in: vehicleIds }, type: { $in: DEMO_ALERT_TYPES }, createdAt: { $gte: d.since } }, { projection: { _id: 1 } }).toArray();
      const alertIds = alerts.map((a) => String(a._id));
      if (alertIds.length) {
        await col("notification_deliveries").deleteMany({ alertId: { $in: alertIds } });
        await col("alerts").deleteMany({ _id: { $in: alertIds } });
      }
    });
  }

  private async clear(actor: AuthContext): Promise<void> {
    const d = await this.doc();
    if (!d) return;
    // off first, so no viewer's request steps the demo while it is being removed
    await tx(() => col("tracking_demo").updateOne({ _id: d._id }, { $set: { on: false } }));
    await this.purge(d);
    for (const v of d.vehicles) {
      if (!v.deviceId) continue;
      const deviceId = v.deviceId;
      const open = await col("device_assignments").findOne({ deviceId, endsAt: null }, { projection: { _id: 1 } });
      if (open) await devicesService.remove(actor, deviceId, { reason: "Demo simulation removed" });
      // the device service uninstalls; the demo's own devices are then deleted (soft, audited)
      await tx(async () => {
        const res = await col("devices").updateOne({ _id: deviceId, deletedAt: null }, { $set: { deletedAt: new Date(), updatedBy: actor.userId } });
        if (res.modifiedCount) await auditService.record({ action: "device.deleted", entityType: "device", entityId: deviceId, after: { identifier: v.identifier, reason: "Demo simulation removed" } });
      });
    }
    for (const id of Object.values(d.geofenceIds)) {
      const f = await col("geofences").findOne({ _id: id, deletedAt: null }, { projection: { _id: 1 } });
      if (f) await geofencesService.remove(actor, id);
    }
    await tx(async () => {
      // anything a step that was already running wrote after the purge
      const deviceIds = d.vehicles.map((v) => v.deviceId).filter((x): x is string => !!x);
      await col("telemetry_points").deleteMany({ deviceId: { $in: deviceIds } });
      await col("vehicle_states").deleteMany({ deviceId: { $in: deviceIds } });
      const account = await col("gps_accounts").findOne({ _id: d.accountId, name: ACCOUNT_NAME }, { projection: { _id: 1 } });
      if (account) {
        await col("gps_accounts").deleteOne({ _id: d.accountId });
        await auditService.record({ action: "gps_account.deleted", entityType: "gps_account", entityId: d.accountId, after: { name: ACCOUNT_NAME, reason: "Demo simulation removed" } });
      }
      await col("tracking_demo").deleteOne({ _id: d._id });
    });
  }

  /** Vehicles whose current position comes from the demo (marked "Simulated" on the map). */
  async simulatedVehicleIds(): Promise<Set<string>> {
    const d = await this.doc();
    return new Set(d?.vehicles.map((v) => v.vehicleId) ?? []);
  }
}

export const trackingDemoService = new TrackingDemoService();
