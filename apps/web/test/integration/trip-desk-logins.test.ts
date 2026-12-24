import argon2 from "argon2";
import ExcelJS from "exceljs";
import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { requestContext, type AuthContext } from "@/server/core/context";
import { backend, buildWorld, PASSWORD, signIn, signInAll, type Client, type Who, type World } from "./world";

// Operations Head and Trip Desk logins (docs/specs/feat-trip-desk-logins.md, with section 7a).

interface TripV {
  id: string;
  code: string;
  version: number;
  status: string;
  lrNumber: string | null;
  hasLrCopy: boolean;
  thirdParty: boolean;
  customer: { id: string; name: string } | null;
  vehicle: { id: string; registrationNumber: string } | null;
  vendor: { id: string; name: string };
  incomeAmount: string | null;
  rateType?: string | null;
  rateAmount?: string | null;
  billing?: { status: string; unbilledReason: string | null; unbilledNote: string | null; invoiceNumber: string | null; billDate: string | null; creditDays: number | null; dueDate: string | null; paidDate: string | null; daysLeft: number | null };
  stops: { id: string; name: string }[];
  events: { type: string; actorName: string | null }[];
}
interface PageV {
  items: TripV[];
  nextCursor: string | null;
}
interface ProblemV {
  title?: string;
  detail?: string;
  errors?: { path: string; message: string }[];
}
interface UserV {
  membershipId: string;
  version: number;
  status: string;
  role: { key: string };
  customers: { id: string; name: string }[];
}
interface DeskVehicle {
  id: string;
  registrationNumber: string;
  ownerId: string;
  defaultDriverId: string | null;
  defaultDriverName: string | null;
  busy: boolean;
}

let world: World;
let as: Record<Who, Client>;
const c: Record<string, string> = {}; // customer ids
const veh: Record<string, string> = {}; // vehicle registration -> id
const t: Record<string, TripV> = {}; // seeded trips by label
const who: Record<string, Client> = {};
const ids: Record<string, string> = {};
let smsVendor = "";
let driverApollo = "";
let driverFree = "";
let tripOfTenantB = "";

const AMOUNT = "987654.32";
const RATE = "123456.78";
const stops = [
  { kind: "pickup", name: "Chennai Port" },
  { kind: "drop", name: "Bengaluru DC" },
];
const planned = "2027-01-10T04:30:00.000Z";

async function insertLogin(name: string, roleKey: string, scope: string, customerIds: string[] | undefined, tenantId = world.tenantA) {
  const db = await world.db();
  const role = (await db.collection("roles").find({ tenantId: null }).toArray()).find((r) => r.key === roleKey)!;
  const userId = uuidv7();
  const email = `${name}@example.test`;
  const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  await db.collection("users").insertOne({ _id: userId, id: userId, name, email, passwordHash: hash, passwordChangedAt: new Date(), status: "active", mfaEnabled: false, createdAt: new Date(), updatedAt: new Date() } as never);
  const membershipId = uuidv7();
  await db.collection("memberships").insertOne({ _id: membershipId, id: membershipId, tenantId, userId, roleId: role._id, scopeType: scope, status: "active", vendorIds: [], ...(customerIds ? { customerIds } : {}), version: 1, createdAt: new Date(), updatedAt: new Date() } as never);
  who[name] = await signIn(email);
  ids[name] = userId;
  return { userId, membershipId };
}

async function create(by: Client, body: Record<string, unknown>) {
  const r = await by.call<TripV & ProblemV>("POST", "/trips", { plannedDepartureAt: planned, stops, ...body });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data;
}

async function act(by: Client, trip: TripV, action: string) {
  const r = await by.call<TripV & ProblemV>("POST", `/trips/${trip.id}/${action}`, { version: trip.version });
  expect(r.status, `${action}: ${JSON.stringify(r.data)}`).toBe(200);
  return r.data;
}

async function raw(by: Client, path: string) {
  const { dispatch } = await backend();
  const url = new URL(`http://localhost/api/v1${path}`);
  return dispatch(new Request(url, { headers: { authorization: `Bearer ${by.token}`, "x-forwarded-for": "10.0.0.2" } }), url.pathname.replace(/^\/api\/v1\//, "").split("/"));
}

async function xlsxRows(by: Client, path: string): Promise<{ header: string[]; rows: string[][] }> {
  const res = await raw(by, path);
  expect(res.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await res.arrayBuffer()) as ArrayBuffer);
  const out: string[][] = [];
  wb.worksheets[0]!.eachRow((row) => out.push((row.values as unknown[]).slice(1).map((v) => String(v ?? ""))));
  return { header: out[0]!, rows: out.slice(1) };
}

/** The whole signed-URL flow with a few bytes of "image". */
async function uploadCopy(by: Client, tripId: string) {
  const up = await by.call<{ fileId: string; uploadUrl: string } & ProblemV>("POST", "/files/uploads", { ownerType: "trip", ownerId: tripId, fileName: "lr.jpg", contentType: "image/jpeg", sizeBytes: 5 });
  if (up.status !== 200 && up.status !== 201) return { up };
  const { dispatch } = await backend();
  const token = up.data.uploadUrl.split("/").pop()!;
  const put = await dispatch(new Request(`http://localhost/api/v1/files/blob/${token}`, { method: "PUT", headers: { "content-type": "image/jpeg", "content-length": "5" }, body: new Uint8Array([1, 2, 3, 4, 5]) }), ["files", "blob", token]);
  expect(put.status).toBe(200);
  const done = await by.call<ProblemV>("POST", `/files/${up.data.fileId}/complete`);
  return { up, done };
}

const codes = (r: { data: PageV }) => r.data.items.map((x) => x.code).sort();
const text = (r: { data: unknown }) => JSON.stringify(r.data);

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const db = await world.db();
  const { doc } = await backend();
  const insert = async (table: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const d = { ...doc(table as never, values, new Date()), ...extra };
    await db.collection(table).insertOne(d as never);
    return d._id as string;
  };
  const customer = (code: string, parent: string | null, tenantId = world.tenantA) => insert("customers", { id: uuidv7(), tenantId, code, name: code, billingAddress: { country: "IN" } }, { parentCustomerId: parent });
  c.MRF = await customer("MRF", null);
  c.APOLLO = await customer("APOLLO", null);
  c.APOLLO_DC = await customer("APOLLO-DC", c.APOLLO!);
  c.MILK = await customer("MILK", null); // a main client since 2026-12-22 (lib/clients.ts)
  c.KAVERI = await customer("KAVERI TRANSPORT", null); // a 3PL client
  c.QUIET = await customer("QUIET", null); // never has a trip
  c.OTHER_TENANT = await customer("MRF", null, world.tenantB);

  smsVendor = await insert("vendors", { id: uuidv7(), tenantId: world.tenantA, code: "SMS", name: "SMS Logistics" });
  const driver = (code: string, vendorId: string) =>
    insert("drivers", { id: uuidv7(), tenantId: world.tenantA, vendorId, code, name: `Driver ${code}`, phone: `+9190000${code.padStart(5, "0")}`, licenseNumber: `TN${code}`, licenseExpiry: "2030-01-01" });
  driverApollo = await driver("11", smsVendor);
  driverFree = await driver("12", smsVendor);
  const driverMrf = await driver("13", smsVendor);
  const truck = async (reg: string, vendorId: string, defaultDriver: string | null) => {
    const id = await insert("vehicles", { id: uuidv7(), tenantId: world.tenantA, vendorId, registrationNumber: reg, vehicleType: "truck" });
    veh[reg] = id;
    if (defaultDriver) await insert("vehicle_driver_assignments", { id: uuidv7(), tenantId: world.tenantA, vendorId, vehicleId: id, driverId: defaultDriver, startsAt: new Date("2026-01-01") });
  };
  await truck("TN01AB1234", smsVendor, driverApollo); // busy on an Apollo trip
  await truck("TN02CD5678", smsVendor, driverFree);
  await truck("TN09EF0001", smsVendor, driverMrf);
  await truck("TN36BS0013", world.v1, world.drivers.a);

  // Trips are made through the API as the Operations Manager (the real create path).
  const ops = as.opsA;
  const make = async (label: string, body: Record<string, unknown>) => {
    t[label] = await create(ops, { vendorId: smsVendor, ...body });
  };
  await make("MRF1", { customerId: c.MRF, lrNumber: "LR-MRF-1", notes: "first" });
  await make("MRF2", { customerId: c.MRF });
  await make("MRF3", { customerId: c.MRF, lrNumber: "LR-MRF-3", rateType: "fixed", rateAmount: AMOUNT, vehicleId: veh.TN02CD5678, driverId: driverFree });
  await make("APO1", { customerId: c.APOLLO, lrNumber: "LR-APO-1", vehicleId: veh.TN01AB1234, driverId: driverApollo });
  await make("APO2", { customerId: c.APOLLO });
  await make("DC1", { customerId: c.APOLLO_DC });
  await make("TPL1", { customerId: c.MRF, thirdParty: true });
  await make("NOCUST", {});
  // MRF3 runs and completes; finance has billed it with an invoice number and a note.
  // completing needs the LR copy
  expect((await uploadCopy(ops, t.MRF3!.id)).done!.status).toBe(200);
  t.MRF3 = await act(ops, await act(ops, await act(ops, t.MRF3!, "start"), "arrive"), "complete");
  await db.collection("trips").updateOne(
    { _id: t.MRF3!.id as never },
    { $set: { rateAmount: RATE, billing: { status: "unbilled", unbilledReason: "other", unbilledNote: "Waiting for the LR copy SECRET", billDate: null, invoiceNumber: "SMS-77", creditDays: 15, dueDate: "2026-12-25", paidDate: null, source: "manual" } } },
  );
  t.MRF3 = (await ops.call<TripV>("GET", `/trips/${t.MRF3!.id}`)).data;

  const b = await insert("trips", { id: uuidv7(), tenantId: world.tenantB, vendorId: uuidv7(), code: "TRP-B-1", status: "scheduled", customerId: c.OTHER_TENANT });
  tripOfTenantB = b;

  await insertLogin("deskmrf", "trip_desk", "desk", [c.MRF!]);
  await insertLogin("deskapollo", "trip_desk", "desk", [c.APOLLO!]);
  await insertLogin("deskdc", "trip_desk", "desk", [c.APOLLO_DC!]);
  await insertLogin("deskmilk", "trip_desk", "desk", [c.MILK!]);
  await insertLogin("desk3pl", "trip_desk", "desk", [c.KAVERI!]);
  await insertLogin("deskquiet", "trip_desk", "desk", [c.QUIET!]);
  await insertLogin("desknone", "trip_desk", "desk", []);
  await insertLogin("deskmissing", "trip_desk", "desk", undefined);
  await insertLogin("head", "department_admin", "tenant", undefined);
});

describe("rejects signed-out", () => {
  it("answers 401 on the desk routes", async () => {
    const { request } = await import("./world");
    expect((await request(null, "GET", "/desk/vehicles")).status).toBe(401);
    expect((await request(null, "GET", "/desk/trips/export")).status).toBe(401);
  });
});

describe("sees and changes only its clients", () => {
  it("lists only its own trips, in every view", async () => {
    for (const view of ["active", "upcoming", "history", "all"]) {
      const r = await who.deskmrf!.call<PageV>("GET", `/trips?view=${view}`);
      expect(r.status).toBe(200);
      for (const code of codes(r)) expect(["MRF1", "MRF2", "MRF3"].map((k) => t[k]!.code), view).toContain(code);
    }
    expect(codes(await who.deskmrf!.call<PageV>("GET", "/trips?view=all"))).toEqual(["MRF1", "MRF2", "MRF3"].map((k) => t[k]!.code).sort());
  });

  it("cannot widen the list with query parameters", async () => {
    const r = await who.deskmrf!.call<PageV>("GET", `/trips?view=all&customerId=${c.APOLLO}&vendorId=${world.v2}&thirdParty=true&search=APO`);
    expect(r.data.items).toEqual([]);
    expect(codes(await who.deskmrf!.call<PageV>("GET", `/trips?view=all&tenantId=${world.tenantB}`))).toHaveLength(3);
  });

  it("finds a trip by its vehicle number (spaces and dashes ignored) without showing another client's trips", async () => {
    // TN02CD5678 carries MRF3; TN01AB1234 carries an Apollo trip.
    expect(codes(await who.deskmrf!.call<PageV>("GET", "/trips?view=all&search=tn02-cd 5678"))).toEqual([t.MRF3!.code]);
    expect(codes(await who.deskmrf!.call<PageV>("GET", "/trips?view=all&search=TN01AB1234"))).toEqual([]);
    expect(codes(await who.deskapollo!.call<PageV>("GET", "/trips?view=all&search=TN01AB1234"))).toEqual([t.APO1!.code]);
    expect(codes(await who.deskapollo!.call<PageV>("GET", "/trips?view=all&search=TN02CD5678"))).toEqual([]);
    expect(codes(await who.head!.call<PageV>("GET", "/trips?view=all&search=TN02CD5678"))).toEqual([t.MRF3!.code]);
  });

  it("gets 404 for an Apollo trip on every route it can reach, and nothing changes", async () => {
    const apo = t.APO1!;
    const db = await world.db();
    const before = await db.collection("trips").findOne({ _id: apo.id as never });
    const calls: [string, string, unknown][] = [
      ["GET", `/trips/${apo.id}`, undefined],
      ["PATCH", `/trips/${apo.id}`, { version: apo.version, notes: "changed by MRF" }],
      ["POST", `/trips/${apo.id}/assign`, { version: apo.version, vehicleId: veh.TN09EF0001 }],
      ...["schedule", "unassign", "dispatch", "start", "arrive", "complete"].map((a): [string, string, unknown] => ["POST", `/trips/${apo.id}/${a}`, { version: apo.version }]),
      ["POST", `/trips/${apo.id}/stops/${apo.stops[0]!.id}`, { action: "arrive" }],
      ["GET", `/files?ownerType=trip&ownerId=${apo.id}`, undefined],
      ["POST", "/files/uploads", { ownerType: "trip", ownerId: apo.id, fileName: "x.jpg", contentType: "image/jpeg", sizeBytes: 5 }],
    ];
    for (const [method, path, body] of calls) {
      const r = await who.deskmrf!.call(method, path, body);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect(await db.collection("trips").findOne({ _id: apo.id as never })).toEqual(before);
    expect(await db.collection("trip_events").countDocuments({ tripId: apo.id as never, type: { $in: ["updated", "start", "complete"] } })).toBe(0);
    expect(await db.collection("files").countDocuments({ ownerId: apo.id as never })).toBe(0);
  });

  it("hides 3PL trips and trips without a client, even when the client is its own", async () => {
    for (const k of ["TPL1", "NOCUST"]) {
      expect((await who.deskmrf!.call("GET", `/trips/${t[k]!.id}`)).status, k).toBe(404);
      expect((await who.deskmrf!.call("PATCH", `/trips/${t[k]!.id}`, { version: 1, notes: "x" })).status, k).toBe(404);
    }
  });

  it("builds places, stats and the Excel from its own trips only", async () => {
    const places = await who.deskmrf!.call<{ name: string }[]>("GET", "/trips/places");
    expect(places.status).toBe(200);
    const apolloOnly = await who.deskapollo!.call<{ name: string }[]>("GET", "/trips/places");
    expect(apolloOnly.status).toBe(200);
    const { header, rows } = await xlsxRows(who.deskmrf!, "/desk/trips/export?view=all");
    expect(header).toEqual(["Trip no", "Date", "Client", "Type", "LR no", "Vehicle no", "Driver", "From", "To", "Status", "Reached", "Payment status", "Due date"]);
    const flat = rows.map((r) => r[0]);
    expect(flat.sort()).toEqual(["MRF1", "MRF2", "MRF3"].map((k) => t[k]!.code).sort());
    const stats = await who.deskmrf!.call<{ scheduled: number }>("GET", "/trips/stats");
    expect(stats.status).toBe(200);
    expect(stats.data.scheduled).toBe(2);
  });

  it("writes the Excel times in Indian time, as real dates", async () => {
    const db = await world.db();
    const one = { _id: t.MRF2!.id as never };
    const before = await db.collection("trips").findOne(one);
    // 02:00 on 5 January in India is still 4 January in UTC.
    await db.collection("trips").updateOne(one, { $set: { plannedDepartureAt: new Date("2026-01-04T20:30:00Z") } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await (await raw(who.deskmrf!, "/desk/trips/export?view=all")).arrayBuffer()) as ArrayBuffer);
    await db.collection("trips").updateOne(one, { $set: { plannedDepartureAt: before!.plannedDepartureAt } });
    const ws = wb.worksheets[0]!;
    let cell: unknown;
    ws.eachRow((row) => {
      if (row.getCell(1).value === t.MRF2!.code) cell = row.getCell(2).value;
    });
    expect(cell).toEqual(new Date("2026-01-05T02:00:00Z"));
  });

  it("each scoped collection hides other clients' rows and refuses unnamed collections (defence in depth)", async () => {
    const { col } = await backend();
    const auth = (customerIds: string[]): AuthContext => ({ userId: "u", userName: "u", sessionId: "s", isPlatformAdmin: false, mfaVerified: true, tenantId: world.tenantA, membershipId: "m", roleKey: "trip_desk", scope: "desk", vendorIds: [], customerIds, permissions: new Set() });
    const run = <R>(a: AuthContext, fn: () => Promise<R>) => requestContext.run({ correlationId: "t", ip: null, userAgent: null, dataMode: "live", auth: a }, fn);
    expect(await run(auth([c.MRF!]), () => col("trips").countDocuments({}))).toBe(3);
    expect(await run(auth([]), () => col("trips").countDocuments({}))).toBe(0);
    expect(await run(auth([c.MRF!]), () => col("trip_stops").countDocuments({ tripId: t.APO1!.id }))).toBe(0);
    expect(await run(auth([c.MRF!]), () => col("customers").countDocuments({}))).toBe(1);
    for (const other of ["invoices", "finance_entries", "notification_deliveries", "geofences", "lane_rates", "driver_advances", "memberships"]) {
      expect(await run(auth([c.MRF!]), () => col(other).countDocuments({})), other).toBe(0);
    }
    await expect(run(auth([c.MRF!]), () => col("trips").updateOne({ _id: t.MRF1!.id }, { $set: { customerId: c.APOLLO } }))).rejects.toMatchObject({ status: 403 });
    await expect(run(auth([c.MRF!]), () => col("trips").deleteOne({ _id: t.MRF1!.id }))).rejects.toMatchObject({ status: 403 });
    await expect(run(auth([c.MRF!]), () => col("vehicles").insertOne({ id: uuidv7(), tenantId: world.tenantA, registrationNumber: "X" }))).rejects.toMatchObject({ status: 403 });
    await expect(run(auth([c.MRF!]), () => col("finance_entries").insertOne({ id: uuidv7(), tenantId: world.tenantA }))).rejects.toMatchObject({ status: 403 });
  });
});

describe("creates only for its clients", () => {
  const body = (extra: Record<string, unknown>) => ({ plannedDepartureAt: planned, stops, ...extra });
  it("refuses the Apollo customer, no customer and 3PL, and stores nothing", async () => {
    const db = await world.db();
    const before = await db.collection("trips").countDocuments({});
    for (const extra of [{ customerId: c.APOLLO }, {}, { customerId: null }, { customerId: c.MRF, thirdParty: true }, { customerId: c.OTHER_TENANT }]) {
      const r = await who.deskmrf!.call<ProblemV>("POST", "/trips", body(extra));
      expect(r.status, JSON.stringify(extra)).toBe(422);
    }
    expect(await db.collection("trips").countDocuments({})).toBe(before);
  });

  it("creates an MRF trip, owned by the own fleet, with the audit row and timeline under its own user id", async () => {
    const r = await who.deskmrf!.call<TripV>("POST", "/trips", body({ customerId: c.MRF, lrNumber: "LR-NEW-1", indentType: "additional" }));
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const db = await world.db();
    const stored = await db.collection("trips").findOne({ _id: r.data.id as never });
    expect(stored).toMatchObject({ customerId: c.MRF, vendorId: smsVendor, thirdParty: false, createdBy: ids.deskmrf, updatedBy: ids.deskmrf, indentType: "additional", status: "scheduled" });
    const audit = await db.collection("audit_logs").findOne({ action: "trip.created", entityId: r.data.id as never });
    expect(audit).toMatchObject({ actorId: ids.deskmrf, actorType: "user" });
    expect(await db.collection("trip_events").countDocuments({ tripId: r.data.id as never })).toBeGreaterThan(0);
    expect((await who.deskmrf!.call<PageV>("GET", `/trips?view=all&search=LR-NEW-1`)).data.items).toHaveLength(1);
  });

  it("takes the truck owner from the chosen truck and refuses a different one", async () => {
    const r = await who.deskmrf!.call<TripV>("POST", "/trips", body({ customerId: c.MRF, vehicleId: veh.TN36BS0013, driverId: world.drivers.a }));
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: r.data.id as never })).toMatchObject({ vendorId: world.v1, vehicleId: veh.TN36BS0013, status: "assigned" });
    expect((await who.deskmrf!.call("POST", `/trips/${r.data.id}/unassign`, { version: r.data.version })).status).toBe(200);
    const bad = await who.deskmrf!.call("POST", "/trips", body({ customerId: c.MRF, vendorId: world.v2 }));
    expect(bad.status).toBe(422);
  });

  it("refuses an LR number used by a hidden trip without naming it", async () => {
    const r = await who.deskmrf!.call<ProblemV>("POST", "/trips", body({ customerId: c.MRF, lrNumber: "LR-APO-1" }));
    expect(r.status).toBe(409);
    expect(text(r)).not.toContain(t.APO1!.code);
    expect(text(r)).toMatch(/already used on another trip/);
  });

  it("refuses to move a trip to a client it does not have, or to the truck owner field", async () => {
    const mine = t.MRF2!;
    for (const patch of [{ customerId: c.APOLLO }, { customerId: null }, { thirdParty: true }, { vendorId: world.v1 }]) {
      const r = await who.deskmrf!.call("PATCH", `/trips/${mine.id}`, { version: mine.version, ...patch });
      expect(r.status, JSON.stringify(patch)).toBe(422);
    }
    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: mine.id as never })).toMatchObject({ customerId: c.MRF, thirdParty: false, vendorId: smsVendor, version: mine.version });
  });
});

describe("refuses a truck busy on a hidden trip", () => {
  it("answers 409 without the trip code, keeps the trip scheduled, and lists the truck as busy", async () => {
    const mine = t.MRF2!;
    const r = await who.deskmrf!.call<ProblemV>("POST", `/trips/${mine.id}/assign`, { version: mine.version, vehicleId: veh.TN01AB1234 });
    expect(r.status).toBe(409);
    expect(r.data.detail).toBe("TN01AB1234 is busy on another trip");
    expect(text(r)).not.toContain(t.APO1!.code);
    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: mine.id as never })).toMatchObject({ status: "scheduled", vehicleId: null, version: mine.version });

    const list = (await who.deskmrf!.call<DeskVehicle[]>("GET", "/desk/vehicles")).data;
    expect(list.find((v) => v.registrationNumber === "TN01AB1234")).toMatchObject({ busy: true, defaultDriverId: driverApollo });
    expect(list.find((v) => v.registrationNumber === "TN09EF0001")).toMatchObject({ busy: false });
    expect(JSON.stringify(list)).not.toContain(t.APO1!.code);
  });

  it("refuses a driver busy on a hidden trip, also an assigned one, without the trip code", async () => {
    const mine = t.MRF2!;
    const r = await who.deskmrf!.call<ProblemV>("POST", `/trips/${mine.id}/assign`, { version: mine.version, vehicleId: veh.TN09EF0001, driverId: driverApollo });
    expect(r.status).toBe(409);
    expect(text(r)).not.toContain(t.APO1!.code);
    expect(r.data.detail).toMatch(/busy on another trip/);
    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: mine.id as never })).toMatchObject({ status: "scheduled", vehicleId: null });
  });

  it("keeps today's message, with the code, for the Operations Manager", async () => {
    const r = await as.opsA.call<ProblemV>("POST", `/trips/${t.MRF2!.id}/assign`, { version: t.MRF2!.version, vehicleId: veh.TN01AB1234 });
    expect(r.status).toBe(409);
    expect(text(r)).toContain(t.APO1!.code);
  });

  it("assigns a free truck of another owner, and the trip follows the truck's owner", async () => {
    const mine = (await who.deskmrf!.call<TripV>("GET", `/trips/${t.MRF2!.id}`)).data;
    const r = await who.deskmrf!.call<TripV>("POST", `/trips/${mine.id}/assign`, { version: mine.version, vehicleId: veh.TN36BS0013, driverId: world.drivers.b });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ status: "assigned", vehicle: { registrationNumber: "TN36BS0013" }, vendor: { id: world.v1 } });
    // Unassign to leave the trip as it was for the tests after this one.
    const back = await who.deskmrf!.call<TripV>("POST", `/trips/${mine.id}/unassign`, { version: r.data.version });
    expect(back.status).toBe(200);
    t.MRF2 = back.data;
    // The timeline names the owner the trip has now, not the one it had before.
    expect(await (await world.db()).collection("trip_events").findOne({ tripId: mine.id as never, type: "assign" })).toMatchObject({ vendorId: world.v1 });
  });

  it("serves two desks fairly: the second one to take the same truck gets 409", async () => {
    const a = (await who.deskmrf!.call<TripV>("GET", `/trips/${t.MRF1!.id}`)).data;
    const b = await create(who.deskmrf!, { customerId: c.MRF });
    const first = await who.deskmrf!.call("POST", `/trips/${a.id}/assign`, { version: a.version, vehicleId: veh.TN09EF0001 });
    expect(first.status).toBe(200);
    const second = await who.deskmrf!.call<ProblemV>("POST", `/trips/${b.id}/assign`, { version: b.version, vehicleId: veh.TN09EF0001 });
    expect(second.status).toBe(409);
    expect(second.data.detail).toBe("TN09EF0001 is busy on another trip");
    const busyFlag = (await who.deskmrf!.call<DeskVehicle[]>("GET", `/desk/vehicles?tripId=${a.id}`)).data.find((v) => v.registrationNumber === "TN09EF0001");
    expect(busyFlag?.busy).toBe(false);
    const un = await who.deskmrf!.call<TripV>("POST", `/trips/${a.id}/unassign`, { version: (first.data as TripV).version });
    expect(un.status).toBe(200);
    t.MRF1 = un.data;
  });
});

describe("runs a trip from start to LR copy", () => {
  it("assigns, starts, completes, uploads the LR copy and reads the payment status", async () => {
    const mine = await create(who.deskmrf!, { customerId: c.MRF, lrNumber: "LR-FLOW-1" });
    const assigned = (await who.deskmrf!.call<TripV>("POST", `/trips/${mine.id}/assign`, { version: mine.version, vehicleId: veh.TN09EF0001 })).data;
    expect(assigned.status).toBe("assigned");
    // an income on the trip is posted to the books when it completes, also by the desk
    const db = await world.db();
    await db.collection("trips").updateOne({ _id: mine.id as never }, { $set: { incomeAmount: AMOUNT, rateType: "fixed", rateAmount: AMOUNT } });
    const started = await act(who.deskmrf!, assigned, "start");
    const arrived = await act(who.deskmrf!, started, "arrive");
    // completing is refused until the LR copy is uploaded
    const refused = await who.deskmrf!.call<ProblemV>("POST", `/trips/${mine.id}/complete`, { version: arrived.version });
    expect(refused.status).toBe(409);
    expect(refused.data.detail).toBe("Upload the LR copy before completing this trip.");
    const up = await uploadCopy(who.deskmrf!, mine.id);
    expect(up.done!.status, JSON.stringify(up.done!.data)).toBe(200);
    const done = await act(who.deskmrf!, arrived, "complete");
    expect(done.status).toBe("completed");
    expect(await db.collection("finance_entries").countDocuments({ tripId: mine.id as never, source: "trip" })).toBe(1);
    expect(await db.collection("trips").findOne({ _id: mine.id as never })).toMatchObject({ status: "completed", updatedBy: ids.deskmrf });
    expect(text({ data: done })).not.toContain(AMOUNT);

    expect((await who.deskmrf!.call<TripV>("GET", `/trips/${mine.id}`)).data.hasLrCopy).toBe(true);
    const files = await who.deskmrf!.call<{ id: string }[]>("GET", `/files?ownerType=trip&ownerId=${mine.id}`);
    expect(files.data).toHaveLength(1);
    expect((await who.deskmrf!.call("GET", `/files/${files.data[0]!.id}/download-url`)).status).toBe(200);
    expect(await db.collection("audit_logs").countDocuments({ action: "trip.lr_copy_uploaded", entityId: mine.id as never, actorId: ids.deskmrf as never })).toBe(1);
    // the Apollo desk cannot open or list that file
    expect((await who.deskapollo!.call("GET", `/files/${files.data[0]!.id}/download-url`)).status).toBe(404);
    expect((await who.deskapollo!.call("GET", `/files?ownerType=trip&ownerId=${mine.id}`)).status).toBe(404);
  });

  it("refuses files for vehicles and drivers and uploads on hidden trips", async () => {
    const bad = (ownerType: string, ownerId: string) => who.deskmrf!.call("POST", "/files/uploads", { ownerType, ownerId, fileName: "x.jpg", contentType: "image/jpeg", sizeBytes: 5 });
    expect((await bad("vehicle", veh.TN09EF0001!)).status).toBe(404);
    expect((await bad("driver", driverFree)).status).toBe(404);
    expect((await bad("vendor", smsVendor)).status).toBe(404);
    expect((await bad("trip", t.APO1!.id)).status).toBe(404);
    const db = await world.db();
    expect(await db.collection("files").countDocuments({ ownerType: { $ne: "trip" } })).toBe(0);
  });

  it("cannot cancel, abort, hold, resume or swap the truck", async () => {
    const mine = t.MRF1!;
    for (const a of ["cancel", "abort", "hold", "resume", "swap-vehicle"]) {
      expect((await who.deskmrf!.call("POST", `/trips/${mine.id}/${a}`, { version: mine.version, reason: "x" })).status, a).toBe(403);
    }
  });
});

describe("shows no amounts", () => {
  const SECRETS = [AMOUNT, RATE, "SMS-77", "SECRET"];
  const scan = (label: string, value: unknown) => {
    const s = JSON.stringify(value);
    for (const secret of SECRETS) expect(s.includes(secret), `${label} leaks ${secret}`).toBe(false);
  };

  it("strips freight, rate and finance's own entries from every desk answer", async () => {
    const list = await who.deskmrf!.call<PageV>("GET", "/trips?view=all");
    scan("list", list.data);
    const row = list.data.items.find((x) => x.code === t.MRF3!.code)!;
    expect(row.incomeAmount).toBeNull();
    expect(row.billing).toMatchObject({ status: "unbilled", unbilledReason: "other", unbilledNote: null, invoiceNumber: null, billDate: null, creditDays: null, paidDate: null });
    const detail = await who.deskmrf!.call<TripV>("GET", `/trips/${t.MRF3!.id}`);
    scan("detail", detail.data);
    expect(detail.data).toMatchObject({ incomeAmount: null, rateType: null, rateAmount: null });
    const stats = await who.deskmrf!.call<{ incomeToday: string | null }>("GET", "/trips/stats");
    expect(stats.data.incomeToday).toBeNull();
    scan("stats", stats.data);
    const sheet = await xlsxRows(who.deskmrf!, "/desk/trips/export?view=all");
    scan("export", sheet);
    const afterWrites = await who.deskmrf!.call("PATCH", `/trips/${t.MRF1!.id}`, { version: t.MRF1!.version, notes: "still no money" });
    scan("patch answer", afterWrites.data);
  });

  it("shows Billed with the due date and days left, and nothing else of the bill", async () => {
    const db = await world.db();
    await db.collection("trips").updateOne({ _id: t.MRF3!.id as never }, { $set: { billing: { status: "billed", unbilledReason: null, unbilledNote: null, billDate: "2026-12-10", invoiceNumber: "SMS-77", creditDays: 15, dueDate: "2026-12-25", paidDate: null, source: "manual" } } });
    const r = await who.deskmrf!.call<TripV>("GET", `/trips/${t.MRF3!.id}`);
    expect(r.data.billing).toMatchObject({ status: "billed", dueDate: "2026-12-25", invoiceNumber: null, billDate: null, creditDays: null });
    expect(typeof r.data.billing!.daysLeft).toBe("number");
    scan("billed", r.data);
    const sheet = await xlsxRows(who.deskmrf!, "/desk/trips/export?view=all");
    const row = sheet.rows.find((x) => x[0] === t.MRF3!.code)!;
    expect(row[11]).toBe("Billed");
    expect(new Date(String(row[12])).toISOString()).toBe("2026-12-25T00:00:00.000Z"); // a real Excel date, not text
  });

  it("an Operations Manager still sees amounts (unchanged)", async () => {
    const r = await as.opsA.call<TripV>("GET", `/trips/${t.MRF3!.id}`);
    expect(r.data.rateAmount).toBe(RATE);
  });
});

describe("is refused everything else", () => {
  it("answers 403 on every registered route that is not on its list", async () => {
    const { registeredRoutes } = await import("@/server/core/router");
    const allowed = new Set([
      "GET /trips", "GET /trips/places", "GET /trips/stats", "GET /trips/:id", "POST /trips", "PATCH /trips/:id", "POST /trips/:id/assign",
      "POST /trips/:id/schedule", "POST /trips/:id/unassign", "POST /trips/:id/dispatch", "POST /trips/:id/start", "POST /trips/:id/arrive", "POST /trips/:id/complete",
      "POST /trips/:id/stops/:stopId", "POST /files/uploads", "POST /files/:id/complete", "GET /files", "GET /files/:id/download-url", "GET /desk/vehicles", "GET /desk/trips/export",
      "POST /imports/inspect", "POST /imports/run", "POST /imports/report", "GET /imports", "GET /imports/:id", // Excel import (feat-trip-desk-import)
    ]);
    const routes = registeredRoutes().filter((r) => r.access !== "public" && !r.path.startsWith("/auth/") && !allowed.has(`${r.method} ${r.path}`));
    expect(routes.length).toBeGreaterThan(100);
    const bad: string[] = [];
    for (const r of routes) {
      const path = r.path.replace(/:[A-Za-z]+/g, () => uuidv7());
      const res = await who.deskmrf!.call(r.method, path, r.method === "GET" || r.method === "DELETE" ? undefined : {});
      if (res.status !== 403) bad.push(`${r.method} ${r.path} -> ${res.status}`);
    }
    expect(bad).toEqual([]);
  });

  it("is refused the named finance, report, board, search, sync, users, vehicles, drivers and settings routes", async () => {
    for (const path of ["/finance/invoices", "/finance/entries", "/trips/payments", "/trips/lane-costs", "/reports", "/board", "/search?q=MRF", "/sync/status", "/users", "/roles", "/vehicles", "/drivers", "/vendors", "/customers", "/advances/settings", "/overview", "/notifications/inbox", "/alerts", "/audit-logs", "/analytics", "/advances", `/trips/${t.MRF1!.id}/track`, `/vehicles/${veh.TN09EF0001}/trips`]) {
      expect((await who.deskmrf!.call("GET", path)).status, path).toBe(403);
    }
    for (const [m, p] of [["PUT", `/trips/${t.MRF3!.id}/billing`], ["POST", "/users"], ["POST", "/vehicles"], ["POST", "/finance/invoices"], ["POST", "/sync/push"]] as const) {
      expect((await who.deskmrf!.call(m, p, {})).status, `${m} ${p}`).toBe(403);
    }
  });

  it("can still use its own account routes", async () => {
    expect((await who.deskmrf!.call("GET", "/auth/me")).status).toBe(200);
  });
});

describe("a parent includes its children", () => {
  it("Apollo sees Apollo and Apollo DC trips; Apollo DC only its own", async () => {
    const apollo = codes(await who.deskapollo!.call<PageV>("GET", "/trips?view=all"));
    expect(apollo).toEqual([t.APO1!.code, t.APO2!.code, t.DC1!.code].sort());
    expect(codes(await who.deskdc!.call<PageV>("GET", "/trips?view=all"))).toEqual([t.DC1!.code]);
    expect((await who.deskdc!.call("GET", `/trips/${t.APO1!.id}`)).status).toBe(404);
  });
});

describe("no clients, no trips", () => {
  it("a desk with no ticks, or no tick list, lists nothing and creates nothing", async () => {
    for (const name of ["desknone", "deskmissing"]) {
      const r = await who[name]!.call<PageV>("GET", "/trips?view=all");
      expect(r.status, name).toBe(200);
      expect(r.data.items, name).toEqual([]);
      expect((await who[name]!.call("POST", "/trips", { plannedDepartureAt: planned, stops, customerId: c.MRF })).status, name).toBe(422);
      expect((await who[name]!.call("GET", `/trips/${t.MRF1!.id}`)).status, name).toBe(404);
      expect((await who[name]!.call<{ incomeToday: string | null }>("GET", "/trips/stats")).status, name).toBe(200);
    }
  });

  it("takes effect on the next request when the ticks change", async () => {
    const login = await insertLogin("deskshift", "trip_desk", "desk", [c.MRF!]);
    expect((await who.deskshift!.call<PageV>("GET", "/trips?view=all")).data.items.length).toBeGreaterThan(0);
    const db = await world.db();
    await db.collection("memberships").updateOne({ _id: login.membershipId as never }, { $set: { customerIds: [] }, $inc: { version: 1 } });
    expect((await who.deskshift!.call<PageV>("GET", "/trips?view=all")).data.items).toEqual([]);
    await db.collection("memberships").updateOne({ _id: login.membershipId as never }, { $set: { customerIds: [c.KAVERI] }, $inc: { version: 1 } });
    expect((await who.deskshift!.call<PageV>("GET", "/trips?view=all")).data.items).toEqual([]);
    await db.collection("memberships").updateOne({ _id: login.membershipId as never }, { $set: { customerIds: [c.APOLLO] }, $inc: { version: 1 } });
    expect((await who.deskshift!.call<PageV>("GET", "/trips?view=all")).data.items.length).toBeGreaterThan(0);
  });
});

describe("the Operations Head creates only desk logins", () => {
  const body = (roleKey: string, extra: Record<string, unknown> = {}) => ({
    name: "Kumar",
    email: `k${uuidv7()}@example.test`,
    roleKey,
    scopeType: roleKey === "trip_desk" ? "desk" : "tenant",
    vendorIds: [],
    customerIds: roleKey === "trip_desk" ? [c.MRF] : [],
    ...extra,
  });

  it("creates, edits and disables a Trip Desk login", async () => {
    const made = await who.head!.call<UserV>("POST", "/users", body("trip_desk"));
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    expect(made.data.customers.map((x) => x.id)).toEqual([c.MRF]);
    const db = await world.db();
    expect(await db.collection("memberships").findOne({ _id: made.data.membershipId as never })).toMatchObject({ scopeType: "desk", customerIds: [c.MRF] });
    const edited = await who.head!.call<UserV>("PATCH", `/users/${made.data.membershipId}`, { version: made.data.version, customerIds: [c.MRF, c.APOLLO] });
    expect(edited.status).toBe(200);
    expect(edited.data.customers.map((x) => x.id).sort()).toEqual([c.MRF, c.APOLLO].sort());
    const off = await who.head!.call<UserV>("PATCH", `/users/${made.data.membershipId}`, { version: edited.data.version, status: "disabled" });
    expect(off.data.status).toBe("disabled");
    expect(await db.collection("audit_logs").countDocuments({ action: "membership.created", entityId: made.data.membershipId as never, actorId: ids.head as never })).toBe(1);
    const noClients = await who.head!.call("PATCH", `/users/${made.data.membershipId}`, { version: off.data.version, customerIds: [] });
    expect(noClients.status).toBe(422);
  });

  it("gives a Trip Desk a 3PL client, from the Operations Head and the admin, on create and on edit", async () => {
    for (const by of [who.head!, as.adminA]) {
      const r = await by.call<UserV>("POST", "/users", body("trip_desk", { customerIds: [c.MRF, c.KAVERI] }));
      expect(r.status, JSON.stringify(r.data)).toBe(201);
      expect(r.data.customers.map((x) => x.id).sort()).toEqual([c.MRF, c.KAVERI].sort());
    }
    const made = await who.head!.call<UserV>("POST", "/users", body("trip_desk"));
    const edited = await who.head!.call<UserV>("PATCH", `/users/${made.data.membershipId}`, { version: made.data.version, customerIds: [c.KAVERI] });
    expect(edited.data.customers.map((x) => x.id)).toEqual([c.KAVERI]);
  });

  it("adds a typed 3PL client together with the login, once, and reuses a name that exists", async () => {
    const db = await world.db();
    const named = (name: string) => db.collection("customers").find({ tenantId: world.tenantA as never, name }).toArray();
    const made = await who.head!.call<UserV>("POST", "/users", body("trip_desk", { customerIds: [], newClients: ["Sree Traders", "sree  traders", "milk"] }));
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const rows = await named("Sree Traders");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "active", code: expect.stringMatching(/^CUST\d{3}$/), createdBy: ids.head });
    expect(made.data.customers.map((x) => x.id).sort()).toEqual([String(rows[0]!._id), c.MILK].sort());
    expect(await db.collection("audit_logs").countDocuments({ action: "customer.created", entityId: rows[0]!._id as never, actorId: ids.head as never })).toBe(1);
    const edited = await who.head!.call<UserV>("PATCH", `/users/${made.data.membershipId}`, { version: made.data.version, newClients: ["Vel Agencies"] });
    expect(edited.status, JSON.stringify(edited.data)).toBe(200);
    expect(edited.data.customers.map((x) => x.name)).toEqual(expect.arrayContaining(["Sree Traders", "MILK", "Vel Agencies"]));
  });

  it("takes another spelling of a main client as that client, never as a second one", async () => {
    const db = await world.db();
    const before = await db.collection("customers").countDocuments({ tenantId: world.tenantA as never });
    const made = await who.head!.call<UserV>("POST", "/users", body("trip_desk", { customerIds: [], newClients: ["Apollo", "apollo tyres"] }));
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    expect(made.data.customers.map((x) => x.id)).toEqual([c.APOLLO]);
    expect(await db.collection("customers").countDocuments({ tenantId: world.tenantA as never })).toBe(before);
  });

  it("leaves no client behind when the login is refused, and takes typed clients for a Trip Desk only", async () => {
    const db = await world.db();
    const first = body("trip_desk");
    expect((await who.head!.call("POST", "/users", first)).status).toBe(201);
    expect((await who.head!.call("POST", "/users", { ...first, newClients: ["Ghost Traders"] })).status).toBe(409);
    expect((await as.adminA.call("POST", "/users", { ...body("client_viewer", { scopeType: "customer", customerIds: [c.MRF] }), newClients: ["Ghost Traders"] })).status).toBe(422);
    expect((await who.head!.call("POST", "/users", body("trip_desk", { newClients: [" "] }))).status).toBe(422);
    expect(await db.collection("customers").countDocuments({ name: "Ghost Traders" })).toBe(0);
    expect((await who.head!.call("POST", "/customers", { code: "CUSTX", name: "Direct" })).status).toBe(403);
  });

  it("a 3PL desk works on its own client's 3PL trips and on nothing else", async () => {
    const tpl = await create(as.opsA, { vendorId: smsVendor, customerId: c.KAVERI, thirdParty: true });
    const mine = await who.desk3pl!.call<PageV>("GET", "/trips?view=all");
    expect(codes(mine)).toEqual([tpl.code]);
    // its own trip, so the 3PL mark is not shown to it
    expect(mine.data.items[0]).toMatchObject({ thirdParty: false, incomeAmount: null });
    for (const k of ["TPL1", "MRF1", "NOCUST"]) expect((await who.desk3pl!.call("GET", `/trips/${t[k]!.id}`)).status, k).toBe(404);
    expect((await who.deskmrf!.call("GET", `/trips/${tpl.id}`)).status).toBe(404);
    // a trip it adds is stored as 3PL, so staff find it under 3PL
    const added = await create(who.desk3pl!, { customerId: c.KAVERI });
    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: added.id as never })).toMatchObject({ customerId: c.KAVERI, thirdParty: true });
    expect((await who.desk3pl!.call("PATCH", `/trips/${added.id}`, { version: added.version, thirdParty: false, notes: "x" })).status).toBe(200);
    expect(await db.collection("trips").findOne({ _id: added.id as never })).toMatchObject({ thirdParty: true, notes: "x" });
    expect(codes(await who.head!.call<PageV>("GET", "/trips?view=all&thirdParty=true"))).toContain(added.code);
  });

  it("a Milk desk works on Milk trips as a main client: not 3PL, like MRF and Apollo", async () => {
    const ops = await create(as.opsA, { vendorId: smsVendor, customerId: c.MILK });
    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: ops.id as never })).toMatchObject({ customerId: c.MILK, thirdParty: false });
    const added = await create(who.deskmilk!, { customerId: c.MILK });
    expect(await db.collection("trips").findOne({ _id: added.id as never })).toMatchObject({ customerId: c.MILK, thirdParty: false });
    const mine = await who.deskmilk!.call<PageV>("GET", "/trips?view=all");
    expect(codes(mine).sort()).toEqual([ops.code, added.code].sort());
    for (const k of ["TPL1", "MRF1", "NOCUST"]) expect((await who.deskmilk!.call("GET", `/trips/${t[k]!.id}`)).status, k).toBe(404);
    expect((await who.deskmrf!.call("GET", `/trips/${added.id}`)).status).toBe(404);
    expect(codes(await who.head!.call<PageV>("GET", "/trips?view=all&thirdParty=true"))).not.toContain(added.code);
  });

  it("a desk with MRF and a 3PL client still cannot see MRF's 3PL trips, and the mark follows the client", async () => {
    await insertLogin("deskmix", "trip_desk", "desk", [c.MRF!, c.KAVERI!]);
    expect((await who.deskmix!.call("GET", `/trips/${t.TPL1!.id}`)).status).toBe(404);
    const trip = await create(who.deskmix!, { customerId: c.MRF });
    const db = await world.db();
    const stored = () => db.collection("trips").findOne({ _id: trip.id as never });
    expect(await stored()).toMatchObject({ thirdParty: false });
    const moved = await who.deskmix!.call<TripV>("PATCH", `/trips/${trip.id}`, { version: trip.version, customerId: c.KAVERI, thirdParty: false });
    expect(moved.status, JSON.stringify(moved.data)).toBe(200);
    expect(await stored()).toMatchObject({ customerId: c.KAVERI, thirdParty: true });
    const back = await who.deskmix!.call<TripV>("PATCH", `/trips/${trip.id}`, { version: moved.data.version, customerId: c.MRF });
    expect(back.status).toBe(200);
    expect(await stored()).toMatchObject({ customerId: c.MRF, thirdParty: false });
  });

  it("needs at least one client, never a client of another organization or a vendor scope", async () => {
    expect((await who.head!.call("POST", "/users", body("trip_desk", { customerIds: [] }))).status).toBe(422);
    expect((await who.head!.call("POST", "/users", body("trip_desk", { customerIds: [c.OTHER_TENANT] }))).status).toBe(422);
    expect((await who.head!.call("POST", "/users", body("trip_desk", { scopeType: "tenant", customerIds: [] }))).status).toBe(422);
    expect((await who.head!.call("POST", "/users", body("trip_desk", { scopeType: "vendor", vendorIds: [world.v1], customerIds: [] }))).status).toBe(422);
  });

  it("cannot create or promote anyone to another role, including Client", async () => {
    for (const roleKey of ["tenant_admin", "operations_manager", "fleet_manager", "finance_manager", "vendor_admin", "vendor_operator", "driver", "viewer", "department_admin", "client_viewer"]) {
      const extra = roleKey === "driver" ? { scopeType: "self", vendorIds: [world.v1] } : roleKey.startsWith("vendor") ? { scopeType: "vendor", vendorIds: [world.v1] } : roleKey === "client_viewer" ? { scopeType: "customer", customerIds: [c.MRF] } : {};
      expect((await who.head!.call("POST", "/users", body(roleKey, extra))).status, roleKey).toBe(403);
    }
    const mine = await who.head!.call<UserV>("POST", "/users", body("trip_desk"));
    for (const roleKey of ["tenant_admin", "finance_manager", "department_admin", "client_viewer"]) {
      const r = await who.head!.call("PATCH", `/users/${mine.data.membershipId}`, { version: mine.data.version, roleKey, scopeType: roleKey === "client_viewer" ? "customer" : "tenant", customerIds: roleKey === "client_viewer" ? [c.MRF] : [] });
      expect(r.status, roleKey).toBe(403);
    }
    const db = await world.db();
    const role = await db.collection("roles").findOne({ _id: (await db.collection("memberships").findOne({ _id: mine.data.membershipId as never }))!.roleId as never });
    expect(role?.key).toBe("trip_desk");
  });

  it("cannot raise its own access or touch an admin or finance login", async () => {
    const headMembership = (await (await world.db()).collection("memberships").findOne({ userId: ids.head as never }))!._id as unknown as string;
    for (const patch of [{ roleKey: "tenant_admin", scopeType: "tenant" }, { status: "disabled" }, { customerIds: [c.MRF] }]) {
      expect((await who.head!.call("PATCH", `/users/${headMembership}`, { version: 1, ...patch })).status, JSON.stringify(patch)).toBe(403);
    }
    const list = await who.head!.call<{ items: UserV[] }>("GET", "/users");
    expect(list.data.items.every((u) => u.role.key === "trip_desk")).toBe(true);
    for (const target of [world.users.adminA, world.users.financeA, world.users.opsA]) {
      expect((await who.head!.call("GET", `/users/${target.membershipId}`)).status).toBe(404);
      expect((await who.head!.call("PATCH", `/users/${target.membershipId}`, { version: 1, status: "disabled" })).status).toBe(404);
      expect((await who.head!.call("POST", `/users/${target.membershipId}/invite-link`)).status).toBe(404);
    }
    const db = await world.db();
    expect((await db.collection("memberships").findOne({ _id: world.users.adminA.membershipId as never }))?.status).toBe("active");
  });

  it("cannot reuse an email or phone of an existing user, and the refusal names nobody", async () => {
    const r = await who.head!.call<ProblemV>("POST", "/users", body("trip_desk", { email: world.users.adminA.email }));
    expect(r.status).toBe(409);
    expect(text(r)).not.toMatch(/adminA|tenant admin|Tenant A/i);
    const db = await world.db();
    expect(await db.collection("memberships").countDocuments({ userId: world.users.adminA.id as never })).toBe(1);
  });

  it("does everything an Operations Manager does with trips for every client", async () => {
    const all = await who.head!.call<PageV>("GET", "/trips?view=all&limit=200");
    expect(all.status).toBe(200);
    expect(all.data.items.map((x) => x.code)).toEqual(expect.arrayContaining([t.MRF1!.code, t.APO1!.code, t.TPL1!.code, t.NOCUST!.code]));
    const made = await who.head!.call<TripV>("POST", "/trips", { vendorId: smsVendor, customerId: c.APOLLO, thirdParty: false, rateType: "fixed", rateAmount: "100.00", plannedDepartureAt: planned, stops });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    expect((await who.head!.call("GET", `/trips/${t.TPL1!.id}`)).status).toBe(200);
    expect((await who.head!.call("POST", `/trips/${made.data.id}/cancel`, { version: made.data.version, reason: "test" })).status).toBe(200);
    expect((await who.head!.call("GET", "/users")).status).toBe(200);
  });

  it("works on 3PL trips from start to finish", async () => {
    const list = await who.head!.call<PageV>("GET", "/trips?view=all&thirdParty=true&limit=200");
    expect(list.data.items.map((x) => x.code)).toContain(t.TPL1!.code);
    let trip = await create(who.head!, { vendorId: world.v1, customerId: c.MILK, thirdParty: true, vehicleId: veh.TN36BS0013, driverId: world.drivers.a });
    expect(trip.thirdParty).toBe(true);
    expect((await uploadCopy(who.head!, trip.id)).done!.status).toBe(200);
    for (const step of ["start", "arrive", "complete"]) trip = await act(who.head!, trip, step);
    expect(trip.status).toBe("completed");
  });

  it("counts a trip as delayed only on the road and past its planned arrival, the same in the tile and the list", async () => {
    const db = await world.db();
    const late = await create(who.head!, { vendorId: smsVendor, customerId: c.APOLLO });
    const waiting = await create(who.head!, { vendorId: smsVendor, customerId: c.APOLLO });
    const past = new Date(Date.now() - 3 * 3_600_000);
    await db.collection("trips").updateOne({ _id: late.id as never }, { $set: { status: "running", startedAt: past, expectedArrivalAt: new Date(Date.now() - 3_600_000) } });
    await db.collection("trips").updateOne({ _id: waiting.id as never }, { $set: { plannedDepartureAt: past } });
    const list = await who.head!.call<PageV & { items: { delayMinutes: number }[] }>("GET", "/trips?view=active&delayed=true&limit=200");
    const stats = await who.head!.call<{ delayed: number }>("GET", "/trips/stats");
    expect(list.data.items.map((x) => x.code)).toEqual([late.code]);
    expect(stats.data.delayed).toBe(1);
    expect((list.data.items[0] as unknown as { delayMinutes: number }).delayMinutes).toBeGreaterThanOrEqual(60);
  });

  it("cannot change finance or rates", async () => {
    expect((await who.head!.call("PUT", `/trips/${t.MRF3!.id}/billing`, { status: "paid", billDate: "2026-12-01", invoiceNumber: "X", creditDays: 1, paidDate: "2026-12-02" })).status).toBe(403);
    expect((await who.head!.call("GET", "/finance/entries")).status).toBe(403);
    expect((await who.head!.call("POST", "/rates", {})).status).toBe(403);
  });

  it("only the Tenant Admin grants Operations Head, Trip Desk and Client logins; nobody else does", async () => {
    expect((await as.adminA.call("POST", "/users", body("department_admin"))).status).toBe(201);
    expect((await as.adminA.call("POST", "/users", body("trip_desk"))).status).toBe(201);
    expect((await as.adminA.call("POST", "/users", body("client_viewer", { scopeType: "customer", customerIds: [c.MRF] }))).status).toBe(201);
    for (const k of ["vendorAdminV1", "opsA", "financeA", "viewerA"] as const) {
      expect((await as[k].call("POST", "/users", body("trip_desk"))).status, k).toBe(403);
      expect((await as[k].call("POST", "/users", body("client_viewer", { scopeType: "customer", customerIds: [c.MRF] }))).status, k).toBe(403);
    }
  });

  it("is listed in the roles with its new names", async () => {
    const roles = await who.head!.call<{ key: string; name: string; assignable: boolean }[]>("GET", "/roles");
    expect(roles.data.find((r) => r.key === "department_admin")?.name).toBe("Operations Head");
    expect(roles.data.find((r) => r.key === "trip_desk")).toMatchObject({ name: "Trip Desk", assignable: true });
    expect(roles.data.filter((r) => r.assignable).map((r) => r.key)).toEqual(["trip_desk"]);
  });
});

describe("validates input and tenant", () => {
  it("does not let the desk wipe a stored rate by sending it empty", async () => {
    const db = await world.db();
    const id = t.MRF1!.id as never;
    await db.collection("trips").updateOne({ _id: id }, { $set: { rateType: "fixed", rateAmount: RATE, incomeAmount: RATE } });
    const before = await db.collection("trips").findOne({ _id: id });
    expect(before!.rateAmount).toBe(RATE);
    for (const wipe of [{ rateType: null }, { rateAmount: null }, { rateType: null, rateAmount: null }]) {
      const r = await who.deskmrf!.call("PATCH", `/trips/${t.MRF1!.id}`, { version: before!.version, ...wipe });
      expect(r.status).toBe(422);
    }
    const after = await db.collection("trips").findOne({ _id: id });
    expect(after).toEqual(before);
  });

  it("refuses a rate from the desk without echoing it", async () => {
    const r = await who.deskmrf!.call<ProblemV>("POST", "/trips", { plannedDepartureAt: planned, stops, customerId: c.MRF, rateType: "fixed", rateAmount: "777777.77" });
    expect(r.status).toBe(422);
    expect(text(r)).not.toContain("777777");
    const fresh = (await who.deskmrf!.call<TripV>("GET", `/trips/${t.MRF1!.id}`)).data;
    const patch = await who.deskmrf!.call<ProblemV>("PATCH", `/trips/${t.MRF1!.id}`, { version: fresh.version, rateAmount: "777777.77", rateType: "fixed" });
    expect(patch.status).toBe(422);
    expect(text(patch)).not.toContain("777777");
    const db = await world.db();
    expect(await db.collection("trips").countDocuments({ rateAmount: "777777.77" })).toBe(0);
  });

  it("answers 404 for a trip of another organization and an empty list for a desk with no trips", async () => {
    expect((await who.deskmrf!.call("GET", `/trips/${tripOfTenantB}`)).status).toBe(404);
    expect((await who.deskmrf!.call("PATCH", `/trips/${tripOfTenantB}`, { version: 1, notes: "x" })).status).toBe(404);
    const quiet = await who.deskquiet!.call<PageV>("GET", "/trips?view=all");
    expect(quiet.status).toBe(200);
    expect(quiet.data.items).toEqual([]);
    expect((await xlsxRows(who.deskquiet!, "/desk/trips/export?view=all")).rows).toEqual([]);
    expect((await who.deskmrf!.call("GET", "/trips/not-a-uuid")).status).toBe(400);
  });

  it("lists every active truck of the tenant, with its owner and default driver, and no trip", async () => {
    const list = (await who.deskmrf!.call<DeskVehicle[]>("GET", "/desk/vehicles")).data;
    expect(list.map((v) => v.registrationNumber).sort()).toEqual(["TN01AB1234", "TN02CD5678", "TN09EF0001", "TN36BS0013"]);
    expect(list.find((v) => v.registrationNumber === "TN36BS0013")).toMatchObject({ ownerId: world.v1, defaultDriverId: world.drivers.a, defaultDriverName: "Driver 1" });
    expect(Object.keys(list[0]!).sort()).toEqual(["busy", "defaultDriverId", "defaultDriverName", "id", "ownerId", "registrationNumber", "vehicleType"]);
  });
});
