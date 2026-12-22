import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "./settings";
import { buildView, fleetCounts, positions } from "./engine";
import { snapshotFor } from "./generate";
import { vehicleFuelStats } from "./fuel";
import { dailyReport } from "./report";
import { odometerCheck, roadSections, tankerMileage, tripPoints } from "./tankers";
import { findExcursions } from "./temperature";
import type { TempReading } from "./types";

const SNAP = snapshotFor(new Date("2026-12-18T06:00:00Z"));
const view = buildView(DEFAULT_SETTINGS, SNAP, SNAP);

function readings(values: number[], loaded = true): TempReading[] {
  const t0 = Date.parse("2026-12-18T00:00:00Z");
  return values.map((c, i) => ({ at: new Date(t0 + i * 5 * 60_000).toISOString(), celsius: c, compressorOn: true, loaded }));
}

describe("temperature rule (5 °C for 25 min), AIF-TMP-02 and 04", () => {
  const rule = { thresholdC: 5, sustainMin: 25, monitorEmptyLegs: false };
  it("a 20-minute rise is an excursion, not an incident", () => {
    const ex = findExcursions(readings([3, 6, 6.5, 6.2, 5.8, 4]), rule);
    expect(ex).toHaveLength(1);
    expect(ex[0]!.minutesAbove).toBe(20);
    expect(ex[0]!.isIncident).toBe(false);
  });
  it("a 25-minute rise is an incident, with the highest temperature and the time above the limit", () => {
    const ex = findExcursions(readings([3, 6, 6.5, 6.2, 5.8, 5.4, 4]), rule);
    expect(ex[0]!.isIncident).toBe(true);
    expect(ex[0]!.maxC).toBe(6.5);
    expect(ex[0]!.minutesAbove).toBe(25);
  });
  it("exactly 5.0 °C is not above the limit", () => {
    expect(findExcursions(readings([5, 5, 5, 5, 5, 5, 5]), rule)).toHaveLength(0);
  });
  it("says whether the vehicle was loaded or empty (AIF-TMP-05); empty legs are ignored unless monitoring is on", () => {
    const empty = readings([12, 14, 15, 16, 17, 18], false);
    expect(findExcursions(empty, rule)).toHaveLength(0);
    expect(findExcursions(empty, { ...rule, monitorEmptyLegs: true })[0]!.loaded).toBe(false);
    expect(findExcursions(readings([3, 7, 7, 7]), rule)[0]!.loaded).toBe(true);
  });
  it("marks a run that is still above at the last reading as ongoing", () => {
    expect(findExcursions(readings([3, 7, 7, 7]), rule)[0]!.ongoing).toBe(true);
  });
});

describe("sample fleet", () => {
  it("has the fleet of 47: 34 Hatsun + 4 Elanadu A/C containers and 9 Shreeja tankers", () => {
    expect(view.vehicles).toHaveLength(47);
    expect(view.vehicles.filter((v) => v.clientId === "hatsun")).toHaveLength(34);
    expect(view.vehicles.filter((v) => v.clientId === "elanadu" && v.category === "ac_container")).toHaveLength(4);
    expect(view.vehicles.filter((v) => v.clientId === "shreeja" && v.category === "tanker")).toHaveLength(9);
  });
  it("is deterministic: the same day gives the same trips", () => {
    const again = buildView(DEFAULT_SETTINGS, SNAP, SNAP);
    expect(again.trips.map((t) => t.id)).toEqual(view.trips.map((t) => t.id));
  });
  it("never treats GPS alone as proof of load", () => {
    expect(view.trips.flatMap((t) => t.legs).some((l) => l.evidence === "gps_only")).toBe(true);
  });
  it("has a live cold-chain incident, and only A/C containers have a reefer sensor", () => {
    expect(view.tempIncidents.some((i) => i.ongoing && i.isIncident)).toBe(true);
    expect(view.vehicles.filter((v) => v.category === "tanker").every((v) => view.tempStatus.get(v.id) === "no_sensor")).toBe(true);
  });
  it("counts the command centre from the same records", () => {
    const c = fleetCounts(view, positions(view, SNAP));
    expect(c.registered).toBe(47);
    expect(c.inTransit + c.idle + c.loading + c.offline).toBeLessThanOrEqual(47);
    expect(c.tempAlerts).toBeGreaterThan(0);
  });
});

describe("diesel checks, AIF-FUE-04 and 06", () => {
  const kinds = new Set(view.fuelAnomalies.map((a) => a.kind));
  it("flags a duplicate entry, litres above the tank and an odometer that went backwards", () => {
    expect(kinds.has("duplicate")).toBe(true);
    expect(kinds.has("over_capacity")).toBe(true);
    expect(kinds.has("odometer_backwards")).toBe(true);
  });
  it("gives km per litre against target, cost per km and monthly diesel spend per vehicle", () => {
    const withMileage = [...view.fuelStats30.values()].filter((s) => s.kmpl !== null);
    expect(withMileage.length).toBeGreaterThan(30);
    for (const s of withMileage) {
      expect(s.achievementPct).not.toBeNull();
      expect(s.costPerKm).not.toBeNull();
      expect(s.cost).toBeGreaterThan(0);
    }
  });
  it("counts part refills between full tanks and carries them forward after the last one", () => {
    const v = view.vehicles[0]!;
    const base = view.fuelStats30.get(v.id)!;
    const mine = view.ds.fuel.filter((f) => f.vehicleId === v.id).sort((a, b) => a.at.localeCompare(b.at));
    const last = mine.at(-1)!;
    const part = (at: number) => ({ ...last, id: `P-${at}`, at: new Date(at).toISOString(), litres: 41, amount: 41 * last.rate, fullTank: false });
    const w = view.windows.last30;
    const after = vehicleFuelStats(v, [...view.ds.fuel, part(Date.parse(last.at) + 60_000)], view.trips, w);
    expect(after.litresSinceFull).toBe(41);
    expect(after.kmpl).toBe(base.kmpl);
    const between = vehicleFuelStats(v, [...view.ds.fuel, part(Date.parse(last.at) - 60_000)], view.trips, w);
    expect(between.litresSinceFull).toBe(0);
    expect(between.kmpl!).toBeLessThan(base.kmpl!);
  });
});

describe("daily report, AIF-RPT-02 to 05", () => {
  const report = dailyReport(view);
  it("lists findings, each with the records it rests on and a suggested action", () => {
    expect(report.findings.length).toBeGreaterThan(5);
    for (const f of report.findings) {
      expect(f.facts.length).toBeGreaterThan(0);
      expect(f.recommendation.length).toBeGreaterThan(0);
      expect(f.evidence.length).toBeGreaterThan(0);
    }
  });
  it("keeps suspected causes apart from confirmed facts, and a confirmed cause is never marked suspected", () => {
    expect(report.findings.some((f) => f.suspected)).toBe(true);
    for (const f of report.findings) for (const fact of f.facts) expect(fact).not.toMatch(/suspected|likely/i);
  });
  it("shows the 25-minute rule: yesterday's 18-minute rise stays a short rise, the 46-minute one is an incident", () => {
    expect(report.findings.some((f) => f.id === "temp-short")).toBe(true);
    expect(report.findings.some((f) => f.category === "temperature" && f.severity === "critical")).toBe(true);
  });
  it("does not change any record: building it leaves the view untouched", () => {
    const before = JSON.stringify({ trips: view.trips, fuel: view.ds.fuel, alerts: view.alerts });
    dailyReport(view);
    expect(JSON.stringify({ trips: view.trips, fuel: view.ds.fuel, alerts: view.alerts })).toBe(before);
  });
});

describe("milk tankers, AIF-TNK", () => {
  const trips = view.trips.filter((t) => t.litresLoaded && t.actualReturn);
  it("milk at the loading points adds up to the trip total, in time order", () => {
    for (const t of trips) {
      const pts = tripPoints(t, view.ds.routes.find((r) => r.id === t.routeId)!);
      expect(pts.reduce((a, p) => a + (p.litres ?? 0), 0)).toBe(t.litresLoaded);
      expect(pts.at(-1)!.role).toBe("Unloading");
      expect(pts.every((p) => p.arrivedAt && p.leftAt && p.leftAt > p.arrivedAt)).toBe(true);
      const times = pts.map((p) => p.arrivedAt!);
      expect([...times].sort()).toEqual(times);
    }
  });
  it("checks the odometer against GPS, and a running trip has no closing reading", () => {
    const t = trips[0]!;
    expect(odometerCheck({ ...t, odometerOpen: 1000, odometerClose: 1000 + Math.round(t.gpsKm * 1.3) }, 8).status).toBe("check");
    expect(odometerCheck({ ...t, odometerOpen: 1000, odometerClose: 1000 + Math.round(t.gpsKm) }, 8).status).toBe("ok");
    const running = view.trips.find((x) => x.litresLoaded && x.actualDeparture && !x.actualReturn);
    if (running) expect(running.odometerClose).toBeUndefined();
  });
  it("covers every route with road sections, and every low-mileage tanker has reasons", () => {
    for (const r of view.ds.routes.filter((x) => x.clientId === "shreeja")) {
      const s = roadSections(r);
      expect(s[0]!.fromKm).toBe(0);
      expect(s.at(-1)!.toKm).toBe(r.distanceKm);
      s.slice(1).forEach((x, i) => expect(x.fromKm).toBe(s[i]!.toKm));
    }
    const m = tankerMileage(view);
    expect(m).toHaveLength(9);
    expect(m.filter((x) => x.low).every((x) => x.reasons.length > 0)).toBe(true);
  });
});
