import { describe, expect, it } from "vitest";
import { DEMO_PAYMENTS, demoOverview } from "./demo-data";

describe("demoOverview", () => {
  const d = demoOverview("2026-12-22", new Date("2026-12-22T08:00:00Z"));

  it("ends on the current month and covers seven months", () => {
    expect(d.months.map((m) => m.month)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(d.thisMonth).toMatchObject({ month: "2026-12", elapsedDays: 22, daysInMonth: 31, trips: d.months.at(-1)!.trips });
  });

  it("adds up: board counts make the fleet, lanes stay within the month", () => {
    expect(Object.values(d.board.counts).reduce((s, n) => s + n, 0)).toBe(d.board.total);
    expect(d.board.rows.length).toBeLessThanOrEqual(5);
    expect(d.lanes.reduce((s, l) => s + l.trips, 0)).toBeLessThanOrEqual(d.thisMonth.trips);
  });

  it("has one running income total per day and keeps what was not spent", () => {
    const f = d.finance!;
    expect(f.pace.current).toHaveLength(22);
    expect(f.pace.previous).toHaveLength(30);
    expect(f.monthToDate).toBe(f.pace.current.at(-1));
    const spent = f.spent.categories.reduce((s, c) => s + Number(c.amount), 0);
    expect(Number(f.spent.total)).toBeCloseTo(spent, 1);
    expect(Number(f.spent.kept)).toBeCloseTo(Number(f.monthToDate) - spent, 1);
  });

  it("puts every live truck in Tamil Nadu with a route", () => {
    for (const t of d.live) {
      expect(t.route).not.toBeNull();
      expect(t.position!.lat).toBeGreaterThan(8);
      expect(t.position!.lat).toBeLessThan(13.6);
    }
  });

  it("keeps overdue inside billed in the payment totals", () => {
    expect(Number(DEMO_PAYMENTS.overdue.amount)).toBeLessThan(Number(DEMO_PAYMENTS.billed.amount));
    expect(DEMO_PAYMENTS.overdue.trips).toBeLessThan(DEMO_PAYMENTS.billed.trips);
  });
});
