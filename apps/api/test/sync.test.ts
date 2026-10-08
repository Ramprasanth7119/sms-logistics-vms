import { uuidv7 } from "@vms/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

// Offline sync runs in tenant B: other test files assert exact fleet counts in tenant A.
let t: TestApp;
let admin: Session;
let mrfAdmin: Session;
let milkAdmin: Session;
let viewer: Session;

beforeAll(async () => {
  t = await createTestApp();
  admin = await login(t, seededEmail("b", "admin"));
  mrfAdmin = await login(t, seededEmail("b", "mrf.admin"));
  milkAdmin = await login(t, seededEmail("b", "milk.admin"));
  viewer = await login(t, seededEmail("b", "viewer"));
});
afterAll(() => t.close());

const vendorId = (key: "MRF" | "MILK") => seeds().b.vendorIds[key]!;
const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
const patch = (s: Session, path: string, body: object) => t.http().patch(`${API}${path}`).set(bearer(s)).send(body);

interface Change {
  entity: string;
  id: string;
  op: "upsert" | "delete";
  record: Record<string, unknown> | null;
}

let serial = 0;
function uniqueSuffix(): string {
  serial += 1;
  return `${String(Date.now()).slice(-3)}${serial}`.slice(-4).padStart(4, "0");
}

async function newVehicle(vendor: "MRF" | "MILK" = "MRF") {
  const res = await post(admin, "/vehicles", { registrationNumber: `KA05S${uniqueSuffix()}`, vendorId: vendorId(vendor), vehicleType: "hcv" });
  expect(res.status).toBe(201);
  return res.body as { id: string; version: number; registrationNumber: string };
}

async function newDriver(vendor: "MRF" | "MILK" = "MRF") {
  const s = `${Date.now()}`.slice(-6) + serial++;
  const res = await post(admin, "/drivers", {
    vendorId: vendorId(vendor),
    code: `S-${s}`,
    name: "Sync Driver",
    phone: `+9196${s.padStart(8, "2").slice(-8)}`,
    licenseNumber: `KA05${s}0001`,
    licenseExpiry: "2030-01-01",
  });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function cursorOf(s: Session): Promise<number> {
  const res = await get(s, "/sync/status");
  expect(res.status).toBe(200);
  return res.body.cursor;
}

/** Pull every page from the cursor; returns the latest change per record. */
async function pullAll(s: Session, from = 0) {
  let cursor = from;
  const latest = new Map<string, Change>();
  for (let page = 0; page < 50; page++) {
    const res = await get(s, `/sync/pull?cursor=${cursor}&limit=200`);
    expect(res.status).toBe(200);
    expect(res.body.resync).toBe(false);
    for (const c of res.body.changes as Change[]) latest.set(`${c.entity}:${c.id}`, c);
    cursor = res.body.cursor;
    if (!res.body.hasMore) return { changes: [...latest.values()], cursor, scopeHash: res.body.scopeHash as string };
  }
  throw new Error("pull did not finish");
}

function push(s: Session, mutations: object[]) {
  return post(s, "/sync/push", { mutations });
}

const mutation = (command: string, entityId: string, payload: object, occurredAt = new Date().toISOString()) => ({
  mutationId: uuidv7(),
  command,
  entityId,
  payload,
  occurredAt,
});

describe("sync pull", () => {
  it("gives a new device the full current state, without deletions", async () => {
    const { changes } = await pullAll(admin);
    const of = (entity: string) => changes.filter((c) => c.entity === entity);
    expect(of("vehicle").length).toBeGreaterThanOrEqual(110);
    expect(of("vendor")).toHaveLength(4);
    expect(of("branch").length).toBeGreaterThanOrEqual(5);
    expect(of("driver").length).toBeGreaterThanOrEqual(110);
    expect(of("document").length).toBeGreaterThan(100);
    expect(changes.every((c) => c.op === "upsert")).toBe(true);
    // Vehicles arrive as full details, so Vehicle 360 and the edit form work offline.
    expect(of("vehicle")[0]!.record).toMatchObject({ registrationNumber: expect.any(String), version: expect.any(Number), vendor: { id: expect.any(String) } });
    // Only current document versions.
    expect(of("document").every((c) => c.record!.current === true)).toBe(true);
  });

  it("limits a vendor user to their vendor's records", async () => {
    const { changes } = await pullAll(mrfAdmin);
    const vehicles = changes.filter((c) => c.entity === "vehicle");
    expect(vehicles.length).toBeGreaterThanOrEqual(40);
    expect(vehicles.every((c) => (c.record!.vendor as { id: string }).id === vendorId("MRF"))).toBe(true);
    expect(changes.filter((c) => c.entity === "vendor").map((c) => c.id)).toEqual([vendorId("MRF")]);
    expect(changes.some((c) => c.entity === "supplier")).toBe(false); // no supplier.read
  });

  it("gives a driver only their own documents and those of their vehicle", async () => {
    const phone = `${seeds().b.phonePrefix}00001`;
    await t.http().post(`${API}/auth/otp/request`).send({ phone });
    const code = t.sms.sent.filter((m) => m.to === phone).at(-1)!.text.match(/^(\d{6})/)![1];
    const res = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code });
    expect(res.status).toBe(200);
    const driver = { accessToken: res.body.accessToken, refreshCookie: null, me: res.body.me } as Session;

    const { changes } = await pullAll(driver);
    expect(new Set(changes.map((c) => c.entity))).toEqual(new Set(["branch", "document", "trip"]));
    // Only the trips they drive.
    const myId = (driver.me as unknown as { user: { id: string } }).user.id;
    expect(myId).toBeTruthy();
    const tripDrivers = new Set(changes.filter((c) => c.entity === "trip").map((c) => (c.record as { driver: { id: string } | null }).driver?.id));
    expect(tripDrivers.size).toBe(1);
    const owners = new Set(changes.filter((c) => c.entity === "document").map((c) => `${c.record!.ownerType}`));
    expect(owners.has("driver")).toBe(true);
    expect([...owners].every((o) => o === "driver" || o === "vehicle")).toBe(true);
    const ownerIds = new Set(changes.filter((c) => c.entity === "document").map((c) => c.record!.ownerId));
    expect(ownerIds.size).toBeLessThanOrEqual(2);
  });

  it("returns records changed since the cursor", async () => {
    const vehicle = await newVehicle();
    const cursor = await cursorOf(admin);
    const updated = await patch(admin, `/vehicles/${vehicle.id}`, { notes: "Changed online", version: vehicle.version });
    expect(updated.status).toBe(200);

    const { changes } = await pullAll(admin, cursor);
    const change = changes.find((c) => c.entity === "vehicle" && c.id === vehicle.id);
    expect(change).toMatchObject({ op: "upsert", record: { notes: "Changed online", version: vehicle.version + 1 } });
    expect(changes.length).toBeLessThan(20);
  });

  it("removes a vehicle from the old vendor's devices when it moves vendor", async () => {
    const vehicle = await newVehicle("MRF");
    const mrfCursor = await cursorOf(mrfAdmin);
    const milkCursor = await cursorOf(milkAdmin);
    const moved = await patch(admin, `/vehicles/${vehicle.id}`, { vendorId: vendorId("MILK"), version: vehicle.version });
    expect(moved.status).toBe(200);

    const mrf = await pullAll(mrfAdmin, mrfCursor);
    expect(mrf.changes.find((c) => c.id === vehicle.id)).toMatchObject({ op: "delete", record: null });
    const milk = await pullAll(milkAdmin, milkCursor);
    expect(milk.changes.find((c) => c.id === vehicle.id)).toMatchObject({ op: "upsert", record: { vendor: { id: vendorId("MILK") } } });
  });

  it("reports a deleted document as a deletion", async () => {
    const vehicle = await newVehicle();
    const doc = await post(admin, "/documents", { ownerType: "vehicle", ownerId: vehicle.id, docType: "puc", expiresOn: "2027-01-31" });
    const cursor = await cursorOf(admin);
    expect((await t.http().delete(`${API}/documents/${doc.body.id}`).set(bearer(admin))).status).toBe(204);
    const { changes } = await pullAll(admin, cursor);
    expect(changes.find((c) => c.id === doc.body.id)).toMatchObject({ entity: "document", op: "delete" });
    // The vehicle's document alerts changed too.
    expect(changes.find((c) => c.id === vehicle.id)).toMatchObject({ entity: "vehicle", op: "upsert" });
  });

  it("asks the device to resync when its cursor is unknown to the server", async () => {
    const res = await get(admin, "/sync/pull?cursor=999999999");
    expect(res.body).toMatchObject({ resync: true, cursor: 0, changes: [] });
  });

  it("changes the scope hash with the user's access, and keeps it stable otherwise", async () => {
    const a1 = (await get(mrfAdmin, "/sync/status")).body.scopeHash;
    const a2 = (await get(mrfAdmin, "/sync/status")).body.scopeHash;
    const b = (await get(milkAdmin, "/sync/status")).body.scopeHash;
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
  });

  it("still gives a new device the full state after the log is compacted", async () => {
    const vehicle = await newVehicle();
    for (let i = 0; i < 3; i++) {
      const current = await get(admin, `/vehicles/${vehicle.id}`);
      await patch(admin, `/vehicles/${vehicle.id}`, { notes: `Edit ${i}`, version: current.body.version });
    }
    await t.owner.execute(sql`select sync_compact(interval '90 days')`);
    const rows = await t.owner.execute<{ n: number }>(sql`select count(*)::int as n from sync_change_log where entity_id = ${vehicle.id}`);
    expect(rows.rows[0]!.n).toBe(1);
    const { changes } = await pullAll(admin);
    expect(changes.find((c) => c.id === vehicle.id)).toMatchObject({ op: "upsert", record: { notes: "Edit 2" } });
  });

  it("requires authentication", async () => {
    expect((await t.http().get(`${API}/sync/pull`)).status).toBe(401);
  });
});

describe("sync push", () => {
  it("applies a mutation exactly once, however often the device retries", async () => {
    const vehicle = await newVehicle();
    const m = mutation("vehicle.update", vehicle.id, { notes: "Edited offline", version: vehicle.version });
    const first = await push(admin, [m]);
    expect(first.status).toBe(200);
    expect(first.body.results[0]).toMatchObject({ status: "accepted", entity: "vehicle", record: { notes: "Edited offline", version: vehicle.version + 1 } });

    const again = await push(admin, [m]);
    expect(again.body.results[0]).toMatchObject({ status: "accepted", record: { version: vehicle.version + 1 } });
    const audit = await get(admin, `/audit-logs?entityId=${vehicle.id}&limit=50`);
    const updates = (audit.body.items as { action: string }[]).filter((a) => a.action === "vehicle.updated");
    expect(updates).toHaveLength(1);
  });

  it("applies concurrent retries of the same mutation once", async () => {
    const vehicle = await newVehicle();
    const m = mutation("vehicle.update", vehicle.id, { notes: "Raced", version: vehicle.version });
    const [a, b] = await Promise.all([push(admin, [m]), push(admin, [m])]);
    expect([a.body.results[0].status, b.body.results[0].status]).toEqual(["accepted", "accepted"]);
    expect((await get(admin, `/vehicles/${vehicle.id}`)).body.version).toBe(vehicle.version + 1);
  });

  it("reports a conflict with the current record when the server changed meanwhile", async () => {
    const vehicle = await newVehicle();
    await patch(admin, `/vehicles/${vehicle.id}`, { notes: "Changed online", version: vehicle.version });
    const res = await push(admin, [mutation("vehicle.update", vehicle.id, { notes: "Changed offline", version: vehicle.version })]);
    expect(res.body.results[0]).toMatchObject({
      status: "conflict",
      entity: "vehicle",
      record: { notes: "Changed online", version: vehicle.version + 1 },
      problem: { code: "version_conflict", status: 409 },
    });
  });

  it("blocks later changes to a record after one fails, and applies the rest", async () => {
    const a = await newVehicle();
    const b = await newVehicle();
    const res = await push(admin, [
      mutation("vehicle.update", a.id, { notes: "stale", version: a.version + 5 }),
      mutation("vehicle.update", a.id, { odometerKm: "100.0", version: a.version + 6 }),
      mutation("vehicle.update", b.id, { notes: "fine", version: b.version }),
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(["conflict", "blocked", "accepted"]);
  });

  it("rejects commands the user may not perform and invalid payloads", async () => {
    const vehicle = await newVehicle();
    const forbidden = await push(viewer, [mutation("vehicle.update", vehicle.id, { notes: "x", version: vehicle.version })]);
    expect(forbidden.body.results[0]).toMatchObject({ status: "rejected", problem: { status: 403 } });
    const invalid = await push(admin, [mutation("vehicle.update", vehicle.id, { odometerKm: "lots", version: vehicle.version })]);
    expect(invalid.body.results[0]).toMatchObject({ status: "rejected", problem: { code: "validation_failed" } });
    // Out of the user's vendor scope: not found, so rejected.
    const milk = await newVehicle("MILK");
    const hidden = await push(mrfAdmin, [mutation("vehicle.update", milk.id, { notes: "x", version: milk.version })]);
    expect(hidden.body.results[0]).toMatchObject({ status: "rejected", problem: { status: 404 } });
    expect((await get(admin, `/vehicles/${vehicle.id}`)).body.version).toBe(vehicle.version);
  });

  it("does not let a mutation id be reused for a different change", async () => {
    const vehicle = await newVehicle();
    const m = mutation("vehicle.update", vehicle.id, { notes: "first", version: vehicle.version });
    await push(admin, [m]);
    const other = await newVehicle();
    const res = await push(admin, [{ ...m, entityId: other.id, payload: { notes: "second", version: other.version } }]);
    expect(res.body.results[0]).toMatchObject({ status: "rejected", problem: { code: "idempotency_conflict" } });
  });

  it("creates a document with the device's id and edits it in the same batch", async () => {
    const vehicle = await newVehicle();
    const docId = uuidv7();
    const res = await push(admin, [
      mutation("document.create", docId, { ownerType: "vehicle", ownerId: vehicle.id, docType: "permit_state", number: "P-1", expiresOn: "2027-03-31" }),
      mutation("document.update", docId, { number: "P-1A", version: 1 }),
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(["accepted", "accepted"]);
    expect((await get(admin, `/documents/${docId}`)).body).toMatchObject({ id: docId, number: "P-1A", version: 2 });

    const newId = uuidv7();
    const renewed = await push(admin, [mutation("document.renew", newId, { documentId: docId, number: "P-2", expiresOn: "2028-03-31", version: 2 })]);
    expect(renewed.body.results[0]).toMatchObject({ status: "accepted", record: { id: newId, current: true } });
    // Renewing the replaced version again is a conflict that reports the replaced version.
    const twice = await push(admin, [mutation("document.renew", uuidv7(), { documentId: docId, version: 3 })]);
    expect(twice.body.results[0]).toMatchObject({ status: "conflict", record: { id: docId, current: false } });
  });

  it("starts an offline driver assignment when it was made on the device", async () => {
    const vehicle = await newVehicle();
    const driver = await newDriver();
    const occurredAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const res = await push(admin, [mutation("vehicle.assignDriver", vehicle.id, { driverId: driver.id }, occurredAt)]);
    expect(res.body.results[0]).toMatchObject({ status: "accepted", record: { driver: { id: driver.id } } });
    const history = await get(admin, `/vehicles/${vehicle.id}/assignments`);
    expect(history.body[0].startsAt).toBe(occurredAt);

    const ended = await push(admin, [mutation("vehicle.unassignDriver", vehicle.id, { reason: "Shift over" })]);
    expect(ended.body.results[0]).toMatchObject({ status: "accepted", record: { driver: null } });
  });

  it("caps a device clock that runs ahead at the server time", async () => {
    const vehicle = await newVehicle();
    const driver = await newDriver();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const res = await push(admin, [mutation("vehicle.assignDriver", vehicle.id, { driverId: driver.id }, future)]);
    expect(res.body.results[0].status).toBe("accepted");
    const history = await get(admin, `/vehicles/${vehicle.id}/assignments`);
    expect(Date.parse(history.body[0].startsAt)).toBeLessThanOrEqual(Date.now());
  });

  it("validates the batch", async () => {
    expect((await push(admin, [])).status).toBe(422);
    expect((await push(admin, [{ ...mutation("vehicle.update", uuidv7(), {}), command: "vehicle.delete" }])).status).toBe(422);
  });
});
