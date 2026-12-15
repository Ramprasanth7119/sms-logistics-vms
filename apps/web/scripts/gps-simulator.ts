// Ported from apps/api/src/cli/gps-simulator.ts; the API now runs inside the web app. Run: npx tsx apps/web/scripts/gps-simulator.ts
/**
 * Demo GPS simulator: behaves like an external provider. It reads the fleet and active trips
 * through the public API (as a signed-in user) and posts positions to the provider webhook, so
 * the full pipeline runs: adapter → validation → vehicle state → geofences → trip engine → live map.
 *
 *   npm run gps:simulate --workspace @vms/api
 *
 * Environment: API_URL (default http://localhost:3000/api/v1), SIMULATOR_GPS_TOKEN,
 * SIMULATOR_EMAIL (default admin@demo.smslogistics.in), SEED_PASSWORD (required: that account's password), SIMULATOR_INTERVAL_SECONDS (10),
 * SIMULATOR_SPEEDUP (1: real time; 10 makes trucks ten times faster for a quick demo).
 */
import { alongPath, bearingDeg, haversineKm, type LatLng } from "@vms/domain";

const API = (process.env.API_URL ?? "http://localhost:3000/api/v1").replace(/\/$/, "");
const TOKEN = process.env.SIMULATOR_GPS_TOKEN ?? "vms-dev-simulator-token";
const EMAIL = process.env.SIMULATOR_EMAIL ?? "admin@demo.smslogistics.in";
const PASSWORD = process.env.SEED_PASSWORD ?? "";
if (!PASSWORD) {
  console.error("Set SEED_PASSWORD to the password of SIMULATOR_EMAIL.");
  process.exit(1);
}
const INTERVAL_S = Number(process.env.SIMULATOR_INTERVAL_SECONDS ?? 10);
const SPEEDUP = Number(process.env.SIMULATOR_SPEEDUP ?? 1);
const HEARTBEAT_S = 120;

interface Device {
  identifier: string;
  vehicle: { id: string; registrationNumber: string } | null;
}
interface Live {
  vehicleId: string;
  latitude: number;
  longitude: number;
  fuelLevelPct: number | null;
  odometerKm: string | null;
}
interface TripItem {
  id: string;
  status: string;
  heldFromStatus: string | null;
  vehicle: { id: string } | null;
  origin: { latitude: number | null; longitude: number | null };
  destination: { latitude: number | null; longitude: number | null };
}

interface Sim {
  identifier: string;
  vehicleId: string;
  reg: string;
  at: LatLng;
  heading: number;
  odometer: number;
  fuel: number;
  lastSent: number;
  /** Goes quiet (stale/offline scenario). */
  silent: boolean;
  /** Seconds left of an overspeed burst. */
  overspeed: number;
}

let accessToken = "";

async function login(): Promise<void> {
  const res = await fetch(`${API}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-requested-with": "vms" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const body = (await res.json()) as { status?: string; accessToken?: string };
  if (!res.ok || !body.accessToken) throw new Error(`Sign-in as ${EMAIL} failed (${res.status}). Check SEED_PASSWORD and MFA settings.`);
  accessToken = body.accessToken;
}

async function get<T>(path: string): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${accessToken}` } });
    if (res.status === 401) {
      await login();
      continue;
    }
    if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
    return (await res.json()) as T;
  }
  throw new Error(`GET ${path}: unauthorized`);
}

const sims = new Map<string, Sim>();
let trips: TripItem[] = [];

async function refreshPlan(): Promise<void> {
  const [devices, live, active] = await Promise.all([
    get<{ items: Device[] }>("/devices?kind=gps&status=installed&limit=200"),
    get<{ items: Live[] }>("/gps/live"),
    get<{ items: TripItem[] }>("/trips?view=active&limit=200"),
  ]);
  trips = active.items;
  for (const d of devices.items) {
    if (!d.vehicle || sims.has(d.identifier)) continue;
    const l = live.items.find((x) => x.vehicleId === d.vehicle!.id);
    if (!l) continue;
    sims.set(d.identifier, {
      identifier: d.identifier,
      vehicleId: d.vehicle.id,
      reg: d.vehicle.registrationNumber,
      at: { lat: l.latitude, lng: l.longitude },
      heading: 0,
      odometer: Number(l.odometerKm ?? 50000),
      fuel: l.fuelLevelPct ?? 70,
      lastSent: 0,
      silent: Math.random() < 0.04,
      overspeed: 0,
    });
  }
}

function target(sim: Sim): { to: LatLng; speed: number } | null {
  const trip = trips.find((t) => t.vehicle?.id === sim.vehicleId);
  if (!trip) return null;
  const status = trip.status === "on_hold" ? null : trip.status;
  const pick = (p: { latitude: number | null; longitude: number | null }) => (p.latitude === null || p.longitude === null ? null : { lat: p.latitude, lng: p.longitude });
  const origin = pick(trip.origin);
  const destination = pick(trip.destination);
  if (!destination) return null;
  if (status === "running") return { to: destination, speed: 48 };
  if (status === "dispatched" && origin) {
    // Drive to the pickup first; once there, leave for the drop (the server then starts the trip).
    return haversineKm(sim.at, origin) > 0.3 ? { to: origin, speed: 35 } : { to: destination, speed: 30 };
  }
  return null;
}

function step(sim: Sim, now: number): Record<string, unknown> | null {
  const plan = target(sim);
  const dt = INTERVAL_S * SPEEDUP;
  if (plan && haversineKm(sim.at, plan.to) > 0.15) {
    if (sim.overspeed <= 0 && Math.random() < 0.003) sim.overspeed = 60;
    const speed = sim.overspeed > 0 ? 88 + Math.random() * 8 : plan.speed + (Math.random() - 0.5) * 14;
    sim.overspeed -= INTERVAL_S;
    const km = Math.min((speed * dt) / 3600, haversineKm(sim.at, plan.to));
    const next = alongPath([sim.at, plan.to], km);
    sim.heading = bearingDeg(sim.at, plan.to);
    sim.at = next.point;
    sim.odometer += km * 1.1;
    sim.fuel = Math.max(5, sim.fuel - km * 0.12);
    sim.lastSent = now;
    return position(sim, now, Math.round(speed), true);
  }
  if (sim.silent || now - sim.lastSent < HEARTBEAT_S * 1000) return null;
  sim.lastSent = now;
  // Parked: refill when low (the server detects it); very rarely, fuel disappears overnight.
  if (sim.fuel < 30 && Math.random() < 0.3) sim.fuel = 88 + Math.random() * 8;
  else if (Math.random() < 0.0008) sim.fuel = Math.max(5, sim.fuel - 18);
  return position(sim, now, 0, !!plan);
}

function position(sim: Sim, now: number, speed: number, ignition: boolean): Record<string, unknown> {
  // Rarely, a fix without satellites (0,0): the server must drop it.
  const bad = Math.random() < 0.0005;
  return {
    deviceId: sim.identifier,
    timestamp: new Date(now).toISOString(),
    latitude: bad ? 0 : Math.round(sim.at.lat * 1e6) / 1e6,
    longitude: bad ? 0 : Math.round(sim.at.lng * 1e6) / 1e6,
    speedKph: speed,
    heading: Math.round(sim.heading),
    ignition,
    odometerKm: Math.round(sim.odometer * 10) / 10,
    fuelLevelPct: Math.round(sim.fuel),
  };
}

async function tick(): Promise<void> {
  const now = Date.now();
  const positions = [...sims.values()].map((s) => step(s, now)).filter((p): p is Record<string, unknown> => p !== null);
  if (!positions.length) return;
  for (let i = 0; i < positions.length; i += 500) {
    const res = await fetch(`${API}/gps/providers/mockgps/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-vms-token": TOKEN },
      body: JSON.stringify({ positions: positions.slice(i, i + 500) }),
    });
    const body = (await res.json()) as { accepted?: number; unknownDevices?: string[]; detail?: string };
    if (!res.ok) throw new Error(`Webhook: ${res.status} ${body.detail ?? ""}`);
    process.stdout.write(`\r${new Date().toLocaleTimeString()}  sent ${positions.length} positions, accepted ${body.accepted}   `);
  }
}

async function main(): Promise<void> {
  await login();
  await refreshPlan();
  console.log(`GPS simulator: ${sims.size} vehicles, ${trips.length} active trips, every ${INTERVAL_S}s${SPEEDUP !== 1 ? ` at ${SPEEDUP}× speed` : ""}. Ctrl+C to stop.`);
  let ticks = 0;
  const run = async () => {
    try {
      if (ticks++ % Math.max(1, Math.round(60 / INTERVAL_S)) === 0 && ticks > 1) await refreshPlan();
      await tick();
    } catch (err) {
      console.error(`\n${err instanceof Error ? err.message : String(err)}`);
    }
  };
  await run();
  setInterval(() => void run(), INTERVAL_S * 1000);
}

void main();
