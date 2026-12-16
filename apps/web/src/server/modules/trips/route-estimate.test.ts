import { describe, expect, it } from "vitest";
import { buildJourney, stopPoint } from "./route-estimate";

const salem = stopPoint({ name: "SALEM", latitude: null, longitude: null })!;
const blr = stopPoint({ name: "BANGALORE", latitude: null, longitude: null })!;
const start = new Date("2026-12-16T06:00:00Z");

describe("buildJourney", () => {
  it("names the town a Salem to Bangalore truck is near, and what is next", () => {
    const j = buildJourney({ tripId: "t1", origin: salem, destination: blr, startedAt: start, expectedArrivalAt: null, now: new Date("2026-12-16T08:00:00Z") })!;
    expect(j.source).toBe("estimated");
    expect(j.progressPct).toBeGreaterThan(10);
    expect(j.progressPct).toBeLessThan(80);
    expect(j.headline).toMatch(/Dharmapuri|Krishnagiri|Thoppur|Between|Hosur/);
    expect(j.passed).not.toContain("Salem");
  });
  it("moves forward as time passes and never passes 98%", () => {
    const at = (h: number) => buildJourney({ tripId: "t1", origin: salem, destination: blr, startedAt: start, expectedArrivalAt: null, now: new Date(start.getTime() + h * 3_600_000) })!;
    expect(at(1).progressPct).toBeLessThan(at(3).progressPct);
    expect(at(40).progressPct).toBeLessThanOrEqual(98);
    expect(at(40).headline).toMatch(/^Reaching/);
  });
  it("reports how far the estimate is past the plan, without alarm text", () => {
    const j = buildJourney({ tripId: "t1", origin: salem, destination: blr, startedAt: start, expectedArrivalAt: new Date(start.getTime() + 3_600_000), now: new Date(start.getTime() + 3_600_000) })!;
    expect(j.behindMinutes).toBeGreaterThan(60);
  });
  it("returns null for unknown places", () => {
    expect(stopPoint({ name: "Nowhereville", latitude: null, longitude: null })).toBeNull();
  });
});
