import { describe, expect, it } from "vitest";
import { answer } from "./ask";
import { milkView } from "./clock";
import { weeklyDriverScores } from "./driver-periods";
import { checkFreightSheet, sampleFreightSheet } from "./freight-import";
import { demoStatement, parseStatement, reconcile, reconSummary, STATEMENT_HEADERS } from "./reconciliation";
import { dailyReport } from "./report";
import { buildReports } from "./reports";
import { DEFAULT_RATES } from "./settings";

const view = milkView(new Date("2026-12-23T06:00:00Z"));

describe("Milk reports", () => {
  const filter = { period: "month", category: "all", clientId: "all" } as const;
  it("has the profit table only when the money rates are given", () => {
    expect(buildReports(view, filter).map((t) => t.id)).not.toContain("profit");
    const profit = buildReports(view, filter, DEFAULT_RATES).find((t) => t.id === "profit")!;
    for (const row of profit.rows) expect(row).toHaveLength(profit.headers.length);
  });
});

describe("Milk billing statement and freight sheet", () => {
  const tankers = view.vehicles.filter((v) => v.clientId === "shreeja");
  const trips = view.trips.filter((t) => t.clientId === "shreeja" && t.actualReturn);
  it("reads the demo statement back and finds the planted differences", () => {
    const rows = demoStatement(trips, tankers);
    const parsed = parseStatement([STATEMENT_HEADERS, ...rows.map((r) => [r.rowNo, r.vehicleRegistration, r.tripDate, r.route, r.statementKm, r.reference])]);
    expect(parsed.fatal).toBeUndefined();
    expect(parsed.rows).toEqual(rows);
    const sum = reconSummary(reconcile(parsed.rows, trips, tankers, { tolerancePct: 3, toleranceKm: 5, dateWindowDays: 1 }));
    expect(sum.matched).toBeGreaterThan(0);
    expect(sum.over).toBeGreaterThan(0);
    expect(sum.duplicate).toBeGreaterThan(0);
  });
  it("says what is wrong with a sheet without the columns", () => {
    expect(parseStatement([["a", "b"]]).fatal).toContain("header row");
  });
  it("matches the sample freight sheet to trips", () => {
    const sheet = sampleFreightSheet(view.vehicles, view.trips, DEFAULT_RATES, { count: 3, problems: false });
    const result = checkFreightSheet(sheet, { vehicles: view.vehicles, trips: view.trips, existing: {} });
    expect(result.rows.filter((r) => r.value)).toHaveLength(3);
  });
});

describe("Milk drivers and questions", () => {
  it("scores every driver for the week", () => {
    expect(weeklyDriverScores(view)).toHaveLength(view.driverScores.length);
  });
  it("answers only from the report", () => {
    const { findings } = dailyReport(view);
    expect(answer("what is the price tomorrow", findings, view.vehicles).refs).toEqual([]);
    const reg = view.vehicles[0]!.registration;
    expect(answer(`What about ${reg}?`, findings, view.vehicles).refs.every((f) => f.vehicleId === view.vehicles[0]!.id)).toBe(true);
  });
});

describe("Milk demo scenarios", () => {
  const day = new Date("2026-12-23T06:00:00Z");
  it("builds one view per day and scenario, and the same object when asked again", () => {
    expect(milkView(day)).toBe(view);
    expect(milkView(day, "typical")).toBe(view);
    expect(milkView(day, "monsoon")).toBe(milkView(day, "monsoon"));
    expect(milkView(day, "monsoon")).not.toBe(view);
  });
  it("shows more live temperature breaches on the cold-chain incident day", () => {
    const live = (s: "typical" | "cold_chain") => milkView(day, s).tempIncidents.filter((i) => i.ongoing).length;
    expect(milkView(day, "cold_chain").settings.scenario).toBe("cold_chain");
    expect(live("cold_chain")).toBeGreaterThan(live("typical"));
  });
});
