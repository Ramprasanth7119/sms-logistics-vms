import type { Driver, Trip } from "./types";
import { Rng, round } from "./random";
import type { VehicleFuelStats } from "./fuel";

export interface DriverScore {
  driverId: string;
  trips: number;
  onTimePct: number;
  /** Simulated GPS-provider events over the period. */
  overspeed: number;
  harshBraking: number;
  harshAcceleration: number;
  idlingHours: number;
  unexplainedStops: number;
  deviations: number;
  mileagePct: number | null;
  /** Days present in the period. */
  attendanceDays: number;
  score: number;
  band: "good" | "watch" | "attention";
  /** Delays the driver could not control (traffic/rain with no halt) are not counted against them. */
  excusedDelays: number;
}

export const bandOf = (score: number): DriverScore["band"] => (score >= 78 ? "good" : score >= 62 ? "watch" : "attention");

/** Simulated telematics events: deterministic per driver; a few drivers are deliberately rougher. */
function drivingEvents(driverId: string, trips: number) {
  const rng = new Rng(`drive-${driverId}`);
  const rough = ["D-004", "D-019", "D-031", "D-042"].includes(driverId);
  const k = rough ? 3.2 : 1;
  return {
    overspeed: Math.round(trips * rng.range(0.05, 0.35) * k),
    harshBraking: Math.round(trips * rng.range(0.03, 0.2) * k),
    harshAcceleration: Math.round(trips * rng.range(0.02, 0.15) * k),
    idlingHours: round(trips * rng.range(0.1, 0.35) * (rough ? 2 : 1), 1),
  };
}

export function driverScores(
  drivers: Driver[],
  trips: Trip[],
  fuelByVehicle: Map<string, VehicleFuelStats>,
  delayThresholdMin: number,
  /** Defaults to 30 days. Counts are scaled to 30 days so weekly and monthly scores compare fairly. */
  period: { days: number; attendance: (d: Driver) => number } = { days: 30, attendance: (d) => d.attendanceDays },
): DriverScore[] {
  const to30 = 30 / period.days;
  return drivers.map((d) => {
    const mine = trips.filter((t) => t.driverId === d.id && t.actualArrival);
    const late = mine.filter((t) => t.delayMinutes >= delayThresholdMin);
    // A delay is excused when the only explanation is traffic/rain (suspected, no halt or deviation).
    const excused = late.filter((t) => !t.delayReasonConfirmed).length;
    const onTime = mine.length - (late.length - excused);
    const unexplainedStops = mine.reduce((s, t) => s + t.stoppages.filter((x) => !x.explained).length, 0);
    const deviations = mine.filter((t) => t.deviationKm > 0).length;
    const ev = drivingEvents(d.id, mine.length);
    const mileagePct = fuelByVehicle.get(d.vehicleId)?.achievementPct ?? null;
    const onTimePct = mine.length ? round((onTime / mine.length) * 100, 0) : 100;
    const perTrip = (n: number) => (mine.length ? n / mine.length : 0);
    const attendanceDays = period.attendance(d);
    let score = 100;
    score -= (100 - onTimePct) * 0.35;
    score -= perTrip(ev.overspeed) * 16;
    score -= perTrip(ev.harshBraking) * 14;
    score -= perTrip(ev.harshAcceleration) * 8;
    score -= unexplainedStops * to30 * 1.5;
    score -= deviations * to30 * 2;
    if (mileagePct !== null && mileagePct < 95) score -= (95 - mileagePct) * 0.6;
    score -= Math.max(0, 26 - attendanceDays * to30) * 1.5;
    score = Math.max(0, Math.min(100, Math.round(score)));
    return {
      driverId: d.id,
      trips: mine.length,
      onTimePct,
      ...ev,
      unexplainedStops,
      deviations,
      mileagePct,
      attendanceDays,
      score,
      band: bandOf(score),
      excusedDelays: excused,
    };
  });
}
