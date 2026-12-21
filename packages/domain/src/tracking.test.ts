import { describe, expect, it } from "vitest";
import { alongPath, bearingDeg, destination, estimateArrival, haversineKm, isValidCoordinate, pathLengthKm, pointInPolygon } from "./geo";
import { assessPosition, drivenDistanceKm, extendDrivenDistance, motionOf, type NormalizedPosition } from "./telemetry";
import {
  allowedTripActions,
  canSwapVehicle,
  nextTripStatus,
  TRIP_STATUSES,
  runningLateMinutes,
  tripDelayMinutes,
  tripIncome,
  tripOccupiesVehicle,
  TripTransitionError,
} from "./trip";

const MUMBAI = { lat: 19.076, lng: 72.8777 };
const PUNE = { lat: 18.5204, lng: 73.8567 };

describe("trip lifecycle", () => {
  it("follows the specification's main path", () => {
    let s = nextTripStatus("draft", "schedule");
    s = nextTripStatus(s, "assign");
    s = nextTripStatus(s, "dispatch");
    s = nextTripStatus(s, "start");
    s = nextTripStatus(s, "arrive");
    expect(nextTripStatus(s, "complete")).toBe("completed");
  });

  it("refuses skipped or backward steps with a readable message", () => {
    expect(() => nextTripStatus("scheduled", "complete")).toThrow(TripTransitionError);
    expect(() => nextTripStatus("running", "cancel")).toThrow("A running trip cannot be cancelled.");
    expect(() => nextTripStatus("completed", "start")).toThrow();
    for (const closed of ["completed", "cancelled", "aborted"] as const) expect(allowedTripActions(closed)).toEqual([]);
  });

  it("aborts only after the start, cancels only before", () => {
    expect(nextTripStatus("dispatched", "cancel")).toBe("cancelled");
    expect(nextTripStatus("running", "abort")).toBe("aborted");
    expect(() => nextTripStatus("assigned", "abort")).toThrow();
  });

  it("resumes a held trip where it was", () => {
    const held = nextTripStatus("running", "hold");
    expect(held).toBe("on_hold");
    expect(nextTripStatus(held, "resume", "running")).toBe("running");
    expect(() => nextTripStatus(held, "resume", null)).toThrow();
    expect(() => nextTripStatus("on_hold", "hold")).toThrow();
  });

  it("knows when the vehicle is committed and swappable", () => {
    expect(tripOccupiesVehicle("running", null)).toBe(true);
    expect(tripOccupiesVehicle("on_hold", "running")).toBe(true);
    expect(tripOccupiesVehicle("on_hold", "scheduled")).toBe(false);
    expect(tripOccupiesVehicle("assigned", null)).toBe(false);
    expect(canSwapVehicle("running", null)).toBe(true);
    expect(canSwapVehicle("arrived", null)).toBe(false);
    expect(canSwapVehicle("on_hold", "dispatched")).toBe(true);
  });

  it("has actions for every non-final status", () => {
    for (const s of TRIP_STATUSES) if (!["completed", "cancelled", "aborted"].includes(s)) expect(allowedTripActions(s).length).toBeGreaterThan(0);
  });
});

describe("delays", () => {
  const plan = { plannedDepartureAt: new Date("2026-10-08T06:00:00Z"), expectedArrivalAt: new Date("2026-10-08T12:00:00Z"), startedAt: null, arrivedAt: null };

  it("counts a late departure only after the grace period", () => {
    expect(tripDelayMinutes({ ...plan, status: "assigned" }, new Date("2026-10-08T06:20:00Z"))).toBe(0);
    expect(tripDelayMinutes({ ...plan, status: "assigned" }, new Date("2026-10-08T06:45:00Z"))).toBe(45);
  });

  it("is delayed only on the road and past the planned arrival", () => {
    const before = new Date("2026-10-08T11:59:00Z");
    const after = new Date("2026-10-08T12:30:00Z");
    expect(runningLateMinutes({ ...plan, status: "running" }, before)).toBe(0);
    expect(runningLateMinutes({ ...plan, status: "running" }, after)).toBe(30);
    expect(runningLateMinutes({ ...plan, status: "running" }, new Date("2026-10-08T12:00:01Z"))).toBe(1);
    for (const status of ["scheduled", "assigned", "dispatched", "on_hold", "arrived", "completed"] as const) expect(runningLateMinutes({ ...plan, status }, after)).toBe(0);
    expect(runningLateMinutes({ status: "running", expectedArrivalAt: null }, after)).toBe(0);
  });

  it("uses the estimate for a running trip", () => {
    expect(tripDelayMinutes({ ...plan, status: "running", etaAt: new Date("2026-10-08T12:30:00Z") }, new Date("2026-10-08T10:00:00Z"))).toBe(30);
    expect(tripDelayMinutes({ ...plan, status: "running", etaAt: new Date("2026-10-08T11:00:00Z") }, new Date("2026-10-08T10:00:00Z"))).toBe(0);
    expect(tripDelayMinutes({ ...plan, status: "completed", arrivedAt: new Date("2026-10-08T12:10:00Z") })).toBe(10);
  });
});

describe("trip income", () => {
  it("calculates fixed, per-km and per-tonne rates", () => {
    expect(tripIncome("fixed", "18500", null, null)).toBe("18500.00");
    expect(tripIncome("per_km", "42.5", "152.4", null)).toBe("6477.00");
    // Exact half-up rounding: in floating point 1.005 × 1 is 1.00499…, which the old code rounded to 1.00
    expect(tripIncome("per_tonne", "1.005", null, "1")).toBe("1.01");
    expect(tripIncome("per_tonne", "1.005", "1", null)).toBe(null);
    expect(tripIncome("per_km", "38.335", "100", null)).toBe("3833.50");
    expect(tripIncome("per_tonne", "1200", null, "18.25")).toBe("21900.00");
    expect(tripIncome("per_km", "40", null, null)).toBeNull();
    expect(tripIncome(null, null, "10", null)).toBeNull();
  });
});

describe("geo", () => {
  it("measures distance and bearing", () => {
    expect(haversineKm(MUMBAI, PUNE)).toBeCloseTo(119.9, 0);
    expect(bearingDeg(MUMBAI, PUNE)).toBeGreaterThan(100);
    expect(bearingDeg(MUMBAI, PUNE)).toBeLessThan(130);
    const p = destination(MUMBAI, 90, 10);
    expect(haversineKm(MUMBAI, p)).toBeCloseTo(10, 3);
  });

  it("walks along a path", () => {
    const path = [MUMBAI, PUNE];
    const half = alongPath(path, pathLengthKm(path) / 2);
    expect(haversineKm(half.point, MUMBAI)).toBeCloseTo(pathLengthKm(path) / 2, 1);
    expect(alongPath(path, 1000).done).toBe(true);
  });

  it("tests polygons", () => {
    const square: [number, number][] = [
      [72.8, 19.0],
      [72.9, 19.0],
      [72.9, 19.1],
      [72.8, 19.1],
    ];
    expect(pointInPolygon({ lat: 19.05, lng: 72.85 }, square)).toBe(true);
    expect(pointInPolygon(PUNE, square)).toBe(false);
  });

  it("estimates arrival with a road factor and a minimum speed", () => {
    const now = new Date("2026-10-08T10:00:00Z");
    expect(estimateArrival(40, 50, now).toISOString()).toBe("2026-10-08T11:00:00.000Z");
    expect(estimateArrival(12, 0, now).toISOString()).toBe("2026-10-08T11:00:00.000Z");
  });

  it("rejects missing fixes", () => {
    expect(isValidCoordinate(0, 0)).toBe(false);
    expect(isValidCoordinate(91, 10)).toBe(false);
    expect(isValidCoordinate(19.07, 72.87)).toBe(true);
  });
});

describe("telemetry validation", () => {
  const now = new Date("2026-10-08T10:00:00Z");
  const pos = (over: Partial<NormalizedPosition> = {}): NormalizedPosition => ({
    deviceIdentifier: "356938035643809",
    timestamp: new Date("2026-10-08T09:59:00Z"),
    latitude: MUMBAI.lat,
    longitude: MUMBAI.lng,
    speedKph: 40,
    heading: 90,
    ignition: true,
    odometerKm: null,
    fuelLevelPct: null,
    ...over,
  });
  const prev = { timestamp: new Date("2026-10-08T09:58:00Z"), latitude: MUMBAI.lat, longitude: MUMBAI.lng - 0.01 };

  it("drops impossible positions", () => {
    expect(assessPosition(pos({ latitude: 0, longitude: 0 }), null, now)).toEqual({ accept: false, reason: "invalid_coordinates" });
    expect(assessPosition(pos({ speedKph: -3 }), null, now)).toEqual({ accept: false, reason: "invalid_speed" });
    expect(assessPosition(pos({ timestamp: new Date("2026-10-08T10:10:00Z") }), null, now)).toEqual({ accept: false, reason: "future_timestamp" });
    expect(assessPosition(pos({ timestamp: new Date("2026-08-01T00:00:00Z") }), null, now)).toEqual({ accept: false, reason: "too_old" });
  });

  it("flags late positions and jumps", () => {
    expect(assessPosition(pos(), prev, now)).toEqual({ accept: true, quality: "ok" });
    expect(assessPosition(pos({ timestamp: new Date("2026-10-08T09:57:00Z") }), prev, now)).toEqual({ accept: true, quality: "late" });
    expect(assessPosition(pos({ latitude: PUNE.lat, longitude: PUNE.lng }), prev, now)).toEqual({ accept: true, quality: "jump" });
  });

  it("classifies motion", () => {
    expect(motionOf(42, true)).toBe("moving");
    expect(motionOf(2, true)).toBe("idle");
    expect(motionOf(0, false)).toBe("stopped");
    expect(motionOf(null, null)).toBe("stopped");
  });

  it("measures driven distance without drift or jumps", () => {
    const t = (min: number) => new Date(Date.UTC(2026, 9, 8, 9, min));
    const points = [
      { latitude: 19.0, longitude: 72.8, timestamp: t(0), speedKph: 40 },
      { latitude: 19.0, longitude: 72.81, timestamp: t(1), speedKph: 40 }, // ~1.05 km
      { latitude: 19.00005, longitude: 72.81, timestamp: t(2), speedKph: 0 }, // drift
      { latitude: 25.0, longitude: 80.0, timestamp: t(3), speedKph: 40 }, // jump
      { latitude: 19.0, longitude: 72.82, timestamp: t(4), speedKph: 40 }, // ~1.05 km
    ];
    expect(drivenDistanceKm(points)).toBeCloseTo(2.1, 1);
    // Kept in batches (as telemetry arrives), the running total is exactly the one-pass total.
    for (let cut = 0; cut <= points.length; cut++) {
      const first = extendDrivenDistance({ km: 0, last: null }, points.slice(0, cut));
      expect(extendDrivenDistance(first, points.slice(cut)).km).toBe(drivenDistanceKm(points));
    }
  });
});
