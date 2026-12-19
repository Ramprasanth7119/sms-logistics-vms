import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { backend, buildWorld, signIn, type Client, type World } from "./world";

// Client meeting 16 Dec 2026, items 1, 2 and 6: the per-trip report, unloading times on the drop
// stop, and settling a trip's advances in one step.

let world: World;
let admin: Client;
let finance: Client;
let ops: Client;
let operator: Client;
let adminB: Client;
let seq = 0;

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A trip written straight to the database with a pickup and a drop. */
async function trip(values: Record<string, unknown> = {}): Promise<{ id: string; code: string; pickup: string; drop: string }> {
  const b = await backend();
  const db = await world.db();
  seq += 1;
  const code = `TRP-RS-${String(seq).padStart(6, "0")}`;
  const arrived = new Date(Date.now() - 3_600_000);
  const d = b.doc("trips" as never, {
    id: uuidv7(),
    tenantId: world.tenantA,
    vendorId: world.v1,
    code,
    status: "arrived",
    driverId: world.drivers.a,
    startedAt: new Date(Date.now() - 6 * 3_600_000),
    arrivedAt: arrived,
    lrNumber: `LR-${code}`,
    ...values,
  });
  await db.collection("trips").insertOne(d as never);
  const stop = (s: number, kind: string, name: string, extra = {}) => ({ _id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, tripId: d._id, seq: s, kind, name, ...extra });
  const pickup = stop(0, "pickup", "Chennai Plant");
  const drop = stop(1, "drop", "Madurai Depot", { arrivedAt: arrived, arrivalSource: "manual" });
  await db.collection("trip_stops").insertMany([pickup, drop] as never[]);
  await db.collection("trip_events").insertMany([
    { _id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, tripId: d._id, type: "start", at: new Date(Date.now() - 6 * 3_600_000), source: "user", actorId: null, actorName: "Asha", payload: {}, recordedAt: new Date() },
    { _id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, tripId: d._id, type: "arrive", at: arrived, source: "gps", actorId: null, actorName: null, payload: { stop: "Madurai Depot" }, recordedAt: new Date() },
  ] as never[]);
  return { id: d._id as string, code, pickup: pickup._id as string, drop: drop._id as string };
}

async function rawGet(client: Client, path: string) {
  const { dispatch } = await backend();
  const url = new URL(`http://localhost/api/v1${path}`);
  const res = await dispatch(new Request(url, { headers: { authorization: `Bearer ${client.token}`, "x-forwarded-for": "10.0.0.2" } }), url.pathname.replace(/^\/api\/v1\//, "").split("/"));
  return { status: res.status, type: res.headers.get("content-type"), bytes: new Uint8Array(await res.arrayBuffer()) };
}

beforeAll(async () => {
  world = await buildWorld();
  admin = await signIn(world.users.adminA.email);
  finance = await signIn(world.users.financeA.email);
  ops = await signIn(world.users.opsA.email);
  operator = await signIn(world.users.operatorV1.email);
  adminB = await signIn(world.users.adminB.email);
});

describe("1. per-trip report", () => {
  it("refuses a signed-out caller and another tenant, and returns a PDF and an Excel file", async () => {
    const t = await trip();
    const { dispatch } = await backend();
    const url = new URL(`http://localhost/api/v1/trips/${t.id}/report`);
    const anon = await dispatch(new Request(url, { headers: { "x-forwarded-for": "10.0.0.3" } }), ["trips", t.id, "report"]);
    expect(anon.status).toBe(401);
    expect((await rawGet(adminB, `/trips/${t.id}/report`)).status).toBe(404);

    const pdf = await rawGet(admin, `/trips/${t.id}/report?format=pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.type).toBe("application/pdf");
    expect(Buffer.from(pdf.bytes.slice(0, 5)).toString()).toBe("%PDF-");

    const xlsx = await rawGet(admin, `/trips/${t.id}/report?format=xlsx`);
    expect(xlsx.status).toBe(200);
    expect(xlsx.type).toBe(XLSX);
    expect(Buffer.from(xlsx.bytes.slice(0, 2)).toString()).toBe("PK");

    const audit = await (await world.db()).collection("audit_logs").countDocuments({ action: "trip.report_exported", entityId: t.id } as never);
    expect(audit).toBe(2);
  });

  it("rejects an unknown format without echoing it", async () => {
    const t = await trip();
    const r = await admin.call("GET", `/trips/${t.id}/report?format=exe-secret`);
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.data)).not.toContain("exe-secret");
  });

  it("holds the stages, the stops and the advance totals in the Excel file", async () => {
    const t = await trip();
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const res = await rawGet(admin, `/trips/${t.id}/report?format=xlsx`);
    await wb.xlsx.load(Buffer.from(res.bytes) as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "Stages", "Stops", "Advances"]);
    const stages = wb.getWorksheet("Stages")!;
    const labels = stages.getColumn(3).values.map(String);
    expect(labels).toContain("Left the pickup");
    expect(labels).toContain("Reached destination at Madurai Depot");
    const by = stages.getColumn(4).values.map(String);
    expect(by).toContain("Asha");
    expect(by).toContain("GPS");
  });
});

describe("2. unloading times on the drop stop", () => {
  it("records started then finished, shows them on the trip and the list, and audits both", async () => {
    const t = await trip();
    const early = await admin.call("POST", `/trips/${t.id}/stops/${t.drop}`, { action: "unload_end" });
    expect(early.status).toBe(409);
    const s = await admin.call("POST", `/trips/${t.id}/stops/${t.drop}`, { action: "unload_start" });
    expect(s.status, JSON.stringify(s.data)).toBe(200);
    const drop = s.data.stops.find((x: { kind: string }) => x.kind === "drop");
    expect(drop.unloadStartedAt).toBeTruthy();
    expect(drop.unloadFinishedAt).toBeNull();
    const f = await admin.call("POST", `/trips/${t.id}/stops/${t.drop}`, { action: "unload_end" });
    expect(f.status, JSON.stringify(f.data)).toBe(200);
    const done = f.data.stops.find((x: { kind: string }) => x.kind === "drop");
    expect(Date.parse(done.unloadFinishedAt)).toBeGreaterThanOrEqual(Date.parse(done.unloadStartedAt));
    expect(f.data.unloadStartedAt).toBe(done.unloadStartedAt);
    expect(f.data.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(["unloading_started", "unloading_finished"]));

    const list = await admin.call("GET", "/trips?view=all&limit=100");
    const row = list.data.items.find((x: { id: string }) => x.id === t.id);
    expect(row.arrivedAt).toBeTruthy();
    expect(row.unloadFinishedAt).toBe(done.unloadFinishedAt);

    const db = await world.db();
    expect(await db.collection("audit_logs").countDocuments({ entityId: t.id, action: { $in: ["trip.unloading_started", "trip.unloading_finished"] } } as never)).toBe(2);
    // a repeat changes nothing
    const again = await admin.call("POST", `/trips/${t.id}/stops/${t.drop}`, { action: "unload_start" });
    expect(again.data.stops.find((x: { kind: string }) => x.kind === "drop").unloadStartedAt).toBe(drop.unloadStartedAt);
  });

  it("refuses the pickup stop, a trip not at its destination, and a low-privilege caller", async () => {
    const t = await trip();
    expect((await admin.call("POST", `/trips/${t.id}/stops/${t.pickup}`, { action: "unload_start" })).status).toBe(409);
    const running = await trip({ status: "completed" });
    expect((await admin.call("POST", `/trips/${running.id}/stops/${running.drop}`, { action: "unload_start" })).status).toBe(409);
    const noArrival = await trip({ status: "running", arrivedAt: null });
    const db = await world.db();
    await db.collection("trip_stops").updateOne({ _id: noArrival.drop } as never, { $set: { arrivedAt: null } });
    expect((await admin.call("POST", `/trips/${noArrival.id}/stops/${noArrival.drop}`, { action: "unload_start" })).status).toBe(409);
    expect((await adminB.call("POST", `/trips/${t.id}/stops/${t.drop}`, { action: "unload_start" })).status).toBe(404);
    expect((await finance.call("POST", `/trips/${t.id}/stops/${t.drop}`, { action: "unload_start" })).status).toBe(403);
  });
});

describe("6. settle a trip's advances", () => {
  it("lets finance approve every waiting settlement; other roles are refused", async () => {
    const t = await trip();
    const paid = await admin.call("POST", "/advances", {
      driverId: world.drivers.a,
      tripId: t.id,
      type: "trip",
      amount: 1000,
      payment: { paymentReference: "UTR-RS-0001", paymentMode: "bank_transfer" },
    });
    expect(paid.status, JSON.stringify(paid.data)).toBe(201);
    const sub = await ops.call("POST", `/advances/${paid.data.id}/settlements`, { kind: "expense", amount: 400, category: "other" });
    expect(sub.status, JSON.stringify(sub.data)).toBe(201);

    expect((await operator.call("POST", `/trips/${t.id}/settle-advances`)).status).toBe(403);
    expect((await ops.call("POST", `/trips/${t.id}/settle-advances`)).status).toBe(403);
    expect((await adminB.call("POST", `/trips/${t.id}/settle-advances`)).status).toBe(404);

    const r = await finance.call("POST", `/trips/${t.id}/settle-advances`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.approved).toBe(1);
    expect(r.data.summary).toMatchObject({ given: "1000.00", settled: "400.00", pending: "0.00", recovered: "0.00", balance: "600.00" });

    const db = await world.db();
    expect(await db.collection("advance_settlements").countDocuments({ advanceId: paid.data.id, status: "approved" } as never)).toBe(1);
    expect(await db.collection("audit_logs").countDocuments({ action: "advance.trip_settled", entityId: t.id } as never)).toBe(1);

    // nothing waiting any more
    expect((await finance.call("POST", `/trips/${t.id}/settle-advances`)).status).toBe(409);
  });

  it("refuses a signed-out caller and a malformed trip id without echoing it", async () => {
    const t = await trip();
    const { request } = await import("./world");
    expect((await request(null, "POST", `/trips/${t.id}/settle-advances`)).status).toBe(401);
    const bad = await finance.call("POST", "/trips/not-a-trip-id/settle-advances");
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.data)).not.toContain("not-a-trip-id");
  });
});
