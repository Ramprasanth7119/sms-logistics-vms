/* eslint-disable @typescript-eslint/no-explicit-any -- the check reads loosely typed JSON responses */
/**
 * Check of the Live tracking / Geofencing demo simulation through the real router, against a
 * throwaway database built from the sheets (MONGODB_DB + "_demo", dropped at the end). Run from apps/web:
 *
 *   IMPORT_ADMIN_PASSWORD=... npx tsx --conditions=react-server --tsconfig tsconfig.json scripts/tracking-demo-check.ts
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) if (existsSync(f)) process.loadEnvFile(f);
process.env.MONGODB_DB = `${process.env.MONGODB_DB ?? "vms"}_demo`;
process.env.RUN_JOBS_IN_PROCESS = "false";

const password = process.env.IMPORT_ADMIN_PASSWORD ?? "";
const docs = resolve(process.env.USERPROFILE ?? ".", "Documents");
const downloads = resolve(process.env.USERPROFILE ?? ".", "Downloads");

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await import("@/server/modules");
  const { dispatch } = await import("@/server/core/router");
  const { importLiveData } = await import("@/server/seed/run");
  const { mongoClient } = await import("@/server/core/mongo");
  const dbName = process.env.MONGODB_DB!;
  if (!dbName.endsWith("_demo")) throw new Error("refusing: not the throwaway database");

  await importLiveData({
    trucksFile: resolve(downloads, "MRF truck details.xlsx"),
    bookingFile: resolve(docs, "Today Booking.xlsx"),
    indentFile: resolve(docs, "Indent Sheet.xlsx"),
    tenantName: "SMS Logistics",
    tenantSlug: "sms-logistics",
    adminEmail: "admin@smslogistics.in",
    adminName: "SMS Logistics Admin",
    adminPassword: password,
    referenceDate: "2026-10-08",
    reset: true,
  });
  const db = (await mongoClient()).db(dbName);

  let token = "";
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> => {
    const url = new URL(`http://localhost/api/v1${path}`);
    const res = await dispatch(
      new Request(url, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": "10.0.0.2" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      url.pathname.replace(/^\/api\/v1\//, "").split("/"),
    );
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  check("no sign-in: the demo cannot be loaded", (await call("POST", "/gps/demo", { action: "seed" })).status === 401);
  token = (await call("POST", "/auth/login", { email: "admin@smslogistics.in", password })).data.accessToken;

  const tripsSnapshot = async () =>
    JSON.stringify((await db.collection("trips").find({}, { projection: { status: 1, updatedAt: 1, version: 1 }, sort: { _id: 1 } }).toArray()).map((t) => [t._id, t.status, t.version, t.updatedAt]));
  const vehiclesSnapshot = async () =>
    JSON.stringify((await db.collection("vehicles").find({}, { projection: { operationalStatus: 1, version: 1, odometerKm: 1 }, sort: { _id: 1 } }).toArray()).map((v) => [v._id, v.operationalStatus, v.version, v.odometerKm]));
  const trips0 = await tripsSnapshot();
  const vehicles0 = await vehiclesSnapshot();
  const fuelCount = async () => (await db.collection("fuel_transactions").countDocuments({})) + (await db.collection("fuel_events").countDocuments({}));
  const fuel0 = await fuelCount();

  const empty = await call("GET", "/gps/demo");
  check("before: no demo", empty.status === 200 && empty.data.present === false, JSON.stringify(empty.data));
  const t0 = Date.now();
  // an open tracking page keeps polling while the demo loads (it must not step a half-loaded demo)
  let loading = true;
  // as the page does: ask again while it is loading; each request must stay well under Vercel's 60 s
  let longest = 0;
  let requests = 0;
  const seedAll = async () => {
    for (;;) {
      const s0 = Date.now();
      const r = await call("POST", "/gps/demo", { action: "seed" });
      longest = Math.max(longest, Date.now() - s0);
      requests++;
      console.log(`      seed request ${requests}: ${((Date.now() - s0) / 1000).toFixed(1)} s, ${r.data?.loading ? `step ${r.data.loading.done}/${r.data.loading.total}` : "done"}`);
      if (r.status !== 200 || !r.data.loading) return r;
    }
  };
  const seeding = seedAll().finally(() => (loading = false));
  let polls = 0;
  while (loading) {
    await sleep(15_000);
    if (loading) {
      await call("GET", "/gps/live");
      await call("GET", "/gps/demo");
      polls++;
    }
  }
  const seeded = await seeding;
  console.log(`      polled ${polls} times while loading`);
  check("loading in steps: every request under Vercel's 60 s", longest < 60_000, `${requests} requests, longest ${(longest / 1000).toFixed(1)} s`);
  console.log(`      seed: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  check("demo loaded: 7 vehicles, 3 geofences, movement on", seeded.status === 200 && seeded.data.vehicles.length === 7 && seeded.data.geofences.length === 3 && seeded.data.on, JSON.stringify(seeded.data).slice(0, 300));
  const scen = new Map<string, string>(seeded.data.vehicles.map((v: any) => [v.scenario, v.vehicleId]));
  check("seven distinct vehicles", new Set(seeded.data.vehicles.map((v: any) => v.vehicleId)).size === 7);

  const live = (await call("GET", "/gps/live")).data.items as any[];
  const byScenario = (s: string) => live.find((v) => v.vehicleId === scen.get(s));
  check("live map: the 7 demo vehicles, all marked simulated", live.length === 7 && live.every((v) => v.simulated), `${live.length} vehicles`);
  const m = byScenario("moving");
  check("1 moving: online, moving, speed and time", m?.connectivity === "online" && m?.motion === "moving" && m.speedKph > 40 && Date.now() - Date.parse(m.lastAt) < 5 * 60_000, JSON.stringify({ c: m?.connectivity, mo: m?.motion, s: m?.speedKph }));
  const st = byScenario("stationary");
  check("2 stationary: online, idle (engine on), speed 0", st?.connectivity === "online" && st?.motion === "idle" && st.speedKph === 0, JSON.stringify({ c: st?.connectivity, mo: st?.motion }));
  const ins = byScenario("inside");
  check("3 inside: in the plant geofence, stopped", ins?.motion === "stopped" && ins.geofences.some((g: any) => /plant/i.test(g.name)), JSON.stringify(ins?.geofences));
  const ex = byScenario("exited");
  check("4 exited: moving, no longer in a geofence", ex?.motion === "moving" && ex.geofences.length === 0, JSON.stringify({ mo: ex?.motion, g: ex?.geofences }));
  const rs = byScenario("restricted");
  check("5 restricted: inside the no-entry zone", rs?.geofences.some((g: any) => /no-entry/i.test(g.name)), JSON.stringify(rs?.geofences));
  const off = byScenario("offline");
  check("6 offline: offline by the connectivity rule, last position kept", off?.connectivity === "offline" && typeof off.latitude === "number" && Date.now() - Date.parse(off.lastAt) > 170 * 60_000, JSON.stringify({ c: off?.connectivity, at: off?.lastAt }));
  const done = byScenario("completed");
  check("7 completed: stale (GPS delayed), parked in Salem FDC, no open trip", done?.connectivity === "stale" && done.geofences.some((g: any) => /salem/i.test(g.name)) && !done.trip, JSON.stringify({ c: done?.connectivity, g: done?.geofences, t: done?.trip }));
  const statuses = new Set(live.map((v) => v.connectivity));
  check("connectivity states shown: online, stale, offline", ["online", "stale", "offline"].every((x) => statuses.has(x)), [...statuses].join(","));
  check("motion states shown: moving, idle, stopped", ["moving", "idle", "stopped"].every((x) => live.some((v) => v.motion === x)));
  check("trip status shown separately (open trips on the moving vehicles)", live.filter((v) => v.trip).length >= 1, `${live.filter((v) => v.trip).length} with a trip`);

  const events = (await call("GET", "/geofence-events?limit=200")).data.items as any[];
  const has = (type: string, s: string) => events.some((e) => e.type === type && (e.vehicle?.id ?? e.vehicleId) === scen.get(s));
  check("events: entry into the plant (inside)", has("enter", "inside"));
  check("events: dwell at the plant (inside, over 45 min)", has("dwell", "inside"));
  check("events: exit from the plant (exited)", has("exit", "exited"));
  check("events: unauthorized entry into the no-entry zone", has("unauthorized_entry", "restricted"));
  check("events: entry into Salem FDC (completed), no alert", has("enter", "completed"));
  check("events carry time and location", events.every((e) => e.at && typeof e.latitude === "number"), JSON.stringify(events[0]).slice(0, 200));

  const alerts = (await call("GET", "/alerts?limit=100")).data.items as any[];
  const crit = alerts.find((a) => a.type === "geofence_entry" && a.severity === "critical");
  check("alert: restricted-zone entry is critical and open (not acknowledged)", crit?.status === "open", JSON.stringify(crit).slice(0, 200));
  const dwell = alerts.find((a) => a.type === "geofence_dwell");
  check("alert: plant dwell is acknowledged (saved)", dwell?.status === "acknowledged", dwell?.status);
  check("no alert for the normal Salem FDC presence", !alerts.some((a) => a.vehicle?.id === scen.get("completed") && a.type?.startsWith("geofence")));
  const fences = (await call("GET", "/geofences?limit=50")).data.items as any[];
  check("geofences: circle depot, circle delivery, restricted polygon", fences.some((f) => f.kind === "depot" && f.shape === "circle") && fences.some((f) => f.kind === "delivery") && fences.some((f) => f.restricted && f.shape === "polygon"));

  // movement while on: each request may advance it (every 10 s at most)
  const before = (await call("GET", "/gps/live")).data.items.find((v: any) => v.vehicleId === scen.get("moving"));
  await sleep(11_000);
  await call("GET", "/gps/demo");
  const after = (await call("GET", "/gps/live")).data.items.find((v: any) => v.vehicleId === scen.get("moving"));
  check("on: the moving truck advances", after.latitude !== before.latitude || after.longitude !== before.longitude, `${before.latitude},${before.longitude} → ${after.latitude},${after.longitude}`);
  const stopped = await call("POST", "/gps/demo", { action: "stop" });
  check("off: movement paused", stopped.data.on === false);
  await sleep(11_000);
  await call("GET", "/gps/demo");
  const paused = (await call("GET", "/gps/live")).data.items.find((v: any) => v.vehicleId === scen.get("moving"));
  check("off: no new positions, last position kept", paused.latitude === after.latitude && paused.longitude === after.longitude && paused.lastAt === after.lastAt);
  const started = await call("POST", "/gps/demo", { action: "start" });
  check("on again", started.data.on === true);

  // idempotent: loading again replaces the demo positions instead of adding to them
  const count = async () => ({
    devices: await db.collection("devices").countDocuments({ identifier: /^DEMO-SIM-/, deletedAt: null }),
    fences: await db.collection("geofences").countDocuments({ name: /\(demo\)$/, deletedAt: null }),
    events: await db.collection("geofence_events").countDocuments({}),
    alerts: await db.collection("alerts").countDocuments({}),
    states: await db.collection("vehicle_states").countDocuments({}),
    accounts: await db.collection("gps_accounts").countDocuments({}),
  });
  const c1 = await count();
  await seedAll();
  const c2 = await count();
  check("loading again creates no duplicates", JSON.stringify(c1) === JSON.stringify(c2), `${JSON.stringify(c1)} vs ${JSON.stringify(c2)}`);

  check("real trips unchanged (status, version)", (await tripsSnapshot()) === trips0);
  check("vehicles unchanged (status, odometer)", (await vehiclesSnapshot()) === vehicles0);
  check("no fuel records created", (await fuelCount()) === fuel0);

  // removing while a page keeps polling (it must not leave positions behind)
  let clearing = true;
  const clearStart = Date.now();
  const clearCall = call("POST", "/gps/demo", { action: "clear" }).finally(() => (clearing = false));
  while (clearing) {
    await sleep(5_000);
    if (clearing) {
      await call("GET", "/gps/live");
      await call("GET", "/gps/demo");
    }
  }
  const cleared = await clearCall;
  console.log(`      remove: ${((Date.now() - clearStart) / 1000).toFixed(1)} s`);
  const c3 = await count();
  check("remove: everything the demo created is gone", cleared.data.present === false && c3.devices === 0 && c3.fences === 0 && c3.events === 0 && c3.alerts === 0 && c3.states === 0 && c3.accounts === 0, JSON.stringify(c3));
  check("remove: trips still unchanged", (await tripsSnapshot()) === trips0);

  for (const c of await db.listCollections({}, { nameOnly: true }).toArray()) await db.collection(c.name).drop().catch(() => undefined);
  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  await (await mongoClient()).close();
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
