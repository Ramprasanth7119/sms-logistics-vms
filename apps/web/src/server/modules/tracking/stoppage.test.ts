import { describe, expect, it } from "vitest";
import { analyseMovement, MIN_STOP_MS, type TrackPoint } from "./stoppage";

const T0 = Date.parse("2026-12-20T04:00:00Z");
/** A position `min` minutes in, `north` kilometres up the road. */
const at = (min: number, north: number, speedKph: number | null, ignition: boolean | null = null): TrackPoint => ({
  timestamp: new Date(T0 + min * 60_000),
  latitude: 11 + north / 111.195,
  longitude: 78,
  speedKph,
  ignition,
});
const minutes = (ms: number) => ms / 60_000;
const spans = (points: TrackPoint[]) => analyseMovement(points).stops.map((s) => [minutes(s.from.getTime() - T0), minutes(s.to.getTime() - T0)]);

describe("analyseMovement", () => {
  it("has nothing to report without positions", () => {
    expect(analyseMovement([])).toEqual({ stops: [], stoppedMs: 0, runningMs: 0, idleMs: null, distanceKm: 0 });
  });

  it("finds a stop, ending it at the first position on the move", () => {
    const m = analyseMovement([at(0, 0, 40, true), at(5, 3, 0, true), at(10, 3, 0, false), at(20, 3, 0, false), at(22, 4, 30, true), at(27, 7, 40, true)]);
    expect(m.stops.map((s) => [s.from.getTime(), s.to.getTime()])).toEqual([[T0 + 5 * 60_000, T0 + 22 * 60_000]]);
    expect(minutes(m.stoppedMs)).toBe(17);
    expect(minutes(m.runningMs)).toBe(10);
    expect(minutes(m.idleMs!)).toBe(5);
    expect(m.distanceKm).toBeCloseTo(7, 1);
  });

  it("counts a stop of exactly the minimum, and none shorter", () => {
    const min = MIN_STOP_MS / 60_000;
    expect(spans([at(0, 0, 40), at(1, 1, 0), at(1 + min, 2, 40)])).toEqual([[1, 1 + min]]);
    expect(spans([at(0, 0, 40), at(1, 1, 0), at(min, 2, 40)])).toEqual([]);
  });

  it("keeps a vehicle stopped through a silent night at the same place", () => {
    const m = analyseMovement([at(0, 0, 0, false), at(600, 0.01, 0, false), at(601, 1, 30, true)]);
    expect(m.stops).toHaveLength(1);
    expect(minutes(m.stoppedMs)).toBe(601);
    expect(m.runningMs).toBe(0);
    expect(m.idleMs).toBe(0);
  });

  it("does not stretch a stop over a silence that ends somewhere else", () => {
    expect(spans([at(0, 0, 0), at(10, 0, 0), at(300, 80, 50)])).toEqual([[0, 10]]);
    expect(spans([at(0, 0, 0), at(10, 0, 0), at(300, 80, 0), at(310, 80, 0)])).toEqual([[0, 10], [300, 310]]);
  });

  it("works out movement from the positions when no speed is reported", () => {
    expect(spans([at(0, 0, null), at(5, 5, null), at(10, 5, null), at(20, 5, null), at(25, 9, null)])).toEqual([[10, 25]]);
  });
});
