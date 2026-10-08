import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fleetApi } from "./fleet-helpers";
import { API, bearer, createTestApp, login, seededEmail, type Session, type TestApp } from "./helpers";

let t: TestApp;
let admin: Session;
let ops: Session;
let finance: Session;
let mrfAdmin: Session;
let milkAdmin: Session;
let viewer: Session;
let fleet: ReturnType<typeof fleetApi>;
let cat: Record<string, string>;

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
const patch = (s: Session, path: string, body: object) => t.http().patch(`${API}${path}`).set(bearer(s)).send(body);

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const unique = () => `${Date.now()}`.slice(-6) + Math.random().toString(36).slice(2, 5).toUpperCase();

beforeAll(async () => {
  t = await createTestApp();
  [admin, ops, finance, mrfAdmin, milkAdmin, viewer] = (await Promise.all(["admin", "ops", "finance", "mrf.admin", "milk.admin", "viewer"].map((u) => login(t, seededEmail("b", u))))) as [Session, Session, Session, Session, Session, Session];
  fleet = fleetApi(t, "b");
  const cats = await get(finance, "/finance/categories");
  expect(cats.status).toBe(200);
  cat = Object.fromEntries(cats.body.map((c: { code: string; id: string }) => [c.code, c.id]));
});
afterAll(() => t.close());

async function customer(gstin: string | null) {
  const res = await post(admin, "/customers", { code: `FC${unique()}`, name: `Finance Test ${unique()}`, gstin, paymentTermsDays: 15 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string };
}

async function supplier() {
  const res = await post(admin, "/suppliers", { code: `FS${unique()}`, name: `Workshop ${unique()}`, types: ["workshop"] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string };
}

/** A completed fixed-rate trip of the MRF vendor for the customer. */
async function completedTrip(customerId: string, rate = "25000.00") {
  const { vehicle } = await fleet.crewed(admin);
  const created = await post(ops, "/trips", {
    vendorId: fleet.vendorId("MRF"),
    customerId,
    lrNumber: `LR${unique()}`,
    rateType: "fixed",
    rateAmount: rate,
    plannedDepartureAt: new Date(Date.now() + 600_000).toISOString(),
    stops: [{ kind: "pickup", name: "Chennai Port", latitude: 13.08, longitude: 80.29 }, { kind: "drop", name: "Sriperumbudur", latitude: 12.97, longitude: 79.94 }],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  let trip = (await post(ops, `/trips/${created.body.id}/assign`, { vehicleId: vehicle.id, version: created.body.version })).body;
  trip = (await post(ops, `/trips/${trip.id}/start`, { version: trip.version, odometerKm: "50000.0" })).body;
  trip = (await post(ops, `/trips/${trip.id}/arrive`, { version: trip.version })).body;
  trip = (await post(ops, `/trips/${trip.id}/complete`, { version: trip.version, odometerKm: "50045.0" })).body;
  expect(trip.status, JSON.stringify(trip)).toBe("completed");
  return { trip, vehicle };
}

describe("finance entries", () => {
  it("posts freight income automatically when a trip completes", async () => {
    const c = await customer(null);
    const { trip, vehicle } = await completedTrip(c.id, "18000.00");
    const res = await get(finance, `/finance/entries?tripId=${trip.id}`);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ kind: "income", source: "trip", status: "posted", total: "18000.00", category: { code: "freight" }, vehicle: { id: vehicle.id } });

    const pnl = await get(finance, `/finance/pnl?from=${today()}&to=${today()}&groupBy=vehicle&vehicleId=${vehicle.id}`);
    expect(pnl.status, JSON.stringify(pnl.body)).toBe(200);
    const row = pnl.body.rows.find((r: { id: string }) => r.id === vehicle.id);
    expect(row).toMatchObject({ revenue: "18000.00", trips: 1 });
  });

  it("runs draft → submitted → approved → posted, and corrects posted entries by reversal", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const created = await post(mrfAdmin, "/finance/entries", { kind: "expense", categoryId: cat.toll, vendorId: fleet.vendorId("MRF"), vehicleId: vehicle.id, entryDate: today(), amount: "1450.00", reference: "FASTag", submit: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ status: "submitted", total: "1450.00", source: "manual" });

    // The vendor admin records but cannot approve; another vendor cannot see it.
    expect((await post(mrfAdmin, `/finance/entries/${created.body.id}/approve`, { version: created.body.version })).status).toBe(403);
    expect((await get(milkAdmin, `/finance/entries/${created.body.id}`)).status).toBe(404);

    const rejected = await post(finance, `/finance/entries/${created.body.id}/reject`, { version: created.body.version });
    expect(rejected.status).toBe(422);
    const back = await post(finance, `/finance/entries/${created.body.id}/reject`, { version: created.body.version, reason: "Attach the FASTag statement" });
    expect(back.body).toMatchObject({ status: "rejected", rejectReason: "Attach the FASTag statement" });
    const edited = await patch(mrfAdmin, `/finance/entries/${created.body.id}`, { amount: "1400.00", version: back.body.version });
    expect(edited.body).toMatchObject({ status: "draft", total: "1400.00", rejectReason: null });
    const submitted = await post(mrfAdmin, `/finance/entries/${created.body.id}/submit`, { version: edited.body.version });
    const approved = await post(finance, `/finance/entries/${created.body.id}/approve`, { version: submitted.body.version });
    expect(approved.body.status).toBe("approved");
    const posted = await post(finance, `/finance/entries/${created.body.id}/post`, { version: approved.body.version });
    expect(posted.body.status).toBe("posted");

    // Posted entries cannot change.
    expect((await patch(finance, `/finance/entries/${created.body.id}`, { amount: "1.00", version: posted.body.version })).status).toBe(409);
    expect((await post(finance, `/finance/entries/${created.body.id}/reverse`, { version: posted.body.version })).status).toBe(422);
    const reversal = await post(finance, `/finance/entries/${created.body.id}/reverse`, { version: posted.body.version, reason: "Duplicate of statement" });
    expect(reversal.status, JSON.stringify(reversal.body)).toBe(200);
    expect(reversal.body).toMatchObject({ status: "posted", total: "-1400.00", reversesId: created.body.id });
    const original = await get(finance, `/finance/entries/${created.body.id}`);
    expect(original.body.reversedById).toBe(reversal.body.id);
    expect((await post(finance, `/finance/entries/${created.body.id}/reverse`, { version: original.body.version, reason: "again" })).status).toBe(409);
  });

  it("validates the category kind and the vehicle's vendor", async () => {
    const { vehicle } = await fleet.crewed(admin, "MILK");
    const base = { categoryId: cat.toll, vendorId: fleet.vendorId("MRF"), entryDate: today(), amount: "100.00" };
    expect((await post(finance, "/finance/entries", { ...base, kind: "income" })).status).toBe(422);
    expect((await post(finance, "/finance/entries", { ...base, kind: "expense", vehicleId: vehicle.id })).status).toBe(422);
    expect((await post(viewer, "/finance/entries", { ...base, kind: "expense" })).status).toBe(403);
  });

  it("closes the books up to a date and allocates vendor-level costs in the vehicle P&L", async () => {
    const closeDay = daysAgo(400);
    expect((await post(finance, "/finance/period", { until: today() })).status).toBe(422);
    expect((await post(finance, "/finance/period", { until: closeDay })).body).toEqual({ closedUntil: closeDay });
    try {
      const late = await post(finance, "/finance/entries", { kind: "expense", categoryId: cat.misc, vendorId: fleet.vendorId("MRF"), entryDate: daysAgo(401), amount: "10.00" });
      expect(late.status).toBe(409);
      const summary = await get(finance, "/finance/summary");
      expect(summary.body.closedUntil).toBe(closeDay);
    } finally {
      await post(finance, "/finance/period", { until: null });
    }

    // A dedicated vendor-level expense in a quiet window, split between the vendor's vehicles.
    const day = daysAgo(300);
    const ins = await post(finance, "/finance/entries", { kind: "expense", categoryId: cat.insurance, vendorId: fleet.vendorId("APOLLO"), entryDate: day, amount: "9000.00", submit: true });
    const posted = await post(finance, `/finance/entries/${ins.body.id}/post`, { version: ins.body.version });
    expect(posted.body.status).toBe("posted");
    const pnl = await get(finance, `/finance/pnl?from=${day}&to=${day}&groupBy=vehicle&vendorId=${fleet.vendorId("APOLLO")}`);
    expect(pnl.status).toBe(200);
    const allocated = pnl.body.rows.reduce((s: number, r: { allocated: string }) => s + Number(r.allocated), 0);
    expect(allocated).toBeCloseTo(9000, 2);
    expect(pnl.body.totals.expenses).toBe("9000.00");
    const byVendor = await get(finance, `/finance/pnl?from=${day}&to=${day}&groupBy=vendor&vendorId=${fleet.vendorId("APOLLO")}`);
    expect(byVendor.body.rows[0]).toMatchObject({ id: fleet.vendorId("APOLLO"), expenses: "9000.00", profit: "-9000.00" });
  });
});

describe("GST invoices", () => {
  async function sellerBranch(state: string) {
    const res = await get(admin, "/branches");
    const b = (res.body.items ?? res.body).find((x: { gstin: string | null }) => x.gstin?.startsWith(state));
    expect(b, `a branch with a GSTIN in state ${state}`).toBeTruthy();
    return b as { id: string; gstin: string };
  }

  it("bills completed trips with CGST + SGST inside the state and numbers the invoice on issue", async () => {
    const branch = await sellerBranch("33");
    const c = await customer("33AABCT1332L1ZQ");
    const { trip } = await completedTrip(c.id, "20000.00");
    const unbilled = await get(finance, `/finance/customers/${c.id}/unbilled-trips`);
    expect(unbilled.body.map((x: { id: string }) => x.id)).toEqual([trip.id]);

    const draft = await post(finance, "/finance/invoices", { customerId: c.id, branchId: branch.id, invoiceDate: today(), tripIds: [trip.id], gstRate: "12" });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect(draft.body).toMatchObject({ status: "draft", number: null, taxType: "intra", taxable: "20000.00", cgst: "1200.00", sgst: "1200.00", igst: "0.00", total: "22400.00", balance: "22400.00" });
    expect(draft.body.lines[0]).toMatchObject({ tripId: trip.id, hsnSac: "9965", amount: "20000.00", taxAmount: "2400.00" });
    expect((await get(finance, `/finance/customers/${c.id}/unbilled-trips`)).body).toEqual([]);
    expect((await post(finance, "/finance/invoices", { customerId: c.id, invoiceDate: today(), tripIds: [trip.id] })).status).toBe(409);

    const issued = await post(finance, `/finance/invoices/${draft.body.id}/issue`, { version: draft.body.version });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    expect(issued.body.number).toMatch(/^INV\/\d{4}-\d{2}\/\d{5}$/);
    expect(issued.body).toMatchObject({ status: "issued", supplierGstin: branch.gstin, customerGstin: "33AABCT1332L1ZQ", placeOfSupply: "33" });
    expect((await post(finance, `/finance/invoices/${draft.body.id}/issue`, { version: issued.body.version })).status).toBe(409);

    // Part payment, then the rest; a paid invoice cannot be cancelled.
    const part = await post(finance, "/finance/payments", { direction: "received", customerId: c.id, paymentDate: today(), amount: "10000.00", mode: "upi", reference: "UPI-1", allocations: [{ invoiceId: draft.body.id, amount: "10000.00" }] });
    expect(part.status, JSON.stringify(part.body)).toBe(201);
    expect(part.body).toMatchObject({ unallocated: "0.00", allocations: [{ documentId: draft.body.id, amount: "10000.00" }] });
    let inv = await get(finance, `/finance/invoices/${draft.body.id}`);
    expect(inv.body).toMatchObject({ status: "partially_paid", paid: "10000.00", balance: "12400.00" });
    const over = await post(finance, "/finance/payments", { direction: "received", customerId: c.id, paymentDate: today(), amount: "20000.00", mode: "cheque", allocations: [{ invoiceId: draft.body.id, amount: "20000.00" }] });
    expect(over.status).toBe(422);
    const rest = await post(finance, "/finance/payments", { direction: "received", customerId: c.id, paymentDate: today(), amount: "15000.00", mode: "bank_transfer", allocations: [{ invoiceId: draft.body.id, amount: "12400.00" }] });
    expect(rest.body.unallocated).toBe("2600.00");
    inv = await get(finance, `/finance/invoices/${draft.body.id}`);
    expect(inv.body).toMatchObject({ status: "paid", balance: "0.00" });
    expect(inv.body.payments).toHaveLength(2);
    expect((await post(finance, `/finance/invoices/${draft.body.id}/cancel`, { version: inv.body.version, reason: "Wrong rate" })).status).toBe(409);
  });

  it("charges IGST across states and frees the trips of a cancelled invoice", async () => {
    const branch = await sellerBranch("33");
    const c = await customer("29AABCT1332L1ZU");
    const { trip } = await completedTrip(c.id, "10000.00");
    const draft = await post(finance, "/finance/invoices", { customerId: c.id, branchId: branch.id, invoiceDate: today(), tripIds: [trip.id], gstRate: "5", lines: [{ description: "Loading charges", quantity: "2", unit: "hrs", rate: "750.00", gstRate: "18", hsnSac: "9967" }] });
    expect(draft.body).toMatchObject({ taxType: "inter", taxable: "11500.00", cgst: "0.00", sgst: "0.00", igst: "770.00", total: "12270.00" });
    expect((await post(viewer, "/finance/invoices", { customerId: c.id, invoiceDate: today(), tripIds: [trip.id] })).status).toBe(403);
    const cancelled = await post(finance, `/finance/invoices/${draft.body.id}/cancel`, { version: draft.body.version, reason: "Customer asked for one invoice per month" });
    expect(cancelled.body.status).toBe("cancelled");
    expect((await get(finance, `/finance/customers/${c.id}/unbilled-trips`)).body.map((x: { id: string }) => x.id)).toEqual([trip.id]);
  });

  it("reports receivables, GST output and unbilled trips", async () => {
    const c = await customer("27AABCT1332L1ZT");
    const { trip } = await completedTrip(c.id, "5000.00");
    await completedTrip(c.id, "6000.00"); // left unbilled
    const draft = await post(finance, "/finance/invoices", { customerId: c.id, invoiceDate: today(), tripIds: [trip.id] });
    await post(finance, `/finance/invoices/${draft.body.id}/issue`, { version: draft.body.version });

    const res = await get(finance, "/finance/summary");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Number(res.body.receivables.total)).toBeGreaterThanOrEqual(5600);
    expect(res.body.receivables.top.map((x: { id: string }) => x.id)).toContain(c.id);
    expect(Number(res.body.gst.outputCgst) + Number(res.body.gst.outputIgst)).toBeGreaterThan(0);
    expect(res.body.cashflow.length).toBeGreaterThan(0);
    expect(res.body.unbilledTrips).toBeGreaterThan(0);
  });
});

describe("supplier bills", () => {
  it("posts the expense on approval, takes payments and reverses a cancelled bill", async () => {
    const s = await supplier();
    const { vehicle } = await fleet.crewed(admin);
    const base = { supplierId: s.id, vendorId: fleet.vendorId("MRF"), vehicleId: vehicle.id, categoryId: cat.repair, billDate: today(), amount: "8000.00", taxAmount: "1440.00", description: "Clutch overhaul" };
    const bill = await post(mrfAdmin, "/finance/bills", { ...base, billNumber: "WS-101" });
    expect(bill.status, JSON.stringify(bill.body)).toBe(201);
    expect(bill.body).toMatchObject({ status: "draft", total: "9440.00", balance: "9440.00" });
    expect((await post(mrfAdmin, "/finance/bills", { ...base, billNumber: "WS-101" })).status).toBe(409);
    expect((await post(finance, "/finance/bills", { ...base, billNumber: "WS-X", categoryId: cat.freight })).status).toBe(422);

    expect((await post(mrfAdmin, `/finance/bills/${bill.body.id}/approve`, { version: bill.body.version })).status).toBe(403);
    const approved = await post(finance, `/finance/bills/${bill.body.id}/approve`, { version: bill.body.version });
    expect(approved.body.status).toBe("approved");
    const entries = await get(finance, `/finance/entries?source=bill&vehicleId=${vehicle.id}`);
    expect(entries.body.items).toHaveLength(1);
    expect(entries.body.items[0]).toMatchObject({ kind: "expense", status: "posted", amount: "8000.00", taxAmount: "1440.00", category: { code: "repair" } });

    const paid = await post(finance, "/finance/payments", { direction: "paid", supplierId: s.id, paymentDate: today(), amount: "5000.00", mode: "bank_transfer", allocations: [{ billId: bill.body.id, amount: "5000.00" }] });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const after = (await get(finance, `/finance/bills?supplierId=${s.id}`)).body.items[0];
    expect(after).toMatchObject({ status: "partially_paid", paid: "5000.00", balance: "4440.00" });
    expect((await post(finance, `/finance/bills/${bill.body.id}/cancel`, { version: after.version })).status).toBe(409);

    // A second bill, approved then cancelled: its posted expense is reversed.
    const second = await post(mrfAdmin, "/finance/bills", { ...base, billNumber: "WS-102", amount: "1200.00", taxAmount: "0.00" });
    const ok = await post(finance, `/finance/bills/${second.body.id}/approve`, { version: second.body.version });
    const cancelled = await post(finance, `/finance/bills/${second.body.id}/cancel`, { version: ok.body.version });
    expect(cancelled.body.status).toBe("cancelled");
    const both = (await get(finance, `/finance/entries?source=bill&vehicleId=${vehicle.id}`)).body.items as { total: string }[];
    expect(both.map((e) => e.total).sort()).toEqual(["-1200.00", "1200.00", "9440.00"]);
    expect((await get(milkAdmin, `/finance/bills?supplierId=${s.id}`)).body.items).toEqual([]);
  });
});
