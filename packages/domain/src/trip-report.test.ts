import { describe, expect, it } from "vitest";
import { buildTripTimeline, destinationSummary, summarizeTripAdvances, tripEventLabel } from "./trip-report";

const ev = (id: string, type: string, at: string, extra: Partial<{ source: "user" | "gps" | "system"; actorName: string | null; payload: Record<string, unknown> }> = {}) => ({
  id,
  type,
  at,
  source: "user" as const,
  actorName: "Asha",
  payload: {},
  ...extra,
});

describe("tripEventLabel", () => {
  it("names the unloading steps with the stop", () => {
    expect(tripEventLabel("unloading_started", { stop: "Pune" })).toBe("Unloading started at Pune");
    expect(tripEventLabel("unloading_finished", {})).toBe("Unloading finished");
  });
  it("falls back to the raw type for an unknown event", () => {
    expect(tripEventLabel("something_new", {})).toBe("something_new");
  });
});

describe("buildTripTimeline", () => {
  it("orders by time, keeps stored order for ties and names who did each step", () => {
    const t = buildTripTimeline([
      ev("3", "complete", "2026-12-10T12:00:00Z"),
      ev("1", "start", "2026-12-10T06:00:00Z"),
      ev("2", "arrive", "2026-12-10T10:00:00Z", { source: "gps", actorName: null, payload: { stop: "Pune" } }),
      ev("4", "stop_departed", "2026-12-10T12:00:00Z", { source: "system", actorName: null }),
    ]);
    expect(t.map((x) => x.id)).toEqual(["1", "2", "3", "4"]);
    expect(t[0]).toMatchObject({ status: "running", by: "Asha", label: "Left the pickup" });
    expect(t[1]).toMatchObject({ status: "arrived", by: "GPS" });
    expect(t[3]).toMatchObject({ status: null, by: "System" });
  });
  it("carries a reason and ignores a blank one", () => {
    const t = buildTripTimeline([ev("1", "hold", "2026-12-10T06:00:00Z", { payload: { reason: " Tyre " } }), ev("2", "resume", "2026-12-10T07:00:00Z", { payload: { reason: " " } })]);
    expect(t[0]).toMatchObject({ status: "on_hold", reason: "Tyre" });
    expect(t[1]).toMatchObject({ status: null, reason: null });
  });
  it("is empty for no events", () => expect(buildTripTimeline([])).toEqual([]));
});

describe("destinationSummary", () => {
  const stop = (kind: string, extra = {}) => ({ kind, name: kind, arrivedAt: null, arrivalSource: null, ...extra });
  it("is null without a drop", () => expect(destinationSummary([stop("pickup")])).toBeNull());
  it("reads the last drop and works out the unloading minutes", () => {
    const d = destinationSummary([stop("pickup"), stop("drop", { arrivedAt: "2026-12-10T10:00:00Z", arrivalSource: "gps", unloadStartedAt: "2026-12-10T10:15:00Z", unloadFinishedAt: "2026-12-10T11:50:30Z" })]);
    expect(d).toMatchObject({ reachedAt: "2026-12-10T10:00:00Z", reachedBy: "gps", unloadingMinutes: 96 });
  });
  it("has no minutes until unloading has finished, and falls back to the trip arrival", () => {
    const d = destinationSummary([stop("drop", { unloadStartedAt: "2026-12-10T10:15:00Z" })], "2026-12-10T09:00:00Z");
    expect(d).toMatchObject({ reachedAt: "2026-12-10T09:00:00Z", unloadingMinutes: null, unloadFinishedAt: null });
  });
});

describe("summarizeTripAdvances", () => {
  const adv = (status: string, amount: string, b: [string, string, string, string] | null) => ({
    status,
    amount,
    balance: b ? { tracked: true, settled: b[0], recovered: b[1], pending: b[2], outstanding: b[3] } : null,
  });
  it("totals with exact decimals", () => {
    const s = summarizeTripAdvances([adv("paid", "0.10", ["0.00", "0.00", "0.00", "0.10"]), adv("paid", "0.20", ["0.05", "0.00", "0.10", "0.15"])]);
    expect(s).toMatchObject({ given: "0.30", settled: "0.05", pending: "0.10", recovered: "0.00", balance: "0.25", openCount: 2, pendingCount: 1 });
  });
  it("splits requested, untracked and rejected advances out of the balance", () => {
    const s = summarizeTripAdvances([
      adv("paid", "500.00", ["200.00", "100.00", "0.00", "200.00"]),
      { status: "paid", amount: "300.00", balance: { tracked: false, settled: "0.00", recovered: "0.00", pending: "0.00", outstanding: "0.00" } },
      adv("requested", "250.00", null),
      adv("rejected", "999.00", null),
      adv("cancelled", "888.00", null),
    ]);
    expect(s).toMatchObject({ given: "800.00", settled: "200.00", recovered: "100.00", balance: "200.00", requested: "250.00", untracked: "300.00", openCount: 1 });
  });
  it("is all zero for no advances", () => {
    expect(summarizeTripAdvances([])).toMatchObject({ given: "0", balance: "0", openCount: 0, pendingCount: 0 });
  });
});
