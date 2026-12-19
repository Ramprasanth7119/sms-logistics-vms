/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import argon2 from "argon2";
import ExcelJS from "exceljs";
import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { requestContext } from "@/server/core/context";
import { backend, buildWorld, PASSWORD, signIn, signInAll, type Client, type Who, type World } from "./world";

// Client item 12 (16 Dec 2026): customer-scope logins (MRF, Apollo, Apollo DC, Milk) and the Department login.

let world: World;
let as: Record<Who, Client>;
const c: Record<string, string> = {}; // customer ids
const trip: Record<string, string> = {}; // trip code -> id
const who: Record<string, Client> = {};
let adminOfB = "";

const AMOUNT = "987654.32";

async function login(name: string, roleKey: string, scope: string, customerIds: string[] | undefined, tenantId = world.tenantA) {
  const db = await world.db();
  const roles = await db.collection("roles").find({ tenantId: null }).toArray();
  const role = roles.find((r) => r.key === roleKey)!;
  const userId = uuidv7();
  const email = `${name}@example.test`;
  const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  await db.collection("users").insertOne({ _id: userId, id: userId, name, email, passwordHash: hash, passwordChangedAt: new Date(), status: "active", mfaEnabled: false, createdAt: new Date(), updatedAt: new Date() } as never);
  const id = uuidv7();
  await db.collection("memberships").insertOne({ _id: id, id, tenantId, userId, roleId: role._id, scopeType: scope, status: "active", vendorIds: [], ...(customerIds ? { customerIds } : {}), version: 1, createdAt: new Date(), updatedAt: new Date() } as never);
  who[name] = await signIn(email);
  return { userId, membershipId: id };
}

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const db = await world.db();
  const { doc } = await backend();
  const customer = async (code: string, parent: string | null, tenantId = world.tenantA) => {
    const d = doc("customers", { id: uuidv7(), tenantId, code, name: code, billingAddress: { country: "IN" } }, new Date());
    await db.collection("customers").insertOne({ ...d, parentCustomerId: parent } as never);
    return d._id as string;
  };
  c.MRF = await customer("MRF", null);
  c.APOLLO = await customer("APOLLO", null);
  c.APOLLO_DC = await customer("APOLLO-DC", c.APOLLO);
  c.MILK = await customer("MILK", null);
  c.OTHER_TENANT = await customer("MRF", null, world.tenantB);

  const vehicleId = uuidv7();
  await db.collection("vehicles").insertOne({ _id: vehicleId, id: vehicleId, tenantId: world.tenantA, vendorId: world.v1, registrationNumber: "TN01AB1234", status: "active", createdAt: new Date(), updatedAt: new Date() } as never);

  const invoice = async (status: string, customerId: string, dueDate: string) => {
    const id = uuidv7();
    await db.collection("invoices").insertOne({ _id: id, id, tenantId: world.tenantA, customerId, status, dueDate, total: AMOUNT, paid: status === "paid" ? AMOUNT : "0.00", deletedAt: null, createdAt: new Date(), updatedAt: new Date() } as never);
    return id;
  };
  const issued = await invoice("issued", c.MRF, "2026-12-30");
  const paid = await invoice("paid", c.MRF, "2026-12-01");
  const draft = await invoice("draft", c.APOLLO, "2026-12-31");

  const make = async (code: string, customerId: string | null, invoiceId: string | null = null, status = "running") => {
    const d = doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status, customerId, vehicleId, incomeAmount: AMOUNT, invoiceId }, new Date());
    await db.collection("trips").insertOne({ ...d, originName: "Chennai", destinationName: "Hosur", sortAt: new Date() } as never);
    trip[code] = d._id as string;
  };
  await make("T-MRF-1", c.MRF);
  await make("T-MRF-2", c.MRF, issued, "completed");
  await make("T-MRF-3", c.MRF, paid, "completed");
  await make("T-APO-1", c.APOLLO, draft);
  await make("T-DC-1", c.APOLLO_DC);
  await make("T-MILK-1", c.MILK);
  await make("T-NONE-1", null);

  await login("clientmrf", "client_viewer", "customer", [c.MRF]);
  await login("clientapollo", "client_viewer", "customer", [c.APOLLO]);
  await login("clientdc", "client_viewer", "customer", [c.APOLLO_DC]);
  await login("clientmilk", "client_viewer", "customer", [c.MILK]);
  await login("clientnone", "client_viewer", "customer", []);
  await login("clientmissing", "client_viewer", "customer", undefined);
  await login("dept", "department_admin", "tenant", undefined);
  const b = await login("adminb2", "tenant_admin", "tenant", undefined, world.tenantB);
  adminOfB = b.membershipId;
});

const codes = (r: { data: any }) => (r.data.items as any[]).map((t) => t.tripNo).sort();

describe("what a client sees", () => {
  it("never reaches the payment totals or the staff trip list", async () => {
    expect((await who.clientmrf!.call("GET", "/trips/payments")).status).toBe(403);
    expect((await who.clientmrf!.call("GET", "/trips?payment=billed")).status).toBe(403);
  });

  it("MRF sees only MRF trips, with the allowed fields and no money", async () => {
    const r = await who.clientmrf!.call("GET", "/client/trips");
    expect(r.status).toBe(200);
    expect(codes(r)).toEqual(["T-MRF-1", "T-MRF-2", "T-MRF-3"]);
    const keys = new Set((r.data.items as any[]).flatMap((t) => Object.keys(t)));
    expect([...keys].sort()).toEqual(["customerName", "date", "from", "id", "paymentDueDate", "paymentStatus", "reachedAt", "status", "to", "tripNo", "vehicleNo"]);
    expect(JSON.stringify(r.data)).not.toMatch(/987654|incomeAmount|total|amount/i);
    expect(r.data.items[0].vehicleNo).toBe("TN01AB1234");
  });

  it("shows Unbilled / Billed (with due date) / Paid", async () => {
    const r = await who.clientmrf!.call("GET", "/client/trips");
    const by = Object.fromEntries((r.data.items as any[]).map((t) => [t.tripNo, t]));
    expect(by["T-MRF-1"]).toMatchObject({ paymentStatus: "unbilled", paymentDueDate: null });
    expect(by["T-MRF-2"]).toMatchObject({ paymentStatus: "billed", paymentDueDate: "2026-12-30" });
    expect(by["T-MRF-3"]).toMatchObject({ paymentStatus: "paid", paymentDueDate: null });
    expect(codes(await who.clientmrf!.call("GET", "/client/trips?paymentStatus=billed"))).toEqual(["T-MRF-2"]);
    expect(codes(await who.clientmrf!.call("GET", "/client/trips?paymentStatus=paid"))).toEqual(["T-MRF-3"]);
    expect(codes(await who.clientmrf!.call("GET", "/client/trips?paymentStatus=unbilled"))).toEqual(["T-MRF-1"]);
    expect(codes(await who.clientmrf!.call("GET", "/client/trips?status=completed"))).toEqual(["T-MRF-2", "T-MRF-3"]);
    expect(codes(await who.clientmrf!.call("GET", "/client/trips?search=MRF-3"))).toEqual(["T-MRF-3"]);
  });

  it("follows the status finance entered on the trip, and still shows no money or invoice number", async () => {
    const db = await world.db();
    const set = (billing: object | null) => db.collection("trips").updateOne({ _id: trip["T-MRF-1"] } as never, { $set: { billing } });
    const entry = { status: "billed", billDate: "2026-12-10", invoiceNumber: "SMS-77", creditDays: 15, dueDate: "2026-12-25", paidDate: null, source: "manual" };
    const listed = async (status: string) => codes(await who.clientmrf!.call("GET", `/client/trips?paymentStatus=${status}`));
    try {
      await set(entry);
      const r = await who.clientmrf!.call("GET", "/client/trips");
      expect((r.data.items as any[]).find((t) => t.tripNo === "T-MRF-1")).toMatchObject({ paymentStatus: "billed", paymentDueDate: "2026-12-25" });
      expect(JSON.stringify(r.data)).not.toContain("SMS-77");
      expect(await listed("billed")).toEqual(["T-MRF-1", "T-MRF-2"]);
      expect(await listed("unbilled")).toEqual([]);
      await set({ ...entry, status: "paid", paidDate: "2026-12-18" });
      expect(await listed("paid")).toEqual(["T-MRF-1", "T-MRF-3"]);
      await set({ status: "unbilled", unbilledReason: "other", unbilledNote: "Waiting for the LR copy", source: "manual" });
      const un = await who.clientmrf!.call("GET", "/client/trips?paymentStatus=unbilled");
      expect(codes(un)).toEqual(["T-MRF-1"]);
      expect(JSON.stringify(un.data)).not.toContain("Waiting for the LR copy");
    } finally {
      await set(null);
    }
  });

  it("a draft invoice still reads as Unbilled to the client", async () => {
    expect((await who.clientapollo!.call("GET", "/client/trips")).data.items.find((t: any) => t.tripNo === "T-APO-1").paymentStatus).toBe("unbilled");
  });

  it("Apollo sees Apollo DC trips too (open question); Apollo DC sees only its own; Milk only Milk", async () => {
    expect(codes(await who.clientapollo!.call("GET", "/client/trips"))).toEqual(["T-APO-1", "T-DC-1"]);
    expect(codes(await who.clientdc!.call("GET", "/client/trips"))).toEqual(["T-DC-1"]);
    expect(codes(await who.clientmilk!.call("GET", "/client/trips"))).toEqual(["T-MILK-1"]);
  });

  it("cannot be widened by query parameters, and paging stays inside its own trips", async () => {
    const spoof = await who.clientmrf!.call("GET", `/client/trips?customerId=${c.APOLLO}&vendorId=${world.v2}&tenantId=${world.tenantB}`);
    expect(codes(spoof)).toEqual(["T-MRF-1", "T-MRF-2", "T-MRF-3"]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p: any = await who.clientmrf!.call("GET", `/client/trips?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...p.data.items.map((t: any) => t.tripNo));
      cursor = p.data.nextCursor;
    } while (cursor);
    expect(seen.sort()).toEqual(["T-MRF-1", "T-MRF-2", "T-MRF-3"]);
  });

  it("export holds only own trips and no amounts", async () => {
    const { dispatch } = await backend();
    const res = await dispatch(new Request("http://localhost/api/v1/client/trips/export", { headers: { authorization: `Bearer ${who.clientmrf!.token}`, "x-forwarded-for": "10.0.0.2" } }), ["client", "trips", "export"]);
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const cells: string[] = [];
    wb.worksheets[0]!.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value ?? ""))));
    expect(cells).toContain("T-MRF-2");
    expect(cells).not.toContain("T-APO-1");
    expect(cells.join(" ")).not.toMatch(/987654/);
  });

  it("a client with no customers, or no customer list at all, sees nothing", async () => {
    for (const name of ["clientnone", "clientmissing"]) {
      const r = await who[name]!.call("GET", "/client/trips");
      expect(r.status, name).toBe(200);
      expect(r.data.items, name).toEqual([]);
      expect((await who[name]!.call("GET", "/client/trips?paymentStatus=unbilled")).data.items, name).toEqual([]);
    }
  });
});

describe("an MRF client cannot reach anything else", () => {
  const apolloTrip = () => trip["T-APO-1"]!;
  const reads = () => [
    "/trips",
    `/trips/${apolloTrip()}`,
    `/trips/${trip["T-MRF-1"]}`,
    `/trips/${apolloTrip()}/track`,
    "/board",
    "/search?q=APO",
    "/reports",
    "/reports/trip-register?from=2026-01-01&to=2026-12-31",
    "/reports/trip-register/export?from=2026-01-01&to=2026-12-31",
    "/analytics",
    "/exports/booking?from=2026-10-01&to=2026-10-31",
    "/exports/indent?from=2026-10-01&to=2026-10-31",
    "/notifications/inbox",
    "/notifications/stream",
    "/alerts",
    `/files/${uuidv7()}`,
    "/overview",
    "/dashboard/overview",
    "/dashboard/money",
    "/finance/invoices",
    `/finance/invoices/${uuidv7()}`,
    "/finance/entries",
    "/finance/payments",
    "/finance/summary",
    "/finance/pnl",
    "/customers",
    "/vehicles",
    "/drivers",
    "/vendors",
    "/users",
    "/roles",
    "/branches",
    "/sync/status",
    "/audit-logs",
    "/gps/live",
    "/advances",
  ];

  it.each(reads())("GET %s is refused", async (path) => {
    const r = await who.clientmrf!.call("GET", path);
    expect(r.status, `${path} -> ${r.status}`).toBe(403);
  });

  it("every write is refused", async () => {
    const writes: [string, string, unknown][] = [
      ["POST", "/trips", { code: "X" }],
      ["PATCH", `/trips/${trip["T-MRF-1"]}`, { version: 1 }],
      ["POST", `/trips/${trip["T-MRF-1"]}/start`, {}],
      ["POST", `/trips/${trip["T-MRF-1"]}/cancel`, {}],
      ["POST", "/customers", { code: "X", name: "X" }],
      ["PATCH", `/customers/${c.MRF}`, { version: 1, name: "X" }],
      ["POST", "/finance/invoices", {}],
      ["POST", `/finance/invoices/${uuidv7()}/issue`, {}],
      ["POST", "/finance/payments", {}],
      ["POST", "/finance/entries", {}],
      ["POST", "/files/uploads", { ownerType: "vendor", ownerId: world.v1, fileName: "x.jpg", contentType: "image/jpeg", sizeBytes: 10 }],
      ["POST", "/users", { name: "Mallory", email: "m@example.test", roleKey: "tenant_admin", scopeType: "tenant" }],
      ["POST", "/client/trips", {}],
      ["PATCH", `/client/trips/${trip["T-MRF-1"]}`, { status: "completed" }],
      ["DELETE", `/client/trips/${trip["T-MRF-1"]}`, undefined],
    ];
    for (const [method, path, body] of writes) {
      const r = await who.clientmrf!.call(method, path, body);
      expect([403, 404, 405], `${method} ${path} -> ${r.status}`).toContain(r.status);
      expect(r.status === 404 || r.status === 405 || r.status === 403).toBe(true);
    }
    const db = await world.db();
    expect(await db.collection("trips").countDocuments({ code: "X" })).toBe(0);
    expect((await db.collection("trips").findOne({ _id: trip["T-MRF-1"] as never }))?.status).toBe("running");
  });

  it("the scoped collections themselves hide other customers (defence in depth)", async () => {
    const { col } = await backend();
    const base: any = { userId: "u", userName: "u", sessionId: "s", isPlatformAdmin: false, mfaVerified: true, tenantId: world.tenantA, membershipId: "m", roleKey: "client_viewer", scope: "customer", vendorIds: [], permissions: new Set() };
    const countAs = (customerIds: string[], name: string) =>
      requestContext.run({ correlationId: "t", ip: null, userAgent: null, dataMode: "live", auth: { ...base, customerIds } }, () => col(name).countDocuments({}));
    expect(await countAs([c.MRF!], "trips")).toBe(3);
    expect(await countAs([], "trips")).toBe(0);
    for (const other of ["vehicles", "drivers", "invoices", "customers", "finance_entries", "files", "alerts", "notification_deliveries", "trip_events", "audit_logs", "trip_stops"]) {
      expect(await countAs([c.MRF!], other), other).toBe(0);
    }
    // Writes through a scoped collection are refused for a client scope.
    await expect(
      requestContext.run({ correlationId: "t", ip: null, userAgent: null, dataMode: "live", auth: { ...base, customerIds: [c.MRF!] } }, () => col("trips").updateOne({ _id: trip["T-MRF-1"]! }, { $set: { status: "cancelled" } })),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("the Department login", () => {
  const body = (roleKey: string, extra: Record<string, unknown> = {}) => ({ name: "New Client", email: `n${uuidv7()}@example.test`, roleKey, scopeType: roleKey === "client_viewer" ? "customer" : "tenant", vendorIds: [], customerIds: roleKey === "client_viewer" ? [c.MRF] : [], ...extra });

  it("creates, edits and disables a client login", async () => {
    const made = await who.dept!.call("POST", "/users", body("client_viewer", { name: "Apollo Desk", customerIds: [c.APOLLO] }));
    expect(made.status).toBe(201);
    expect(made.data.customers.map((x: any) => x.id)).toEqual([c.APOLLO]);
    const db = await world.db();
    expect((await db.collection("memberships").findOne({ _id: made.data.membershipId as never }))?.customerIds).toEqual([c.APOLLO]);
    const edited = await who.dept!.call("PATCH", `/users/${made.data.membershipId}`, { version: made.data.version, customerIds: [c.APOLLO, c.MILK] });
    expect(edited.status).toBe(200);
    expect(edited.data.customers.map((x: any) => x.id).sort()).toEqual([c.APOLLO, c.MILK].sort());
    const off = await who.dept!.call("PATCH", `/users/${made.data.membershipId}`, { version: edited.data.version, status: "disabled" });
    expect(off.status).toBe(200);
    expect(off.data.status).toBe("disabled");
    expect((await db.collection("audit_logs").countDocuments({ action: "membership.created", entityId: made.data.membershipId as never }))).toBe(1);
  });

  it("cannot create or promote anyone to another role", async () => {
    for (const roleKey of ["tenant_admin", "operations_manager", "fleet_manager", "finance_manager", "vendor_admin", "vendor_operator", "driver", "viewer", "department_admin"]) {
      const r = await who.dept!.call("POST", "/users", body(roleKey, roleKey === "driver" || roleKey.startsWith("vendor") ? { scopeType: roleKey === "driver" ? "self" : "vendor", vendorIds: [world.v1] } : {}));
      expect(r.status, roleKey).toBe(403);
    }
    const mine = await who.dept!.call("POST", "/users", body("client_viewer"));
    expect(mine.status).toBe(201);
    for (const roleKey of ["tenant_admin", "finance_manager", "department_admin"]) {
      const r = await who.dept!.call("PATCH", `/users/${mine.data.membershipId}`, { version: mine.data.version, roleKey, scopeType: "tenant" });
      expect(r.status, roleKey).toBe(403);
    }
    const db = await world.db();
    const role = await db.collection("roles").findOne({ _id: (await db.collection("memberships").findOne({ _id: mine.data.membershipId as never }))!.roleId as never });
    expect(role?.key).toBe("client_viewer");
  });

  it("cannot see, change or invite any user who is not a client login", async () => {
    const list = await who.dept!.call("GET", "/users");
    expect(list.status).toBe(200);
    expect((list.data.items as any[]).every((u) => u.role.key === "client_viewer")).toBe(true);
    for (const target of [world.users.adminA, world.users.financeA, world.users.opsA]) {
      expect((await who.dept!.call("GET", `/users/${target.membershipId}`)).status).toBe(404);
      expect((await who.dept!.call("PATCH", `/users/${target.membershipId}`, { version: 1, status: "disabled" })).status).toBe(404);
      expect((await who.dept!.call("POST", `/users/${target.membershipId}/invite-link`)).status).toBe(404);
    }
    expect((await who.dept!.call("GET", `/users/${adminOfB}`)).status).toBe(404);
    const db = await world.db();
    expect((await db.collection("memberships").findOne({ _id: world.users.adminA.membershipId as never }))?.status).toBe("active");
  });

  it("cannot give a client a customer of another organization, nor a client login the whole organization", async () => {
    expect((await who.dept!.call("POST", "/users", body("client_viewer", { customerIds: [c.OTHER_TENANT] }))).status).toBe(422);
    expect((await who.dept!.call("POST", "/users", body("client_viewer", { customerIds: [] }))).status).toBe(422);
    expect((await who.dept!.call("POST", "/users", body("client_viewer", { scopeType: "tenant", customerIds: [] }))).status).toBe(422);
    expect((await who.dept!.call("POST", "/users", body("client_viewer", { scopeType: "vendor", vendorIds: [world.v1], customerIds: [] }))).status).toBe(422);
  });

  it("holds no business permission: trips, finance, customers' money, reports, files are refused", async () => {
    for (const path of ["/trips", "/board", "/finance/invoices", "/reports", "/vehicles", "/vendors", "/audit-logs", "/exports/booking?from=2026-10-01&to=2026-10-31", "/client/trips/export"]) {
      expect((await who.dept!.call("GET", path)).status, path).toBe(403);
    }
    expect((await who.dept!.call("POST", "/trips", {})).status).toBe(403);
    expect((await who.dept!.call("POST", "/customers", { code: "Z", name: "Z" })).status).toBe(403);
  });

  it("does not let a vendor admin or anyone else grant a client login", async () => {
    for (const k of ["vendorAdminV1", "opsA", "financeA", "viewerA"] as const) {
      const r = await as[k].call("POST", "/users", body("client_viewer"));
      expect(r.status, k).toBe(403);
    }
  });
});

describe("existing roles are unchanged", () => {
  it("tenant admin can create a client login; roles list shows both new roles", async () => {
    const r = await as.adminA.call("POST", "/users", body("client_viewer", { customerIds: [c.MILK] }));
    expect(r.status).toBe(201);
    const roles = await as.adminA.call("GET", "/roles");
    const keys = (roles.data as any[]).map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(["client_viewer", "department_admin", "tenant_admin", "driver"]));
    expect(as.adminA && (await as.adminA.call("GET", "/trips")).status).toBe(200);
    expect((await as.opsA.call("GET", "/trips")).status).toBe(200);
    expect((await as.financeA.call("GET", "/finance/invoices")).status).toBe(200);
    expect((await as.opsV1.call("GET", "/users")).status).toBe(200);
  });

  it("no existing role can use the client route's permission except the tenant admin", async () => {
    for (const k of ["opsA", "opsV1", "financeA", "vendorAdminV1", "operatorV1", "driverA", "viewerA"] as const) {
      expect((await as[k].call("GET", "/client/trips")).status, k).toBe(403);
    }
  });
});

function body(roleKey: string, extra: Record<string, unknown> = {}) {
  return { name: "New Client", email: `n${uuidv7()}@example.test`, roleKey, scopeType: roleKey === "client_viewer" ? "customer" : "tenant", vendorIds: [], customerIds: roleKey === "client_viewer" ? [c.MRF] : [], ...extra };
}
