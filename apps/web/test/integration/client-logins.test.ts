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
  c.MANUAL = await customer("MANUAL", null);
  c.GONE = await customer("GONE", null);
  c.ASLEEP = await customer("ASLEEP", null);
  c.GONE_KID = await customer("GONE-KID", c.GONE);
  c.HQ = await customer("HQ", null);
  c.BRANCH = await customer("BRANCH", null);
  c.SHUT = await customer("SHUT", null);
  await db.collection("customers").updateOne({ _id: c.GONE as never }, { $set: { deletedAt: new Date() } });
  await db.collection("customers").updateOne({ _id: c.ASLEEP as never }, { $set: { status: "inactive" } });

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

  // billing as trip-billing.ts stores it: a VMS invoice sets it on issue and marks it paid when paid in full.
  const billed = (dueDate: string, source = "invoice") => ({ status: "billed", unbilledReason: null, unbilledNote: null, billDate: "2026-12-01", invoiceNumber: "INV-1", creditDays: 30, dueDate, paidDate: null, source });
  const make = async (code: string, customerId: string | null, invoiceId: string | null = null, status = "running", billing: Record<string, unknown> | null = null, tenantId = world.tenantA) => {
    const d = doc("trips", { id: uuidv7(), tenantId, vendorId: tenantId === world.tenantA ? world.v1 : null, code, status, customerId, vehicleId, incomeAmount: AMOUNT, invoiceId }, new Date());
    await db.collection("trips").insertOne({ ...d, billing, originName: "Chennai", destinationName: "Hosur", sortAt: new Date() } as never);
    trip[code] = d._id as string;
  };
  await make("T-MRF-1", c.MRF);
  await make("T-MRF-2", c.MRF, issued, "completed", billed("2026-12-30"));
  await make("T-MRF-3", c.MRF, paid, "completed", { ...billed("2026-12-01"), status: "paid", paidDate: "2026-12-05" });
  await make("T-APO-1", c.APOLLO, draft);
  await make("T-DC-1", c.APOLLO_DC);
  await make("T-MILK-1", c.MILK);
  await make("T-NONE-1", null);
  // Marked Billed / Paid by finance by hand, with no VMS invoice.
  await make("T-MAN-1", c.MANUAL, null, "completed", billed("2027-01-05", "manual"));
  await make("T-MAN-2", c.MANUAL, null, "completed", { ...billed("2026-12-10", "manual"), status: "paid", paidDate: "2026-12-12" });
  await make("T-MAN-3", c.MANUAL, null, "completed", { ...billed("2026-12-10", "manual"), status: "unbilled", dueDate: null });
  await make("T-GONE-1", c.GONE);
  await make("T-GONE-KID-1", c.GONE_KID);
  await make("T-ASLEEP-1", c.ASLEEP);
  await make("T-BRANCH-1", c.BRANCH);
  await make("T-SHUT-1", c.SHUT);
  // Tenant B trips: one for its own customer, one carrying tenant A's MRF id.
  await make("T-B-1", c.OTHER_TENANT, null, "running", null, world.tenantB);
  await make("T-B-2", c.MRF, null, "running", null, world.tenantB);

  await login("clientmrf", "client_viewer", "customer", [c.MRF]);
  await login("clientapollo", "client_viewer", "customer", [c.APOLLO]);
  await login("clientdc", "client_viewer", "customer", [c.APOLLO_DC]);
  await login("clientmilk", "client_viewer", "customer", [c.MILK]);
  await login("clientnone", "client_viewer", "customer", []);
  await login("clientmissing", "client_viewer", "customer", undefined);
  await login("clientmanual", "client_viewer", "customer", [c.MANUAL]);
  await login("clientgone", "client_viewer", "customer", [c.GONE]);
  await login("clientasleep", "client_viewer", "customer", [c.ASLEEP]);
  await login("clienthq", "client_viewer", "customer", [c.HQ]);
  await login("clientshut", "client_viewer", "customer", [c.SHUT]);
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

describe("payment status comes from the trip's own billing", () => {
  it("a trip marked Billed or Paid by hand reads and filters the same way as one on a VMS invoice", async () => {
    const all = await who.clientmanual!.call("GET", "/client/trips");
    const by = Object.fromEntries((all.data.items as any[]).map((t) => [t.tripNo, t]));
    expect(by["T-MAN-1"]).toMatchObject({ paymentStatus: "billed", paymentDueDate: "2027-01-05" });
    expect(by["T-MAN-2"]).toMatchObject({ paymentStatus: "paid", paymentDueDate: null });
    expect(by["T-MAN-3"]).toMatchObject({ paymentStatus: "unbilled", paymentDueDate: null });
    expect(codes(await who.clientmanual!.call("GET", "/client/trips?paymentStatus=billed"))).toEqual(["T-MAN-1"]);
    expect(codes(await who.clientmanual!.call("GET", "/client/trips?paymentStatus=paid"))).toEqual(["T-MAN-2"]);
    expect(codes(await who.clientmanual!.call("GET", "/client/trips?paymentStatus=unbilled"))).toEqual(["T-MAN-3"]);
  });
});

describe("a client sees only live customers of its own organization", () => {
  it("a deleted or inactive customer gives its logins no trips, nor its children's", async () => {
    for (const name of ["clientgone", "clientasleep"]) {
      const r = await who[name]!.call("GET", "/client/trips");
      expect(r.status, name).toBe(200);
      expect(r.data.items, name).toEqual([]);
    }
  });

  it("no client ever sees a tenant B trip, even one carrying a tenant A customer id", async () => {
    const clients = Object.entries(who).filter(([name]) => name.startsWith("client"));
    expect(clients.length).toBeGreaterThan(5);
    for (const [name, client] of clients) {
      const r = await client.call("GET", "/client/trips?limit=100");
      expect(r.status, name).toBe(200);
      expect(codes(r).filter((t: string) => t.startsWith("T-B-")), name).toEqual([]);
      for (const p of ["unbilled", "billed", "paid"]) {
        expect(codes(await client.call("GET", `/client/trips?limit=100&paymentStatus=${p}`)).filter((t: string) => t.startsWith("T-B-")), `${name} ${p}`).toEqual([]);
      }
    }
    expect(codes(await who.clientmrf!.call("GET", "/client/trips"))).toEqual(["T-MRF-1", "T-MRF-2", "T-MRF-3"]);
  });
});

describe("changing a customer's parent or status", () => {
  const patch = async (id: string, change: Record<string, unknown>) => {
    const current = await as.adminA.call("GET", `/customers/${id}`);
    return as.adminA.call("PATCH", `/customers/${id}`, { version: current.data.version, ...change });
  };

  it("re-parenting applies on the very next client request, both ways, and the audit keeps old and new parent", async () => {
    expect(codes(await who.clienthq!.call("GET", "/client/trips"))).toEqual([]);
    expect((await patch(c.BRANCH!, { parentCustomerId: c.HQ })).status).toBe(200);
    expect(codes(await who.clienthq!.call("GET", "/client/trips"))).toEqual(["T-BRANCH-1"]);
    expect((await patch(c.BRANCH!, { parentCustomerId: null })).status).toBe(200);
    expect(codes(await who.clienthq!.call("GET", "/client/trips"))).toEqual([]);
    const db = await world.db();
    const audits = await db.collection("audit_logs").find({ action: "customer.updated", entityId: c.BRANCH as never }).sort({ _id: 1 }).toArray();
    expect(audits.map((a) => [a.before?.parentCustomerId, a.after?.parentCustomerId])).toEqual([
      [null, c.HQ],
      [c.HQ, null],
    ]);
  });

  it("a new child customer's trips reach its parent's logins on the very next request", async () => {
    const before = codes(await who.clienthq!.call("GET", "/client/trips"));
    expect(before).not.toContain("T-NEWKID-1");
    const created = await as.adminA.call("POST", "/customers", { code: "NEWKID", name: "New branch", parentCustomerId: c.HQ });
    expect(created.status).toBe(201);
    const db = await world.db();
    const template = (await db.collection("trips").findOne({ _id: trip["T-BRANCH-1"] as never }))!;
    const id = uuidv7();
    await db.collection("trips").insertOne({ ...template, _id: id, id, code: "T-NEWKID-1", customerId: created.data.id } as never);
    expect(codes(await who.clienthq!.call("GET", "/client/trips"))).toEqual([...before, "T-NEWKID-1"].sort());
  });

  it("making a customer inactive empties its logins' list on the next request", async () => {
    expect(codes(await who.clientshut!.call("GET", "/client/trips"))).toEqual(["T-SHUT-1"]);
    expect((await patch(c.SHUT!, { status: "inactive" })).status).toBe(200);
    expect((await who.clientshut!.call("GET", "/client/trips")).data.items).toEqual([]);
    expect((await patch(c.SHUT!, { status: "active" })).status).toBe(200);
    expect(codes(await who.clientshut!.call("GET", "/client/trips"))).toEqual(["T-SHUT-1"]);
  });

  it("refuses itself, a cycle, another organization's customer and a deleted customer as parent", async () => {
    expect((await patch(c.MILK!, { parentCustomerId: c.MILK })).status).toBe(422);
    expect((await patch(c.APOLLO!, { parentCustomerId: c.APOLLO_DC })).status).toBe(422);
    expect((await patch(c.MILK!, { parentCustomerId: c.OTHER_TENANT })).status).toBe(422);
    expect((await patch(c.MILK!, { parentCustomerId: c.GONE })).status).toBe(422);
    const db = await world.db();
    for (const id of [c.MILK, c.APOLLO]) expect((await db.collection("customers").findOne({ _id: id as never }))?.parentCustomerId, id).toBeNull();
  });

  it("refuses the second half of A under B then B under A", async () => {
    const make = async (code: string) => (await as.adminA.call("POST", "/customers", { code, name: code })).data.id as string;
    const a = await make("CYCLE-A");
    const b = await make("CYCLE-B");
    expect((await patch(a, { parentCustomerId: b })).status).toBe(200);
    expect((await patch(b, { parentCustomerId: a })).status).toBe(422);
    expect((await (await world.db()).collection("customers").findOne({ _id: b as never }))?.parentCustomerId).toBeNull();
  });
});

describe("the Department login cannot probe or attach existing accounts", () => {
  const refusal = "This email or phone number cannot be used for a new client login. Use a different one.";

  it("gives one answer for a staff email, another organization's email and a staff phone, and attaches nobody", async () => {
    const db = await world.db();
    const phone = "+919876500001";
    await db.collection("users").updateOne({ _id: world.users.financeA.id as never }, { $set: { phone } });
    const tries = [
      { email: world.users.adminA.email },
      { email: world.users.adminA.email.toUpperCase() },
      { email: world.users.adminB.email },
      { email: "adminb2@example.test" },
      { email: `fresh-${uuidv7()}@example.test`, phone },
    ];
    for (const extra of tries) {
      const r = await who.dept!.call("POST", "/users", body("client_viewer", extra));
      expect(r.status, JSON.stringify(extra)).toBe(409);
      expect(r.data.detail, JSON.stringify(extra)).toBe(refusal);
      expect(JSON.stringify(r.data)).not.toMatch(/adminA|adminB|financeA|adminb2/i);
    }
    for (const u of [world.users.adminB.id, world.users.financeA.id]) {
      expect(await db.collection("memberships").countDocuments({ userId: u as never, tenantId: world.tenantA as never }), u).toBe(u === world.users.financeA.id ? 1 : 0);
    }
    const role = await db.collection("roles").findOne({ key: "client_viewer", tenantId: null });
    expect(await db.collection("memberships").countDocuments({ tenantId: world.tenantA as never, roleId: role!._id, userId: { $in: [world.users.adminA.id, world.users.adminB.id, world.users.financeA.id] } as never })).toBe(0);
  });

  it("an existing client login here gets the usual 'already has access'; a new address still works", async () => {
    const again = await who.dept!.call("POST", "/users", body("client_viewer", { email: "clientmrf@example.test" }));
    expect(again.status).toBe(409);
    expect(again.data.detail).toBe("This person already has access to this organization.");
    expect((await who.dept!.call("POST", "/users", body("client_viewer"))).status).toBe(201);
  });

  it("the tenant admin keeps today's behaviour: another organization's admin is invited, not refused", async () => {
    const r = await as.adminA.call("POST", "/users", body("client_viewer", { email: "adminb2@example.test", name: "Typed Name" }));
    expect(r.status).toBe(201);
    expect(r.data.name).toBe("Typed Name");
    expect(r.data.status).toBe("invited");
  });
});

describe("list exports", () => {
  const exports = ["/trips/export", "/vehicles/export", "/drivers/export", "/advances/export", "/finance/invoices/export", "/fuel/transactions/export", "/finance/entries/export"];

  it("a client login is refused every list export, customers included", async () => {
    for (const path of [...exports, "/customers/export"]) expect((await who.clientmrf!.call("GET", path)).status, path).toBe(403);
  });

  it("the Department login is refused every list export except customers (it holds customer.read)", async () => {
    for (const path of exports) expect((await who.dept!.call("GET", path)).status, path).toBe(403);
    expect((await who.dept!.call("GET", "/customers/export")).status).toBe(200);
  });
});

function body(roleKey: string, extra: Record<string, unknown> = {}) {
  return { name: "New Client", email: `n${uuidv7()}@example.test`, roleKey, scopeType: roleKey === "client_viewer" ? "customer" : "tenant", vendorIds: [], customerIds: roleKey === "client_viewer" ? [c.MRF] : [], ...extra };
}
