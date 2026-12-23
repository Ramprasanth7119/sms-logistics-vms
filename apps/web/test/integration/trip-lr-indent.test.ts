/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { uuidv7 } from "@vms/domain";
import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it } from "vitest";
import { backend, buildWorld, signInAll, type Client, type Who, type World } from "./world";

// LR copy proof, indent type and 3PL trips (docs/specs/feat-trip-lr-copy-indent.md).

let world: World;
let as: Record<Who, Client>;
let mrfId: string;
let otherId: string;

const stops = [
  { kind: "pickup", name: "Chennai Port" },
  { kind: "drop", name: "Bengaluru DC" },
];
const trip = (extra: Record<string, unknown> = {}) => ({ vendorId: world.v1, plannedDepartureAt: "2031-03-03T04:30:00.000Z", stops, ...extra });

async function createTrip(who: Client, extra: Record<string, unknown> = {}) {
  const res = await who.call("POST", "/trips", trip(extra));
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data as any;
}

/** The whole signed-URL flow with a few bytes of "image". */
async function uploadCopy(who: Client, tripId: string, name = "lr.jpg") {
  const up = await who.call("POST", "/files/uploads", { ownerType: "trip", ownerId: tripId, fileName: name, contentType: "image/jpeg", sizeBytes: 5 });
  if (up.status !== 200 && up.status !== 201) return { up };
  const { dispatch } = await backend();
  const token = String(up.data.uploadUrl).split("/").pop()!;
  const put = await dispatch(
    new Request(`http://localhost/api/v1/files/blob/${token}`, { method: "PUT", headers: { "content-type": "image/jpeg", "content-length": "5" }, body: new Uint8Array([1, 2, 3, 4, 5]) }),
    ["files", "blob", token],
  );
  expect(put.status).toBe(200);
  const done = await who.call("POST", `/files/${up.data.fileId}/complete`);
  return { up, done };
}

async function xlsx(who: Client, path: string): Promise<ExcelJS.Worksheet> {
  const { dispatch } = await backend();
  const url = new URL(`http://localhost/api/v1${path}`);
  const res = await dispatch(new Request(url, { headers: { authorization: `Bearer ${who.token}`, "x-forwarded-for": "10.0.0.2" } }), url.pathname.replace(/^\/api\/v1\//, "").split("/"));
  expect(res.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await res.arrayBuffer()) as ArrayBuffer);
  return wb.worksheets[0]!;
}

const rowsOf = (ws: ExcelJS.Worksheet) => {
  const head = (ws.getRow(1).values as unknown[]).slice(1).map(String);
  const out: Record<string, unknown>[] = [];
  ws.eachRow((r, i) => {
    if (i === 1) return;
    out.push(Object.fromEntries(head.map((h, j) => [h, (r.values as unknown[])[j + 1]])));
  });
  return out;
};

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const db = await world.db();
  const { doc } = await import("@/server/seed/db");
  const customer = (name: string) => doc("customers", { id: uuidv7(), tenantId: world.tenantA, code: name, name });
  const mrf = customer("MRF");
  const other = customer("Acme Logistics");
  await db.collection("customers").insertMany([mrf as never, other as never]);
  mrfId = mrf._id as string;
  otherId = other._id as string;
});

describe("LR copy of a trip", () => {
  it("is uploaded, audited, listed, and an earlier copy stays as history", async () => {
    const t = await createTrip(as.opsA);
    expect(t.hasLrCopy).toBe(false);

    const first = await uploadCopy(as.opsA, t.id, "first.jpg");
    expect(first.done!.status, JSON.stringify(first.done!.data)).toBe(200);
    const second = await uploadCopy(as.opsA, t.id, "second.jpg");
    expect(second.done!.status).toBe(200);

    const list = await as.opsA.call("GET", `/files?ownerType=trip&ownerId=${t.id}`);
    expect(list.status).toBe(200);
    expect(list.data.map((f: any) => f.fileName)).toEqual(["second.jpg", "first.jpg"]);
    expect(list.data.map((f: any) => f.current)).toEqual([true, false]);
    expect(list.data[0].uploadedById).toBe(world.users.opsA.id);
    expect(list.data[0].uploadedByName).toBeTruthy();

    const db = await world.db();
    const stored = await db.collection("files").find({ ownerType: "trip", ownerId: t.id } as never).toArray();
    expect(stored.map((f) => f.status)).toEqual(["uploaded", "uploaded"]);
    const audits = await db.collection("audit_logs").find({ entityType: "trip", entityId: t.id, action: "trip.lr_copy_uploaded" } as never).toArray();
    expect(audits).toHaveLength(2);

    const row = (await as.opsA.call("GET", "/trips?view=upcoming&limit=200")).data.items.find((x: any) => x.id === t.id);
    expect(row.hasLrCopy).toBe(true);
    expect((await as.opsA.call("GET", `/trips/${t.id}`)).data.hasLrCopy).toBe(true);
  });

  it("refuses no session, a driver, an invalid type, and another tenant's trip", async () => {
    const t = await createTrip(as.opsA);
    const body = { ownerType: "trip", ownerId: t.id, fileName: "lr.jpg", contentType: "image/jpeg", sizeBytes: 5 };
    const { request } = await import("./world");
    expect((await request(null, "POST", "/files/uploads", body)).status).toBe(401);
    expect((await as.driverA.call("POST", "/files/uploads", body)).status).toBe(403);
    expect((await as.driverA.call("GET", `/files?ownerType=trip&ownerId=${t.id}`)).status).toBe(404);
    const bad = await as.opsA.call("POST", "/files/uploads", { ...body, contentType: "text/html" });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.data)).not.toContain("text/html");
    expect((await as.adminB.call("POST", "/files/uploads", body)).status).toBe(404);
    expect((await as.adminB.call("GET", `/files?ownerType=trip&ownerId=${t.id}`)).status).toBe(404);
    expect((await as.opsA.call("GET", `/files?ownerType=vendor&ownerId=${t.id}`)).status).toBe(422);
  });

  it("refuses a read without a session, an upload by a role without trip.update, and an oversize file", async () => {
    const t = await createTrip(as.opsA);
    const body = { ownerType: "trip", ownerId: t.id, fileName: "lr.jpg", contentType: "image/jpeg", sizeBytes: 5 };
    const { request } = await import("./world");
    expect((await request(null, "GET", `/files?ownerType=trip&ownerId=${t.id}`)).status).toBe(401);
    expect((await as.viewerA.call("POST", "/files/uploads", body)).status).toBe(403);
    expect((await as.opsA.call("POST", "/files/uploads", { ...body, sizeBytes: 4 * 1024 * 1024 + 1 })).status).toBe(422);
    const db = await world.db();
    expect(await db.collection("files").countDocuments({ ownerId: t.id } as never)).toBe(0);
  });
});

describe("indent type and 3PL", () => {
  it("default to actual and own, can be set, changed and filtered", async () => {
    const plain = await createTrip(as.opsA);
    expect(plain).toMatchObject({ indentType: "actual", thirdParty: false });
    const extra = await createTrip(as.opsA, { indentType: "additional", thirdParty: true });
    expect(extra).toMatchObject({ indentType: "additional", thirdParty: true });

    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: extra.id } as never)).toMatchObject({ indentType: "additional", thirdParty: true });

    const bad = await as.opsA.call("POST", "/trips", trip({ indentType: "bogus" }));
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.data)).not.toContain("bogus");

    const only3pl = (await as.opsA.call("GET", "/trips?view=upcoming&thirdParty=true&limit=200")).data.items.map((x: any) => x.id);
    expect(only3pl).toContain(extra.id);
    expect(only3pl).not.toContain(plain.id);
    const own = (await as.opsA.call("GET", "/trips?view=upcoming&thirdParty=false&limit=200")).data.items.map((x: any) => x.id);
    expect(own).toContain(plain.id);
    expect(own).not.toContain(extra.id);
    const additional = (await as.opsA.call("GET", "/trips?view=upcoming&indentType=additional&limit=200")).data.items.map((x: any) => x.id);
    expect(additional).toContain(extra.id);
    expect(additional).not.toContain(plain.id);

    // A trip made before the fields existed counts as actual and own.
    const old = await createTrip(as.opsA);
    await db.collection("trips").updateOne({ _id: old.id } as never, { $unset: { indentType: "", thirdParty: "" } });
    const oldRow = (await as.opsA.call("GET", `/trips/${old.id}`)).data;
    expect(oldRow).toMatchObject({ indentType: "actual", thirdParty: false });
    expect((await as.opsA.call("GET", "/trips?view=upcoming&thirdParty=false&limit=200")).data.items.map((x: any) => x.id)).toContain(old.id);

    const patched = await as.opsA.call("PATCH", `/trips/${plain.id}`, { version: plain.version, indentType: "additional", thirdParty: true });
    expect(patched.status, JSON.stringify(patched.data)).toBe(200);
    expect(patched.data).toMatchObject({ indentType: "additional", thirdParty: true });
  });

  it("are exported: TYPE in the indent sheet, Indent Type and 3PL in the booking sheet", async () => {
    const day = "2031-04-07";
    const at = `${day}T04:30:00.000Z`;
    await createTrip(as.adminA, { customerId: mrfId, plannedDepartureAt: at });
    await createTrip(as.adminA, { customerId: mrfId, plannedDepartureAt: at, indentType: "additional", thirdParty: true });
    const rows = rowsOf(await xlsx(as.adminA, `/exports/indent?from=${day}&to=${day}`));
    expect(rows.map((r) => r.TYPE).sort()).toEqual(["ACTUAL", "ADDITIONAL"]);
    expect(rows.find((r) => r.TYPE === "ADDITIONAL")!["3PL"]).toBe("YES");
    expect(rows.find((r) => r.TYPE === "ACTUAL")!["3PL"]).toBeFalsy();
  });
});

describe("Actual vs additional counts", () => {
  it("count per week and per month and customer, with totals", async () => {
    // Monday 2031-06-02 and Sunday 2031-06-08 are one week; Monday 2031-06-09 starts the next.
    const mk = (date: string, extra: Record<string, unknown>) => createTrip(as.adminA, { plannedDepartureAt: `${date}T06:00:00.000Z`, ...extra });
    await mk("2031-06-02", { customerId: otherId });
    await mk("2031-06-08", { customerId: otherId, indentType: "additional" });
    await mk("2031-06-09", { customerId: otherId, indentType: "additional" });
    await mk("2031-06-10", {});
    const cancelled = await mk("2031-06-11", { customerId: otherId });
    expect((await as.adminA.call("POST", `/trips/${cancelled.id}/cancel`, { reason: "test", version: cancelled.version })).status).toBe(200);

    const weekly = await as.adminA.call("GET", "/reports/indent_counts_weekly?from=2031-06-01&to=2031-06-30");
    expect(weekly.status, JSON.stringify(weekly.data)).toBe(200);
    expect(weekly.data.columns.map((c: any) => c.key)).toEqual(["period", "customer", "actual", "additional", "total"]);
    const w = (period: string, customer: string) => weekly.data.rows.find((r: any) => r.period === period && r.customer === customer);
    expect(w("2031-06-02", "Acme Logistics")).toMatchObject({ actual: 1, additional: 1, total: 2 });
    expect(w("2031-06-09", "Acme Logistics")).toMatchObject({ actual: 0, additional: 1, total: 1 });
    expect(w("2031-06-09", "(No customer)")).toMatchObject({ actual: 1, additional: 0 });
    expect(weekly.data.totals).toMatchObject({ actual: 2, additional: 2, total: 4 });

    const monthly = await as.adminA.call("GET", "/reports/indent_counts_monthly?from=2031-06-01&to=2031-06-30");
    expect(monthly.status).toBe(200);
    expect(monthly.data.rows.find((r: any) => r.period === "2031-06" && r.customer === "Acme Logistics")).toMatchObject({ actual: 1, additional: 2, total: 3 });
    const filtered = await as.adminA.call("GET", `/reports/indent_counts_monthly?from=2031-06-01&to=2031-06-30&customerId=${otherId}`);
    expect(filtered.data.rows.every((r: any) => r.customer === "Acme Logistics")).toBe(true);

    // The existing xlsx export covers the new reports and a role without trip access cannot run them.
    const sheet = await xlsx(as.adminA, "/reports/indent_counts_weekly/export?from=2031-06-01&to=2031-06-30&format=xlsx");
    expect(sheet.rowCount).toBeGreaterThan(4);
    expect((await as.driverA.call("GET", "/reports/indent_counts_weekly")).status).toBe(403);
    expect((await as.adminB.call("GET", "/reports/indent_counts_weekly?from=2031-06-01&to=2031-06-30")).data.rows).toEqual([]);
  });
});

describe("LR copy is required to complete a trip", () => {
  /** An arrived trip, ready to be completed (no vehicle: only the step itself is under test). */
  async function arrivedTrip(code: string) {
    const db = await world.db();
    const { doc } = await import("@/server/seed/db");
    const t = doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status: "arrived", startedAt: new Date(Date.now() - 7_200_000), arrivedAt: new Date(Date.now() - 3_600_000) });
    await db.collection("trips").insertOne(t as never);
    return { id: t._id as string, version: t.version as number };
  }

  it("refuses completing without a copy, then allows it once a copy is uploaded", async () => {
    const t = await arrivedTrip("TRP-LRREQ-1");
    const refused = await as.opsA.call("POST", `/trips/${t.id}/complete`, { version: t.version });
    expect(refused.status).toBe(409);
    expect(refused.data.detail).toBe("Upload the LR copy before completing this trip.");
    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: t.id as never })).toMatchObject({ status: "arrived", version: t.version });

    expect((await uploadCopy(as.opsA, t.id)).done!.status).toBe(200);
    const ok = await as.opsA.call("POST", `/trips/${t.id}/complete`, { version: t.version });
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(ok.data.status).toBe("completed");
  });
});
