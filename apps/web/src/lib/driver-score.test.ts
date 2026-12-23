import { describe, expect, it } from "vitest";
import { DRIVER_SCORE, type DriverMeasures, driverScoreQuery, periodRange, scoreDriver, shiftPeriod } from "./driver-score";

const clean: DriverMeasures = {
  trips: 4,
  km: 1000,
  timedTrips: 4,
  onTimeTrips: 4,
  trackedTrips: 4,
  trackedKm: 1000,
  overspeed: 0,
  harshBraking: 0,
  idleMinutes: 100,
  idleKm: 1000,
  kmPerLitre: 4,
  typicalKmPerLitre: 4,
  daysWorked: 6,
  elapsedDays: 7,
};
const noData: Partial<DriverMeasures> = { timedTrips: 0, onTimeTrips: 0, trackedTrips: 0, trackedKm: 0, overspeed: null, harshBraking: null, idleMinutes: null, idleKm: 0, kmPerLitre: null, typicalKmPerLitre: null };
const points = (m: Partial<DriverMeasures>, factor: string) => scoreDriver({ ...clean, ...m }).parts.find((p) => p.factor === factor)!.points;

describe("driver score", () => {
  it("has weights that add up to 100", () => {
    expect(Object.values(DRIVER_SCORE.weights).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("gives 100 to a clean period", () => {
    expect(scoreDriver(clean).score).toBe(100);
  });

  it("compares events per 100 km, so a longer run is not punished", () => {
    expect(points({ overspeed: 2, trackedKm: 200 }, "overspeed")).toBe(50);
    expect(points({ overspeed: 2, trackedKm: 2000 }, "overspeed")).toBe(95);
  });

  it("treats a run shorter than 100 km as 100 km", () => {
    expect(points({ harshBraking: 1, trackedKm: 5 }, "harshBraking")).toBe(50);
  });

  it("never goes below zero or above 100", () => {
    expect(points({ overspeed: 90 }, "overspeed")).toBe(0);
    expect(points({ kmPerLitre: 6 }, "mileage")).toBe(100);
    expect(points({ daysWorked: 7 }, "attendance")).toBe(100);
  });

  it("leaves free idling, and scores 0 from the limit", () => {
    expect(points({ idleMinutes: 150 }, "idle")).toBe(100);
    expect(points({ idleMinutes: 450 }, "idle")).toBe(50);
    expect(points({ idleMinutes: 750 }, "idle")).toBe(0);
  });

  it("does not penalise missing data: the other factors are re-weighted", () => {
    const m = { ...clean, ...noData, timedTrips: 4, onTimeTrips: 3 };
    const { score, parts } = scoreDriver(m);
    // on time 75 (weight 35) and attendance 100 (weight 10)
    expect(score).toBe(81);
    expect(parts.find((p) => p.factor === "overspeed")).toMatchObject({ points: null, text: "No GPS data, not counted" });
  });

  it("gives no score without a completed trip, or with attendance alone", () => {
    expect(scoreDriver({ ...clean, trips: 0 }).score).toBeNull();
    expect(scoreDriver({ ...clean, ...noData }).score).toBeNull();
  });

  it("scores mileage only with enough distance and drivers to compare with", () => {
    expect(points({ km: 200 }, "mileage")).toBeNull();
    expect(points({ typicalKmPerLitre: null }, "mileage")).toBeNull();
    expect(points({ kmPerLitre: 3.5 }, "mileage")).toBe(50);
  });

  it("takes weeks from Monday and whole calendar months", () => {
    expect(periodRange("week", "2026-12-20")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(periodRange("week", "2026-12-21")).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(periodRange("month", "2028-02-10")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(shiftPeriod("month", "2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftPeriod("week", "2026-12-16", -1)).toBe("2026-12-13");
  });

  it("refuses a bad date or an unknown filter", () => {
    expect(driverScoreQuery.safeParse({ period: "week", date: "2026-02-30" }).success).toBe(false);
    expect(driverScoreQuery.safeParse({ period: "year", date: "2026-02-01" }).success).toBe(false);
    expect(driverScoreQuery.safeParse({ period: "week", date: "2026-02-01", x: "1" }).success).toBe(false);
  });
});
