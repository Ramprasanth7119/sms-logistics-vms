import { describe, expect, it } from "vitest";
import { buildJourney, stopPoint } from "./route-estimate";
import { tripProgress } from "./trip-progress";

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
  it("guesses no arrival or speed without GPS, and is late only once the planned arrival has passed", () => {
    const at = (minutes: number) => buildJourney({ tripId: "t1", origin: salem, destination: blr, startedAt: start, expectedArrivalAt: new Date(start.getTime() + 3_600_000), now: new Date(start.getTime() + minutes * 60_000) })!;
    expect(at(30)).toMatchObject({ source: "estimated", etaAt: null, averageKph: null, behindMinutes: 0 });
    expect(at(60).behindMinutes).toBe(0);
    expect(at(90)).toMatchObject({ etaAt: null, behindMinutes: 30 });
  });
  it("shows the arrival measured from the truck's GPS, the same as the trips list", () => {
    const now = new Date("2026-12-16T08:00:00Z");
    const origin = { latitude: salem[0], longitude: salem[1] };
    const destination = { latitude: blr[0], longitude: blr[1] };
    const position = { latitude: (salem[0] + blr[0]) / 2, longitude: (salem[1] + blr[1]) / 2 };
    const p = tripProgress({ status: "running", plannedDepartureAt: start, expectedArrivalAt: null, startedAt: start, arrivedAt: null, origin, destination, position }, now);
    const measured = { etaAt: p.etaAt!, averageKph: p.averageKph!, remainingKm: p.remainingKm! };
    const j = buildJourney({ tripId: "t1", origin: salem, destination: blr, startedAt: start, expectedArrivalAt: null, gps: [position.latitude, position.longitude], measured, now })!;
    expect(j.etaAt).toBe(p.etaAt!.toISOString());
    expect(j.averageKph).toBe(p.averageKph);
    expect(j.remainingKm).toBe(Math.round(p.remainingKm!));
  });
  it("returns null for unknown places", () => {
    expect(stopPoint({ name: "Nowhereville", latitude: null, longitude: null })).toBeNull();
  });
});
