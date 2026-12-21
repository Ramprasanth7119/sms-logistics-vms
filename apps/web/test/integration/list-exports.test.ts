/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed worksheet cells */
import ExcelJS from "exceljs";
import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { backend, buildWorld, signInAll, type Client, type Who, type World } from "./world";

// Client item 8: "Download Excel" on every list. Each export takes the list's filters and
// permission and returns a formatted .xlsx; scoping is the list's own (col()).

let world: World;
let as: Record<Who, Client>;

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The raw file: the shared client parses every body as JSON, which an xlsx is not. */
async function file(who: Client | null, path: string) {
  const { dispatch } = await backend();
  const url = new URL(`http://localhost/api/v1${path}`);
  const res = await dispatch(new Request(url, { method: "GET", headers: { "x-forwarded-for": "10.0.0.2", ...(who ? { authorization: `Bearer ${who.token}` } : {}) } }), url.pathname.replace(/^\/api\/v1\//, "").split("/"));
  return res;
}

async function sheet(who: Client, path: string) {
  const res = await file(who, path);
  expect(res.status, path).toBe(200);
  expect(res.headers.get("content-type")).toBe(XLSX);
  expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="[a-z]+-\d{4}-\d{2}-\d{2}\.xlsx"$/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as never);
  const ws = wb.worksheets[0]!;
  const rows: any[][] = [];
  ws.eachRow((r, i) => i > 1 && rows.push((r.values as any[]).slice(1)));
  const header = (ws.getRow(1).values as any[]).slice(1) as string[];
  return { ws, header, rows, col: (name: string) => header.indexOf(name) };
}

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const db = await world.db();
  const { doc } = await import("@/server/seed/db");
  const put = (table: string, values: Record<string, unknown>) => db.collection(table).insertOne(doc(table as never, values) as never);
  const t = world.tenantA;

  const vehicle = (vendorId: string, registrationNumber: string) => ({ id: uuidv7(), tenantId: t, vendorId, registrationNumber, vehicleType: "hcv" });
  const veh1 = vehicle(world.v1, "TN01AA0001");
  const veh2 = vehicle(world.v2, "TN02BB0002");
  await put("vehicles", veh1);
  await put("vehicles", veh2);

  const customer = { id: uuidv7(), tenantId: t, code: "C1", name: "Alpha Traders" };
  await put("customers", customer);
  await put("customers", { id: uuidv7(), tenantId: world.tenantB, code: "CB", name: "Tenant B Customer" });

  await put("trips", { id: uuidv7(), tenantId: t, vendorId: world.v1, code: "TR-EX-1", status: "running", driverId: world.drivers.a, vehicleId: veh1.id, customerId: customer.id, incomeAmount: "12000.50" });
  await put("trips", { id: uuidv7(), tenantId: t, vendorId: world.v1, code: "TR-EX-2", status: "scheduled", driverId: world.drivers.b });
  await db.collection("trips").updateOne({ code: "TR-EX-2" }, { $set: { indentType: "additional", thirdParty: true } });
  await put("trips", { id: uuidv7(), tenantId: t, vendorId: world.v2, code: "TR-EX-3", status: "running", driverId: world.drivers.v2 });

  await put("invoices", { id: uuidv7(), tenantId: t, customerId: customer.id, number: "INV-1", invoiceDate: "2026-12-01", dueDate: "2026-12-31", taxType: "intra", status: "issued", taxable: "1000.10", total: "1180.12", paid: "0.00" });
  await put("invoices", { id: uuidv7(), tenantId: t, customerId: customer.id, number: "INV-2", invoiceDate: "2026-12-02", dueDate: "2027-01-01", taxType: "intra", status: "paid", taxable: "500.00", total: "590.00", paid: "590.00" });

  const fuel = (vendorId: string, vehicleId: string, status: string, totalCost: string) => ({ id: uuidv7(), tenantId: t, vendorId, vehicleId, filledAt: new Date("2026-12-10T05:00:00Z"), litres: "50.00", totalCost, source: "manual", status });
  await put("fuel_transactions", fuel(world.v1, veh1.id, "approved", "4500.75"));
  await put("fuel_transactions", fuel(world.v1, veh1.id, "pending", "100.00"));
  await put("fuel_transactions", fuel(world.v2, veh2.id, "approved", "999.00"));

  const toll = { id: uuidv7(), tenantId: t, kind: "expense", code: "toll", name: "Toll / FASTag" };
  const other = { id: uuidv7(), tenantId: t, kind: "expense", code: "misc", name: "Misc" };
  await put("finance_categories", toll);
  await put("finance_categories", other);
  const entry = (categoryId: string, total: string) => ({ id: uuidv7(), tenantId: t, vendorId: world.v1, categoryId, kind: "expense", entryDate: "2026-12-05", amount: total, total, status: "posted" });
  await put("finance_entries", entry(toll.id, "350.25"));
  await put("finance_entries", entry(other.id, "70.00"));
  tollCategory = toll.id;

  for (const [amount, driverId] of [[500, world.drivers.a], [750.5, world.drivers.b]] as const) {
    const r = await as.opsA.call("POST", "/advances", { driverId, type: "food", amount }, { "idempotency-key": uuidv7() });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
});

let tollCategory = "";

describe("list exports", () => {
  it("rejects a signed-out caller", async () => {
    for (const p of ["/trips", "/vehicles", "/drivers", "/advances", "/finance/invoices", "/fuel/transactions", "/finance/entries", "/customers"]) {
      expect((await file(null, `${p}/export`)).status, p).toBe(401);
    }
  });

  it("refuses a role that cannot read the list", async () => {
    for (const p of ["/vehicles", "/drivers", "/advances", "/finance/invoices", "/fuel/transactions", "/finance/entries", "/customers"]) {
      expect((await file(as.driverA, `${p}/export`)).status, p).toBe(403);
    }
    expect((await file(as.operatorV1, "/finance/invoices/export")).status).toBe(403);
  });

  it("trips: one formatted sheet, the list's filters, tenant and vendor scoping", async () => {
    const all = await sheet(as.adminA, "/trips/export?view=all");
    expect(all.header[0]).toBe("Trip");
    expect(all.rows.map((r) => r[0]).sort()).toEqual(["TR-EX-1", "TR-EX-2", "TR-EX-3"]);
    expect(all.ws.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(all.ws.getRow(1).font?.bold).toBe(true);
    const income = all.col("Income");
    expect(all.rows.find((r) => r[0] === "TR-EX-1")![income]).toBe(12000.5);
    expect(all.ws.getColumn(income + 1).numFmt).toBe('"₹"#,##0.00');
    const cells = (code: string) => ["Indent type", "3PL", "LR copy"].map((h) => all.rows.find((r) => r[0] === code)![all.col(h)]);
    expect(cells("TR-EX-1")).toEqual(["Actual", "No", "No"]);
    expect(cells("TR-EX-2")).toEqual(["Additional", "Yes", "No"]);

    const running = await sheet(as.adminA, "/trips/export?view=all&status=running");
    expect(running.rows.map((r) => r[0]).sort()).toEqual(["TR-EX-1", "TR-EX-3"]);
    const found = await sheet(as.adminA, "/trips/export?view=all&search=TR-EX-2");
    expect(found.rows.map((r) => r[0])).toEqual(["TR-EX-2"]);
    // A vendor user sees only their vendor's trips, as the list does.
    const v1 = await sheet(as.opsV1, "/trips/export?view=all");
    expect(v1.rows.map((r) => r[0]).sort()).toEqual(["TR-EX-1", "TR-EX-2"]);
    expect((await sheet(as.adminB, "/trips/export?view=all")).rows).toHaveLength(0);
  });

  it("rejects a filter it does not know without echoing it", async () => {
    const res = await file(as.adminA, "/trips/export?status=%3Cscript%3E");
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain("<script>");
  });

  it("vehicles and drivers: scoped to the vendor, filtered by search", async () => {
    expect((await sheet(as.adminA, "/vehicles/export")).rows.map((r) => r[0]).sort()).toEqual(["TN01AA0001", "TN02BB0002"]);
    expect((await sheet(as.opsV1, "/vehicles/export")).rows.map((r) => r[0])).toEqual(["TN01AA0001"]);
    expect((await sheet(as.adminA, "/vehicles/export?search=TN02")).rows.map((r) => r[0])).toEqual(["TN02BB0002"]);
    const drivers = await sheet(as.adminA, "/drivers/export");
    expect(drivers.rows).toHaveLength(3);
    expect((await sheet(as.opsV1, "/drivers/export")).rows).toHaveLength(2);
  });

  it("advances: money as numbers, status filter honoured", async () => {
    const all = await sheet(as.adminA, "/advances/export");
    expect(all.rows).toHaveLength(2);
    const amount = all.col("Amount");
    expect(all.rows.map((r) => r[amount]).sort((a, b) => a - b)).toEqual([500, 750.5]);
    expect(all.ws.getColumn(amount + 1).numFmt).toBe('"₹"#,##0.00');
    expect((await sheet(as.adminA, "/advances/export?status=paid")).rows).toHaveLength(0);
  });

  it("invoices: exact money and the status filter", async () => {
    const all = await sheet(as.financeA, "/finance/invoices/export");
    expect(all.rows).toHaveLength(2);
    const total = all.col("Total");
    expect(all.rows.find((r) => r[0] === "INV-1")![total]).toBe(1180.12);
    expect(all.ws.getColumn(all.col("Invoice date") + 1).numFmt).toBe("dd-mm-yyyy");
    const paid = await sheet(as.financeA, "/finance/invoices/export?status=paid");
    expect(paid.rows.map((r) => r[0])).toEqual(["INV-2"]);
  });

  it("fuel: status filter and vendor scoping", async () => {
    expect((await sheet(as.adminA, "/fuel/transactions/export")).rows).toHaveLength(3);
    const pending = await sheet(as.adminA, "/fuel/transactions/export?status=pending");
    expect(pending.rows).toHaveLength(1);
    expect(pending.rows[0]![pending.col("Total cost")]).toBe(100);
    expect((await sheet(as.opsV1, "/fuel/transactions/export")).rows).toHaveLength(2);
  });

  it("toll: the entries export with the toll category filter", async () => {
    const toll = await sheet(as.financeA, `/finance/entries/export?kind=expense&categoryId=${tollCategory}`);
    expect(toll.rows).toHaveLength(1);
    expect(toll.rows[0]![toll.col("Total")]).toBe(350.25);
    expect((await sheet(as.financeA, "/finance/entries/export")).rows).toHaveLength(2);
  });

  it("customers: tenant scoping and search", async () => {
    const all = await sheet(as.adminA, "/customers/export");
    expect(all.rows.map((r) => r[1])).toEqual(["Alpha Traders"]);
    expect((await sheet(as.adminA, "/customers/export?search=zzz")).rows).toHaveLength(0);
    expect((await sheet(as.adminB, "/customers/export")).rows.map((r) => r[1])).toEqual(["Tenant B Customer"]);
  });

  it("writes an audit row for an export", async () => {
    const db = await world.db();
    const row = await db.collection("audit_logs").findOne({ action: "list.exported", "after.list": "customers" } as never);
    expect(row).toBeTruthy();
  });
});
