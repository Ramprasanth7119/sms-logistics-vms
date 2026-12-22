import argon2 from "argon2";
import ExcelJS from "exceljs";
import { uuidv7 } from "@vms/domain";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { backend, buildWorld, PASSWORD, signIn, type Client, type World } from "./world";

// Trip Desk logins import bookings (docs/specs/feat-trip-desk-import.md).

interface RunV {
  status: string;
  counts: { created: number; invalid: number };
  rows: { row: number; outcome: string; message: string }[];
  runId: string | null;
}
interface ProblemV {
  detail?: string;
  title?: string;
}

let world: World;
let admin: Client;
let desk: Client;
let deskOther: Client;
const c: Record<string, string> = {};

async function login(name: string, customerIds: string[]): Promise<Client> {
  const db = await world.db();
  const role = (await db.collection("roles").find({ tenantId: null }).toArray()).find((r) => r.key === "trip_desk")!;
  const userId = uuidv7();
  const email = `${name}@example.test`;
  const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  await db.collection("users").insertOne({ _id: userId, id: userId, name, email, passwordHash: hash, passwordChangedAt: new Date(), status: "active", mfaEnabled: false, createdAt: new Date(), updatedAt: new Date() } as never);
  const m = uuidv7();
  await db.collection("memberships").insertOne({ _id: m, id: m, tenantId: world.tenantA, userId, roleId: role._id, scopeType: "desk", status: "active", vendorIds: [], customerIds, version: 1, createdAt: new Date(), updatedAt: new Date() } as never);
  return signIn(email);
}

beforeAll(async () => {
  world = await buildWorld();
  admin = await signIn(world.users.adminA.email);
  const { doc } = await backend();
  const db = await world.db();
  for (const code of ["MRF", "APOLLO"]) {
    const d = doc("customers" as never, { id: uuidv7(), tenantId: world.tenantA, code, name: code, billingAddress: { country: "IN" } }, new Date());
    await db.collection("customers").insertOne(d as never);
    c[code] = d._id as string;
  }
  for (const reg of ["TN01DI1001", "TN01DI1002", "TN01DI1003", "TN01DI1004"]) {
    const r = await admin.call("POST", "/vehicles", { registrationNumber: reg, vendorId: world.v1, vehicleType: "hcv" });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  desk = await login("deskimport", [c.MRF!]);
  deskOther = await login("deskimport2", [c.APOLLO!]);
});

beforeEach(async () => void (await (await world.db()).collection("rate_limits").deleteMany({})));

async function sheet(rows: (string | number)[][]): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Today Booking");
  ws.addRow(["Date", "LR NO", "Consignor", "Origin", "Destination", "Vehicle No.", "Freight Amount", "Toll Charges", "Trip Advance"]);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
}
const MAPPING = { date: 0, lrno: 1, consignor: 2, origin: 3, destination: 4, vehicleno: 5, freightamount: 6, tollcharges: 7, tripadvance: 8 };
const body = (content: string, extra: Record<string, unknown> = {}) => ({ fileName: "b.xlsx", contentBase64: content, sheetName: "Today Booking", dataset: "bookings", mapping: MAPPING, mode: "validate", ...extra });
const today = new Date().toISOString().slice(0, 10);

describe("Trip Desk Excel import", () => {
  it("imports a booking for its own client, refuses other clients and unknown ones, and stores no amounts", async () => {
    const content = await sheet([
      [today, "DI-LR-1", "MRF", "Chennai", "Madurai", "TN01DI1001", 25000, 1200, 5000],
      [today, "DI-LR-2", "Apollo", "Chennai", "Salem", "TN01DI1002", 30000, 900, 4000],
      [today, "DI-LR-3", "Brand New Co", "Chennai", "Trichy", "TN01DI1003", 10000, 0, 0],
    ]);
    const check = await desk.call<RunV & ProblemV>("POST", "/imports/run", body(content));
    expect(check.status, JSON.stringify(check.data)).toBe(200);
    const by = (n: number) => check.data.rows.find((r) => r.row === n)!;
    expect(by(2).outcome).toBe("created");
    expect(by(3)).toMatchObject({ outcome: "invalid", message: "Not one of your clients." });
    expect(by(4)).toMatchObject({ outcome: "invalid", message: "Client not found: ask the office." });
    expect(JSON.stringify(check.data)).not.toMatch(/25000|25,000|freight/i);

    const done = await desk.call<RunV & ProblemV>("POST", "/imports/run", body(content, { mode: "commit", confirm: true, allowNew: true, applyChanges: true }));
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    expect(done.data.counts.created).toBe(1);

    const db = await world.db();
    const trips = await db.collection("trips").find({ tenantId: world.tenantA as never, lrNumber: { $in: ["DI-LR-1", "DI-LR-2", "DI-LR-3"] } }).toArray();
    expect(trips.map((t) => t.lrNumber)).toEqual(["DI-LR-1"]);
    expect(trips[0]!.customerId).toBe(c.MRF);
    expect(trips[0]!.incomeAmount ?? null).toBeNull();
    expect(trips[0]!.rateAmount ?? null).toBeNull();
    expect(await db.collection("finance_entries").countDocuments({ tripId: trips[0]!._id as never })).toBe(0);
    expect(await db.collection("driver_advances").countDocuments({ tripId: trips[0]!._id as never })).toBe(0);
    // no new client was made
    expect(await db.collection("customers").countDocuments({ tenantId: world.tenantA as never, name: /brand new/i })).toBe(0);
    // audited with the desk login as actor
    const audit = await db.collection("audit_logs").findOne({ action: "data.imported", entityId: done.data.runId as never });
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).toContain("deskimport");
  });

  it("another desk cannot import the same MRF row", async () => {
    const content = await sheet([[today, "DI-LR-9", "MRF", "A", "B", "TN01DI1004", 1, 1, 1]]);
    const r = await deskOther.call<RunV>("POST", "/imports/run", body(content, { mode: "commit", confirm: true }));
    expect(r.data.counts.created).toBe(0);
    expect(r.data.rows[0]).toMatchObject({ outcome: "invalid", message: "Not one of your clients." });
  });

  it("refuses every other data type and the old one-step upload", async () => {
    const content = await sheet([[today, "x", "MRF", "A", "B", "TN01DI1004", 1, 1, 1]]);
    for (const dataset of ["fuel", "expenses", "trucks", "indents", "rates"]) {
      const r = await desk.call<ProblemV>("POST", "/imports/run", body(content, { dataset }));
      expect(r.status, dataset).toBe(403);
    }
    expect((await desk.call("POST", "/imports", { sheet: "bookings", fileName: "b.xlsx", contentBase64: content, dryRun: true })).status).toBe(403);
  });

  it("inspect hides money columns and suggests bookings without them", async () => {
    const content = await sheet([[today, "L", "MRF", "A", "B", "TN01DI1004", 777777, 1, 1]]);
    const r = await desk.call<{ sheets: { suggestion: { dataset: string; mapping: Record<string, number> }; columns: { samples: string[] }[]; sample: { cells: string[] }[] }[] }>("POST", "/imports/inspect", { fileName: "b.xlsx", contentBase64: content });
    expect(r.status).toBe(200);
    expect(r.data.sheets[0]!.suggestion.dataset).toBe("bookings");
    expect(r.data.sheets[0]!.suggestion.mapping.freightamount).toBeUndefined();
    expect(JSON.stringify(r.data)).not.toContain("777777");
  });

  it("a desk sees only its own imports, and cannot undo", async () => {
    const mine = await desk.call<{ items: { id: string; reversible: boolean }[] }>("GET", "/imports");
    expect(mine.status).toBe(200);
    expect(mine.data.items.length).toBeGreaterThan(0);
    expect(mine.data.items.every((i) => !i.reversible)).toBe(true);
    const others = (await deskOther.call<{ items: { id: string }[] }>("GET", "/imports")).data.items;
    expect(others.map((i) => i.id)).not.toContain(mine.data.items[0]!.id);
    const id = mine.data.items[0]!.id;
    expect((await deskOther.call("GET", `/imports/${id}`)).status).toBe(404);
    expect((await desk.call("POST", `/imports/${id}/reverse`, { reason: "mistake", confirm: true })).status).toBe(403);
  });

  it("the tenant admin keeps amounts and new records", async () => {
    const content = await sheet([[today, "DI-ADM-1", "Apollo", "Chennai", "Hosur", "TN01DI1004", 41000, 100, 0]]);
    const r = await admin.call<RunV & ProblemV>("POST", "/imports/run", body(content, { mode: "commit", confirm: true }));
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.counts.created).toBe(1);
    const t = await (await world.db()).collection("trips").findOne({ lrNumber: "DI-ADM-1" });
    expect(Number(t!.incomeAmount)).toBe(41000);
  });
});
