import { drivenDistanceKm, uuidv7 } from "@vms/domain";
import ExcelJS from "exceljs";
import { Collection } from "mongodb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backend, buildWorld, signIn, type Client, type World } from "./world";

// Phase 6 of the fix plan: fuel import in parts (B6.2), bulk undo (B6.3), scoped updateOne in one
// write (B6.4), GPS distance kept as positions arrive and a bounded track (B6.5).

let world: World;
let admin: Client;
const trucks: { id: string; reg: string }[] = [];

beforeAll(async () => {
  world = await buildWorld();
  admin = await signIn(world.users.adminA.email);
  for (const reg of ["TN01FU1001", "TN01FU1002", "TN01FU1003"]) {
    const r = await admin.call("POST", "/vehicles", { registrationNumber: reg, vendorId: world.v1, vehicleType: "hcv" });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    trucks.push({ id: r.data.id, reg });
  }
});

afterEach(() => vi.restoreAllMocks());
// Imports are throttled to 10 a minute per user (Phase 2); each test starts with a fresh allowance.
beforeEach(async () => void (await (await world.db()).collection("rate_limits").deleteMany({})));

/** A fuel sheet: one fill per row, each truck on a different day (no row looks like another). */
async function fuelSheet(rows: number, billPrefix: string, firstDay = Date.UTC(2026, 5, 1)): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Fuel");
  ws.addRow(["Vehicle No", "Fill Date", "Litres", "Amount", "Bill No"]);
  const start = firstDay;
  for (let i = 0; i < rows; i++) {
    const day = new Date(start + Math.floor(i / 3) * 86_400_000).toISOString().slice(0, 10);
    ws.addRow([trucks[i % 3]!.reg, day, 100 + (i % 7), 9000 + i, `${billPrefix}-${i}`]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
}

const body = (content: string, extra: Record<string, unknown> = {}) => ({
  fileName: "fuel.xlsx",
  contentBase64: content,
  sheetName: "Fuel",
  dataset: "fuel",
  mapping: { vehicle: 0, date: 1, litres: 2, totalcost: 3, billno: 4 },
  ...extra,
});

/** Each recorded group of rows moves the clock 25 s, so a part ends after two groups (40 s budget). */
function slowClock() {
  let offset = 0;
  const real = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => real() + offset);
  const update = Collection.prototype.updateOne;
  vi.spyOn(Collection.prototype, "updateOne").mockImplementation(function (this: Collection, ...args: Parameters<Collection["updateOne"]>) {
    if (this.collectionName === "import_runs" && (args[1] as { $push?: unknown }).$push) offset += 25_000;
    return update.apply(this, args);
  } as never);
}

describe("B6.2 fuel import in parts", () => {
  it("saves a large sheet in parts, offers the unfinished run on re-upload, resumes it, and undo removes every fill and posting", async () => {
    const content = await fuelSheet(120, "PART");
    slowClock();
    const first = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true }));
    expect(first.status, JSON.stringify(first.data)).toBe(200);
    expect(first.data).toMatchObject({ status: "running", progress: { done: 100, total: 120 } });
    const runId = first.data.runId as string;
    const db = await world.db();
    expect(await db.collection("import_runs").findOne({ _id: runId } as never)).toMatchObject({ status: "running", cursor: 100, total: 120, leaseUntil: null });
    expect(await db.collection("fuel_transactions").countDocuments({ importBatchId: runId })).toBe(100);
    vi.restoreAllMocks();

    // The same file uploaded again: the preview names the unfinished run, and a new import is refused.
    const preview = await admin.call("POST", "/imports/run", body(content, { mode: "validate" }));
    expect(preview.data.unfinished).toMatchObject({ runId, done: 100, total: 120 });
    const again = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true }));
    expect(again.status).toBe(409);

    // A different file cannot resume it.
    const other = await admin.call("POST", "/imports/run", body(await fuelSheet(5, "OTHER", Date.UTC(2025, 6, 1)), { mode: "commit", confirm: true, runId }));
    expect(other.status).toBe(409);

    const done = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true, runId }));
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    expect(done.data).toMatchObject({ status: "success", runId, progress: { done: 120, total: 120 } });
    expect(done.data.counts.created).toBe(120);
    expect(done.data.rows).toHaveLength(120);
    const fills = await db.collection("fuel_transactions").find({ importBatchId: runId }).toArray();
    expect(fills).toHaveLength(120);
    const fillIds = fills.map((f) => f._id);
    const postings = await db.collection("finance_entries").countDocuments({ source: "fuel", sourceId: { $in: fillIds }, reversesId: null });
    expect(postings).toBe(fills.filter((f) => f.status === "approved").length);
    expect(postings).toBeGreaterThan(0);

    // A finished run cannot be resumed.
    expect((await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true, runId }))).status).toBe(409);

    const detail = await admin.call("GET", `/imports/${runId}`);
    expect(detail.data.undo).toMatchObject({ reversible: true, fills: 120, entries: postings });
    const undo = await admin.call("POST", `/imports/${runId}/reverse`, { reason: "wrong month", confirm: true });
    expect(undo.status, JSON.stringify(undo.data)).toBe(200);
    expect(undo.data.status).toBe("reversed");
    expect(await db.collection("fuel_transactions").countDocuments({ importBatchId: runId, deletedAt: null })).toBe(0);
    const reversals = await db.collection("finance_entries").find({ source: "fuel", sourceId: { $in: fillIds }, reversesId: { $ne: null } }).toArray();
    expect(reversals).toHaveLength(postings);
    expect(await db.collection("finance_entries").countDocuments({ source: "fuel", sourceId: { $in: fillIds }, reversesId: null, reversedById: null })).toBe(0);
    // Each posting and its reversal add up to nothing.
    const originals = await db.collection("finance_entries").find({ source: "fuel", sourceId: { $in: fillIds }, reversesId: null }).toArray();
    for (const o of originals) expect(Number(reversals.find((r) => r.reversesId === o._id)!.total)).toBe(-Number(o.total));
    expect((await admin.call("POST", `/imports/${runId}/reverse`, { reason: "again", confirm: true })).status).toBe(409);

    // The corrected file can be imported again after the undo (the bills are free again).
    const reimport = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true }));
    expect(reimport.data).toMatchObject({ status: "success" });
    expect(reimport.data.counts.created).toBe(120);
  });

  it("a fill changed since the import blocks the undo and is named", async () => {
    const content = await fuelSheet(3, "BLOCK", Date.UTC(2026, 0, 1));
    const r = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true }));
    expect(r.data.status).toBe("success");
    const db = await world.db();
    const fill = await db.collection("fuel_transactions").findOne({ importBatchId: r.data.runId });
    await db.collection("audit_logs").insertOne({ _id: uuidv7(), tenantId: world.tenantA, action: "fuel.updated", entityType: "fuel_transaction", entityId: fill!._id, occurredAt: new Date() } as never);
    const detail = await admin.call("GET", `/imports/${r.data.runId}`);
    expect(detail.data.undo.reversible).toBe(false);
    expect(detail.data.undo.blockers[0]).toMatch(/TN01FU100\d/);
    expect((await admin.call("POST", `/imports/${r.data.runId}/reverse`, { reason: "try", confirm: true })).status).toBe(409);
  });

  it("a part that lost its run to another tab stops without saving rows twice", async () => {
    const content = await fuelSheet(110, "LEASE", Date.UTC(2025, 0, 1));
    slowClock();
    const first = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true }));
    expect(first.data.status).toBe("running");
    vi.restoreAllMocks();
    const db = await world.db();
    // Another tab holds the run right now.
    await db.collection("import_runs").updateOne({ _id: first.data.runId } as never, { $set: { leaseUntil: new Date(Date.now() + 60_000) } });
    const busy = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true, runId: first.data.runId }));
    expect(busy.status).toBe(409);
    await db.collection("import_runs").updateOne({ _id: first.data.runId } as never, { $set: { leaseUntil: null } });
    const done = await admin.call("POST", "/imports/run", body(content, { mode: "commit", confirm: true, runId: first.data.runId }));
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    expect(done.data.counts.created).toBe(110);
    expect(await db.collection("fuel_transactions").countDocuments({ importBatchId: first.data.runId })).toBe(110);
  });
});

describe("B6.4 scoped updateOne", () => {
  it("writes once and reads nothing back for the change log", async () => {
    const b = await backend();
    const { runAsSystem } = await import("@/server/core/context");
    const db = await world.db();
    const id = uuidv7();
    await db.collection("trips").insertOne({ _id: id, tenantId: world.tenantC, vendorId: null, code: "ONE-1", status: "draft", deletedAt: null, version: 1 } as never);
    const finds = vi.spyOn(Collection.prototype, "findOne");
    const res = await runAsSystem(world.tenantC, "test", () => b.tx(() => b.col("trips").updateOne({ _id: id }, { $set: { notes: "one write" } })));
    expect(res).toMatchObject({ matchedCount: 1, modifiedCount: 1 });
    const tripReads = finds.mock.contexts.filter((c) => (c as Collection).collectionName === "trips").length;
    expect(tripReads).toBe(1); // the read before the write; the row after comes from the write
    const log = await db.collection("sync_change_log").findOne({ tenantId: world.tenantC, entityId: id });
    expect(log).toBeTruthy();
    // A guard that no longer matches is a conflict, not a silent no-op.
    await expect(runAsSystem(world.tenantC, "test", () => b.tx(() => b.col("trips").updateOne({ _id: id, status: "planned" }, { $set: { notes: "x" } })))).resolves.toMatchObject({ matchedCount: 0 });
  });
});

describe("B6.5 GPS distance", () => {
  it("keeps the segment distance as positions arrive, equal to one pass over the same points", async () => {
    const { telemetryProcessor } = await import("@/server/modules/tracking/telemetry.service");
    const { segmentDistanceKm } = await import("@/server/modules/tracking/distance");
    const db = await world.db();
    const vehicleId = trucks[0]!.id;
    const deviceId = uuidv7();
    await db.collection("devices").insertOne({ _id: deviceId, id: deviceId, tenantId: world.tenantA, vendorId: world.v1, identifier: "IMEI-B65", kind: "gps", deletedAt: null } as never);
    await db.collection("device_assignments").insertOne({ _id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, deviceId, vehicleId, deviceKind: "gps", endsAt: null } as never);
    const startsAt = new Date(Date.now() - 2 * 3_600_000);
    const segId = uuidv7();
    await db.collection("trip_segments").insertOne({ _id: segId, id: segId, tenantId: world.tenantA, vendorId: world.v1, tripId: uuidv7(), vehicleId, startsAt, endsAt: null, gpsDistanceKm: null } as never);
    // A drive with a standstill (drift) and one impossible jump, sent in three batches.
    const points = Array.from({ length: 90 }, (_, i) => ({
      deviceIdentifier: "IMEI-B65",
      timestamp: new Date(startsAt.getTime() + (i + 1) * 60_000).toISOString(),
      latitude: 13 + (i < 30 || i > 50 ? i * 0.004 : 30 * 0.004 + (i % 2) * 0.00002) + (i === 70 ? 2 : 0),
      longitude: 80.2,
      speedKph: i >= 30 && i <= 50 ? 0 : 40,
      heading: null,
      ignition: true,
      odometerKm: null,
      fuelLevelPct: null,
    }));
    const { runAsSystem } = await import("@/server/core/context");
    for (const batch of [points.slice(0, 20), points.slice(20, 61), points.slice(61)]) {
      await telemetryProcessor.process({ tenantId: world.tenantA, accountId: uuidv7(), provider: "generic" as never, receivedAt: new Date().toISOString(), positions: batch });
    }
    const seg = await db.collection("trip_segments").findOne({ _id: segId } as never);
    const stored = await db.collection("telemetry_points").find({ vehicleId, quality: "ok", ts: { $gte: startsAt } }, { sort: { ts: 1 } }).toArray();
    const onePass = drivenDistanceKm(stored.map((r) => ({ latitude: r.latitude, longitude: r.longitude, timestamp: r.ts, speedKph: r.speedKph })));
    expect(seg!.gps.km).toBe(onePass);
    expect(seg!.gps.points).toBe(stored.length);
    expect(onePass).toBeGreaterThan(5);
    const at = new Date(startsAt.getTime() + 91 * 60_000);
    const km = await runAsSystem(world.tenantA, "test", () => segmentDistanceKm({ vehicleId, startsAt, gps: seg!.gps }, at));
    expect(km).toBe((Math.round(onePass * 10) / 10).toFixed(1));
    // Closed before positions it already counted: recounted over the window, not the running total.
    const early = new Date(startsAt.getTime() + 20 * 60_000);
    const partial = drivenDistanceKm(stored.filter((r) => r.ts <= early).map((r) => ({ latitude: r.latitude, longitude: r.longitude, timestamp: r.ts, speedKph: r.speedKph })));
    expect(await runAsSystem(world.tenantA, "test", () => segmentDistanceKm({ vehicleId, startsAt, gps: seg!.gps }, early))).toBe((Math.round(partial * 10) / 10).toFixed(1));
  });

  it("thins a long track by time to the asked number of points, keeping the last position and the full distance", async () => {
    const { sampledTrack } = await import("@/server/modules/tracking/distance");
    const { runAsSystem } = await import("@/server/core/context");
    const db = await world.db();
    const vehicleId = trucks[1]!.id;
    const from = new Date(Date.now() - 3 * 86_400_000);
    const rows = Array.from({ length: 5000 }, (_, i) => ({ _id: `${vehicleId}:${i}`, tenantId: world.tenantA, vendorId: world.v1, vehicleId, ts: new Date(from.getTime() + i * 50_000), latitude: 12 + i * 0.001, longitude: 79, speedKph: 50, ignition: true, quality: "ok" }));
    await db.collection("telemetry_points").insertMany(rows as never[]);
    const to = rows[rows.length - 1]!.ts;
    const track = await runAsSystem(world.tenantA, "test", () => sampledTrack([{ vehicleId, from, to }], 500));
    expect(track.sampled).toBe(true);
    expect(track.points.length).toBeLessThanOrEqual(501);
    expect(track.points.length).toBeGreaterThan(450);
    expect(track.points.at(-1)!.ts).toBe(to.toISOString());
    expect(track.distanceKm).toBe(Math.round(drivenDistanceKm(rows.map((r) => ({ latitude: r.latitude, longitude: r.longitude, timestamp: r.ts, speedKph: r.speedKph }))) * 10) / 10);
    const small = await runAsSystem(world.tenantA, "test", () => sampledTrack([{ vehicleId, from, to: new Date(from.getTime() + 10 * 50_000) }], 500));
    expect([small.points.length, small.sampled]).toEqual([11, false]);
  });
});
