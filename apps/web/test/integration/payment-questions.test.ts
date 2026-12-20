/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { addDays, todayIST, uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, type Client, request, signIn, signInAll, type Who, type World } from "./world";

// Admin asks finance why a trip's payment is pending; finance replies; both by the bell.

let world: World;
let as: Record<Who, Client>;
let finance2: Client;
let client: Client;
let n = 0;
const today = todayIST();
const WHY = "Why is this payment pending?";

async function put(table: string, values: Record<string, unknown>, raw: Record<string, unknown> = {}) {
  const { doc } = await import("@/server/seed/db");
  const d = { ...doc(table as never, values), ...raw };
  await (await world.db()).collection(table).insertOne(d as never);
  return d._id as string;
}
const trip = (billing: Record<string, unknown> | null = null, extra: Record<string, unknown> = {}) =>
  put("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code: `PQ-${++n}`, status: "completed", incomeAmount: "100.00", ...extra }, { billing });
async function login(name: string, roleKey: string, scopeType: string, raw: Record<string, unknown> = {}, status = "active") {
  const db = await world.db();
  const admin = await db.collection("users").findOne({ _id: world.users.adminA.id as never });
  const role = await db.collection("roles").findOne({ tenantId: null, key: roleKey });
  const userId = await put("users", { id: uuidv7(), name, email: `${name}@example.test`, passwordHash: admin!.passwordHash, passwordChangedAt: new Date() });
  await put("memberships", { id: uuidv7(), tenantId: world.tenantA, userId, roleId: role!._id, scopeType, status }, raw);
  return userId;
}
const billed = { status: "billed", billDate: addDays(today, -10), invoiceNumber: "B-1", creditDays: 5, dueDate: addDays(today, -5), source: "manual" };
const ask = (who: Client, tripIds: string[], message = WHY) => who.call("POST", "/payment-questions", { tripIds, message });
const bell = async (who: Client, id: string) => ((await who.call("GET", "/notifications/inbox?limit=100")).data.items as any[]).filter((i) => i.link?.includes(id));
const stored = async (id: string) => (await world.db()).collection("payment_questions").findOne({ _id: id as never });
const audits = async (id: string) => (await (await world.db()).collection("audit_logs").find({ entityId: id }).toArray()).map((a) => a.action);

beforeAll(async () => {
  world = await buildWorld();
  await login("finance2", "finance_manager", "tenant");
  await login("financegone", "finance_manager", "tenant", {}, "suspended");
  await login("clientpq", "client_viewer", "customer", { customerIds: [uuidv7()] });
  as = await signInAll(world);
  finance2 = await signIn("finance2@example.test");
  client = await signIn("clientpq@example.test");
});

describe("who may ask, read and reply", () => {
  it("refuses signed-out visitors, every role without finance access, truck owners and client logins", async () => {
    const t = await trip();
    const q = (await ask(as.adminA, [t])).data;
    const calls: [string, string, unknown?][] = [
      ["POST", "/payment-questions", { tripIds: [await trip()], message: WHY }],
      ["GET", "/payment-questions"],
      ["GET", `/payment-questions/${q.id}`],
      ["POST", `/payment-questions/${q.id}/reply`, { reply: "x" }],
    ];
    for (const [m, p, b] of calls) {
      expect((await request(null, m, p, b)).status).toBe(401);
      for (const who of [as.opsA, as.operatorV1, as.driverA, as.viewerA, as.vendorAdminV1, client]) expect((await who.call(m, p, b)).status).toBe(403);
    }
    expect((await stored(q.id))!.status).toBe("open");
  });
});

describe("asking", () => {
  it("stores one question for several trips and tells each active finance user once", async () => {
    const trips = [await trip(), await trip(billed)];
    const res = await ask(as.adminA, [...trips, trips[0]!], `  ${WHY}  `);
    expect(res.status).toBe(201);
    expect(res.data).toMatchObject({ status: "open", message: WHY, reply: null, askedBy: { id: world.users.adminA.id } });
    expect(res.data.trips.map((t: any) => t.id).sort()).toEqual([...trips].sort());
    expect(await stored(res.data.id)).toMatchObject({ tenantId: world.tenantA, status: "open", askedBy: world.users.adminA.id, tripIds: trips });
    expect(await audits(res.data.id)).toEqual(["payment_question.asked"]);
    for (const f of [as.financeA, finance2]) {
      const items = await bell(f, res.data.id);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ title: "adminA asks about 2 trips", body: WHY, read: false, alertId: null });
    }
    expect(await bell(as.adminA, res.data.id)).toEqual([]);
    const sent = await (await world.db()).collection("notification_deliveries").find({ link: { $regex: res.data.id } }).toArray();
    expect(sent).toHaveLength(2);
  });

  it("does not notify the finance user who asks", async () => {
    const res = await ask(as.financeA, [await trip()]);
    expect(await bell(as.financeA, res.data.id)).toEqual([]);
    expect(await bell(finance2, res.data.id)).toHaveLength(1);
  });

  it("refuses paid, running, unknown and another tenant's trips, and stores nothing", async () => {
    const db = await world.db();
    const before = await db.collection("payment_questions").countDocuments();
    const good = await trip();
    expect((await ask(as.adminA, [good, await trip({ ...billed, status: "paid", paidDate: today })])).status).toBe(409);
    expect((await ask(as.adminA, [good, await trip(null, { status: "running" })])).status).toBe(409);
    expect((await ask(as.adminA, [good, uuidv7()])).status).toBe(404);
    expect((await ask(as.adminB, [good])).status).toBe(404);
    expect(await db.collection("payment_questions").countDocuments()).toBe(before);
  });

  it("checks the message and the number of trips", async () => {
    const t = await trip();
    for (const body of [{ tripIds: [t], message: "  " }, { tripIds: [t], message: "x".repeat(501) }, { tripIds: [], message: WHY }, { tripIds: Array.from({ length: 51 }, () => uuidv7()), message: WHY }, { tripIds: ["no"], message: WHY }]) {
      expect((await as.adminA.call("POST", "/payment-questions", body)).status).toBe(422);
    }
  });

  it("refuses a second open question about a trip and names the trip, also when two arrive together", async () => {
    const t = await trip();
    const code = `PQ-${n}`;
    const both = await Promise.all([ask(as.adminA, [t]), ask(finance2, [t])]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const again = await ask(as.adminA, [await trip(), t]);
    expect(again.status).toBe(409);
    expect(again.data.detail).toContain(code);
  });

  it("is refused when nobody in finance can get it", async () => {
    const db = await world.db();
    const t = await put("trips", { id: uuidv7(), tenantId: world.tenantB, vendorId: uuidv7(), code: "PQ-B", status: "completed" });
    const res = await ask(as.adminB, [t]);
    expect(res.status).toBe(409);
    expect(await db.collection("payment_questions").countDocuments({ tenantId: world.tenantB as never })).toBe(0);
  });
});

describe("replying", () => {
  it("closes the question, tells the person who asked, and lets the trip be asked about again", async () => {
    const t = await trip();
    const q = (await ask(as.adminA, [t])).data;
    expect((await as.financeA.call("POST", `/payment-questions/${q.id}/reply`, { reply: " " })).status).toBe(422);
    const res = await as.financeA.call("POST", `/payment-questions/${q.id}/reply`, { reply: "Waiting for POD" });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ status: "answered", reply: "Waiting for POD", repliedBy: { name: "financeA" } });
    expect(await stored(q.id)).toMatchObject({ status: "answered", reply: "Waiting for POD", repliedBy: world.users.financeA.id });
    expect((await audits(q.id)).sort()).toEqual(["payment_question.answered", "payment_question.asked"]);
    expect(await bell(as.adminA, q.id)).toMatchObject([{ title: "financeA replied", body: "Waiting for POD" }]);
    const twice = await finance2.call("POST", `/payment-questions/${q.id}/reply`, { reply: "Other" });
    expect(twice.status).toBe(409);
    expect((await stored(q.id))!.reply).toBe("Waiting for POD");
    expect((await ask(as.adminA, [t])).status).toBe(201);
  });

  it("does not let the person who asked answer it", async () => {
    const q = (await ask(as.adminA, [await trip()])).data;
    expect((await as.adminA.call("POST", `/payment-questions/${q.id}/reply`, { reply: "me" })).status).toBe(409);
  });

  it("closes by itself once every trip in it is paid", async () => {
    const [a, b] = [await trip(), await trip(billed)];
    const q = (await ask(as.adminA, [a, b])).data;
    const pay = (id: string) => as.financeA.call("PUT", `/trips/${id}/billing`, { status: "paid", billDate: addDays(today, -3), invoiceNumber: "B-9", creditDays: 2, paidDate: today, version: 1 });
    expect((await pay(a)).status).toBe(200);
    expect((await stored(q.id))!.status).toBe("open");
    expect((await pay(b)).status).toBe(200);
    expect(await stored(q.id)).toMatchObject({ status: "answered", reply: "Marked as paid" });
    expect(await bell(as.adminA, q.id)).toHaveLength(1);
    expect(await audits(q.id)).toContain("payment_question.answered");
  });

  it("closes when the trip's VMS invoice is paid in full, not when it is part paid", async () => {
    const customerId = await put("customers", { id: uuidv7(), tenantId: world.tenantA, code: "PQC", name: "Invoice Co" });
    const t = await trip(null, { customerId });
    const inv = (await as.financeA.call("POST", "/finance/invoices", { customerId, invoiceDate: today, tripIds: [t], gstRate: "0" })).data;
    const issued = (await as.financeA.call("POST", `/finance/invoices/${inv.id}/issue`, { version: inv.version })).data;
    expect(issued.status).toBe("issued");
    const q = (await ask(as.adminA, [t])).data;
    const receive = (amount: string) =>
      as.financeA.call("POST", "/finance/payments", { direction: "received", customerId, paymentDate: today, amount, mode: "bank_transfer", allocations: [{ invoiceId: inv.id, amount }] });
    expect((await receive("40.00")).status).toBe(201);
    expect((await stored(q.id))!.status).toBe("open");
    expect((await receive("60.00")).status).toBe(201);
    expect(await stored(q.id)).toMatchObject({ status: "answered", reply: "Marked as paid" });
    expect(await bell(as.adminA, q.id)).toHaveLength(1);
    expect((await audits(q.id)).sort()).toEqual(["payment_question.answered", "payment_question.asked"]);

    // the payments list can show one client only
    const otherClient = await put("customers", { id: uuidv7(), tenantId: world.tenantA, code: "PQD", name: "Other Co" });
    const other = { direction: "received", customerId: otherClient, paymentDate: today, amount: "25.00", mode: "bank_transfer", allocations: [] };
    expect((await as.financeA.call("POST", "/finance/payments", other)).status).toBe(201);
    const list = async (id: string) => (await as.financeA.call("GET", `/finance/payments?customerId=${id}`)).data.items.map((p: { amount: string }) => p.amount).sort();
    expect(await list(customerId)).toEqual(["40.00", "60.00"]);
    expect(await list(otherClient)).toEqual(["25.00"]);
    expect(await list(uuidv7())).toEqual([]);
  });
});

describe("reading", () => {
  it("lists by status and trip, pages, and shows the latest question on the payment list", async () => {
    const t = await trip();
    const first = (await ask(as.adminA, [t])).data;
    await as.financeA.call("POST", `/payment-questions/${first.id}/reply`, { reply: "Soon" });
    const second = (await ask(as.adminA, [t])).data;
    const of = async (qs: string) => ((await as.financeA.call("GET", `/payment-questions?${qs}`)).data.items as any[]).map((q) => q.id);
    expect(await of(`tripId=${t}`)).toEqual([second.id, first.id]);
    expect(await of(`tripId=${t}&status=open`)).toEqual([second.id]);
    const page = (await as.adminA.call("GET", "/payment-questions?limit=1")).data;
    expect(page.items[0].id).toBe(second.id);
    expect((await as.adminA.call("GET", `/payment-questions?limit=1&cursor=${page.nextCursor}`)).data.items[0].id).toBe(first.id);
    const row = async (who: Client, query: string) => ((await who.call("GET", `/trips?view=all&limit=200${query}`)).data.items as any[]).find((x) => x.id === t);
    expect((await row(as.adminA, "&payment=unbilled")).paymentQuestion).toMatchObject({ id: second.id, status: "open" });
    expect((await row(as.adminA, "")).paymentQuestion).toBeUndefined();
    expect((await row(as.opsA, "&payment=unbilled")).paymentQuestion).toBeUndefined();
    expect((await row(as.vendorAdminV1, "&payment=unbilled")).paymentQuestion).toBeUndefined();
  });

  it("shows another tenant nothing", async () => {
    const q = (await ask(as.adminA, [await trip()])).data;
    expect((await as.adminB.call("GET", "/payment-questions")).data.items).toEqual([]);
    expect((await as.adminB.call("GET", `/payment-questions/${q.id}`)).status).toBe(404);
    expect((await as.adminB.call("POST", `/payment-questions/${q.id}/reply`, { reply: "x" })).status).toBe(404);
  });
});
