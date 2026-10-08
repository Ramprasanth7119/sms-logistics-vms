import { REPORTS } from "@vms/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, login, seededEmail, type Session, type TestApp } from "./helpers";

let t: TestApp;
let admin: Session;
let viewer: Session;
let mrfAdmin: Session;
let ops: Session;

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const period = `from=${day(-30)}&to=${day(0)}`;
const close = (a: unknown, b: unknown) => expect(Number(a)).toBeCloseTo(Number(b), 2);

beforeAll(async () => {
  t = await createTestApp();
  [admin, viewer, mrfAdmin, ops] = (await Promise.all(["admin", "viewer", "mrf.admin", "ops"].map((u) => login(t, seededEmail("a", u))))) as [Session, Session, Session, Session];
});
afterAll(() => t.close());

describe("reports", () => {
  it("lists the reports each role may run", async () => {
    const all = await get(admin, "/reports");
    expect(all.body.map((r: { key: string }) => r.key)).toEqual(REPORTS.map((r) => r.key));
    const seen = (await get(viewer, "/reports")).body.map((r: { key: string }) => r.key);
    expect(seen).not.toContain("vendor_pnl");
    expect(seen).toContain("fleet_summary");
    expect((await get(viewer, `/reports/vendor_pnl?${period}`)).status).toBe(403);
    expect((await get(admin, "/reports/unknown")).status).toBe(404);
  });

  it("runs every report", async () => {
    for (const r of REPORTS) {
      if (r.key === "gps_history") continue;
      const res = await get(admin, `/reports/${r.key}?${period}`);
      expect(res.status, `${r.key}: ${JSON.stringify(res.body).slice(0, 300)}`).toBe(200);
      expect(res.body.columns.length, r.key).toBeGreaterThan(1);
      for (const row of res.body.rows.slice(0, 3)) for (const c of res.body.columns) expect(row, `${r.key}.${c.key}`).toHaveProperty(c.key);
      expect(res.body.links).toHaveLength(res.body.rows.length);
    }
    expect((await get(admin, `/reports/gps_history?${period}`)).status).toBe(422);
    const vehicle = (await get(admin, "/vehicles?limit=1")).body.items[0];
    const gps = await get(admin, `/reports/gps_history?from=${day(-1)}&to=${day(0)}&vehicleId=${vehicle.id}`);
    expect(gps.status).toBe(200);
    expect((await get(admin, `/reports/gps_history?from=${day(-10)}&to=${day(0)}&vehicleId=${vehicle.id}`)).status).toBe(422);
  });

  it("reconciles with the finance P&L", async () => {
    const pnl = (await get(admin, `/finance/pnl?${period}&groupBy=vendor`)).body;
    const vendor = (await get(admin, `/reports/vendor_pnl?${period}`)).body;
    close(vendor.totals.revenue, pnl.totals.revenue);
    close(vendor.totals.profit, pnl.totals.profit);
    expect(vendor.rows).toHaveLength(pnl.rows.length);
    const expenses = (await get(admin, `/reports/expense_summary?${period}`)).body;
    const income = (await get(admin, `/reports/income_summary?${period}`)).body;
    close(expenses.totals.amount, pnl.totals.expenses);
    close(income.totals.amount, pnl.totals.revenue);
    const fleet = (await get(admin, `/reports/fleet_summary?${period}`)).body;
    close(fleet.totals.revenue, pnl.totals.revenue);
    close(fleet.totals.profit, Number(pnl.totals.revenue) - Number(pnl.totals.expenses));

    const ar = await get(admin, `/analytics?${period}`);
    expect(ar.status, JSON.stringify(ar.body).slice(0, 400)).toBe(200);
    const a = ar.body;
    close(a.totals.revenue, pnl.totals.revenue);
    close(a.totals.profit, pnl.totals.profit);
    const steps = a.waterfall as { amount: string; kind: string }[];
    const fromSteps = Number(steps[0]!.amount) - steps.filter((s) => s.kind === "expense").reduce((s, x) => s + Number(x.amount), 0);
    close(fromSteps, steps.at(-1)!.amount);
    close(a.trend.reduce((s: number, m: { revenue: string }) => s + Number(m.revenue), 0), pnl.totals.revenue);
    expect(a.utilization).toHaveLength(31);
  });

  it("keeps vendor users to their vendor", async () => {
    const fleet = (await get(mrfAdmin, `/reports/fleet_summary?${period}`)).body;
    expect(fleet.rows.map((r: { vendor: string }) => r.vendor)).toEqual(["MRF"]);
    const trips = (await get(mrfAdmin, `/reports/trip_history?${period}`)).body;
    const all = (await get(admin, `/reports/trip_history?${period}`)).body;
    expect(trips.rows.length).toBeLessThan(all.rows.length);
  });

  it("exports CSV for Excel, with permission, and records it", async () => {
    const res = await get(admin, `/reports/fuel_cost/export?${period}`).buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="fuel_cost-/);
    const text = res.text ?? res.body.toString();
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text.split("\r\n")[0]).toContain("Filled,Vehicle,Driver");
    expect((await get(viewer, `/reports/fleet_summary/export?${period}`)).status).toBe(403);
    expect((await get(ops, `/reports/fleet_summary/export?${period}`)).status).toBe(200);
    const audit = await get(admin, "/audit-logs?action=report.exported&limit=5");
    expect(audit.body.items.length).toBeGreaterThan(0);
  });
});
