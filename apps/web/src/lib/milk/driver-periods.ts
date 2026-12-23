import type { Driver } from "./types";
import { DAY_MS } from "./generate";
import { Rng } from "./random";
import { driverScores, type DriverScore } from "./drivers";
import type { FleetView } from "./engine";
import { vehicleFuelStats } from "./fuel";

export type AttMark = "P" | "A" | "L";

/** Attendance of the last 30 days: typed marks win over the demo pattern. Index 29 is today. */
export function attendanceMarks(d: Driver): AttMark[] {
  const rng = new Rng(`att-${d.id}`);
  const absent = new Set<number>(d.absent);
  const need = Math.max(0, 30 - d.attendanceDays);
  while (!d.absent && absent.size < need) absent.add(rng.int(0, 29));
  return Array.from({ length: 30 }, (_, i) => d.marks?.[i] ?? (absent.has(i) ? "A" : "P"));
}

export const attendanceGrid = (d: Driver): boolean[] => attendanceMarks(d).map((m) => m === "P");

export interface WeekScore {
  fromMs: number;
  toMs: number;
  /** Null when the driver had no completed trip in the week. */
  score: number | null;
}

/** The 7 days ending today (weeksAgo 0), the 7 days before that (1), and so on. */
function week(view: FleetView, weeksAgo: number) {
  const end = view.today0 + DAY_MS - weeksAgo * 7 * DAY_MS;
  return { fromMs: end - 7 * DAY_MS, toMs: Math.min(end - 1, view.nowMs) };
}

export function weeklyDriverScores(view: FleetView, weeksAgo = 0): DriverScore[] {
  const w = week(view, weeksAgo);
  const trips = view.trips.filter((t) => t.actualArrival && Date.parse(t.actualArrival) >= w.fromMs && Date.parse(t.actualArrival) <= w.toMs);
  const fuel = new Map(view.vehicles.map((v) => [v.id, vehicleFuelStats(v, view.ds.fuel, view.trips, w)]));
  const drivers = view.ds.drivers.filter((d) => view.vehicles.some((v) => v.driverId === d.id));
  const last = 30 - weeksAgo * 7;
  return driverScores(drivers, trips, fuel, view.settings.delayThresholdMin, {
    days: 7,
    attendance: (d) => attendanceGrid(d).slice(last - 7, last).filter(Boolean).length,
  });
}

/** Scores of the last 4 weeks for every driver, oldest first. */
export function weeklyTrend(view: FleetView): Map<string, WeekScore[]> {
  const out = new Map<string, WeekScore[]>();
  for (let w = 3; w >= 0; w--) {
    const span = week(view, w);
    for (const s of weeklyDriverScores(view, w)) {
      out.set(s.driverId, [...(out.get(s.driverId) ?? []), { ...span, score: s.trips ? s.score : null }]);
    }
  }
  return out;
}
