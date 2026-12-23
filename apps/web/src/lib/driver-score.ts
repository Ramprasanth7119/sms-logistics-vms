// The driver score sheet: request shape, response shape and the scoring rule. Pure (no database,
// no browser), shared by the server and the screen. Spec: docs/specs/feat-driver-score.md.
import { z } from "zod";

/**
 * The weights and limits of the 0–100 driver score. They are a business decision: change them
 * here only. A factor with no data is left out and the others are re-weighted, so missing data
 * never costs a driver anything.
 */
export const DRIVER_SCORE = {
  /** Share of each factor in the score (adds up to 100). */
  weights: { onTime: 35, overspeed: 20, harshBraking: 15, idle: 10, mileage: 10, attendance: 10 },
  /** Arriving this late still counts as on time (ordinary traffic). */
  onTimeGraceMinutes: 15,
  /** Events and idling are compared per 100 km, so long-route drivers are not punished. */
  perKm: 100,
  /** A driver with 2 overspeed alerts per 100 km gets 0 for overspeed (1 gets 50). */
  overspeedZeroPer100Km: 2,
  harshZeroPer100Km: 2,
  /** Idling up to this many minutes per 100 km is free (signals, tolls, queues)... */
  idleFreeMinPer100Km: 15,
  /** ...and this much or more scores 0 for idling. */
  idleZeroMinPer100Km: 75,
  /** A gap between two GPS positions counts as idling for at most this long. */
  idleMaxGapMinutes: 10,
  /** Mileage this far below the typical figure for the same vehicle type scores 0 (0.25 = 25 %). */
  mileageZeroBelow: 0.25,
  /** Mileage is scored only from this distance, and against at least this many drivers. */
  mileageMinKm: 300,
  mileageMinPeers: 3,
  /** Full attendance marks for working this share of the days (6 of 7). */
  workDaysPerWeek: 6,
} as const;

export const SCORE_FACTORS = ["onTime", "overspeed", "harshBraking", "idle", "mileage", "attendance"] as const;
export type ScoreFactor = (typeof SCORE_FACTORS)[number];
export const FACTOR_LABELS: Record<ScoreFactor, string> = { onTime: "On-time running", overspeed: "Overspeed", harshBraking: "Harsh braking", idle: "Idling", mileage: "Mileage", attendance: "Attendance" };

export const driverScoreQuery = z.strictObject({
  period: z.enum(["week", "month"]),
  /** Any day inside the wanted week or month. */
  date: z.iso.date(),
});
export type DriverScoreQuery = z.infer<typeof driverScoreQuery>;

/** What was measured for one driver in the period. `null` means "no data", not zero. */
export interface DriverMeasures {
  trips: number;
  km: number;
  /** Completed trips with both a planned and an actual arrival, and how many of them were on time. */
  timedTrips: number;
  onTimeTrips: number;
  /** Trips with GPS (or a recorded alert) and their distance: the base for alerts per 100 km. */
  trackedTrips: number;
  trackedKm: number;
  overspeed: number | null;
  harshBraking: number | null;
  idleMinutes: number | null;
  idleKm: number;
  kmPerLitre: number | null;
  /** Typical km per litre of drivers on the same vehicle type in the period. */
  typicalKmPerLitre: number | null;
  daysWorked: number;
  /** Days of the period that have already happened. */
  elapsedDays: number;
}

export interface ScorePart {
  factor: ScoreFactor;
  /** 0–100 for this factor; null when it is not counted. */
  points: number | null;
  weight: number;
  /** One plain sentence. */
  text: string;
}

export interface DriverScoreRow extends Omit<DriverMeasures, "typicalKmPerLitre" | "elapsedDays" | "idleKm"> {
  id: string;
  name: string;
  code: string;
  vendorName: string | null;
  onTimePct: number | null;
  score: number | null;
  parts: ScorePart[];
}

export interface DriverScoreSheet {
  period: DriverScoreQuery["period"];
  from: string;
  to: string;
  rows: DriverScoreRow[];
}

const DAY_MS = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** First and last day (inclusive) of the Monday-to-Sunday week or calendar month holding `date`. */
export function periodRange(period: DriverScoreQuery["period"], date: string): { from: string; to: string } {
  const d = new Date(`${date}T00:00:00Z`);
  if (period === "month") {
    const [y, m] = [d.getUTCFullYear(), d.getUTCMonth()];
    return { from: iso(Date.UTC(y, m, 1)), to: iso(Date.UTC(y, m + 1, 0)) };
  }
  const monday = d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS;
  return { from: iso(monday), to: iso(monday + 6 * DAY_MS) };
}

/** A day in the week or month before (-1) or after (+1) the one holding `date`. */
export function shiftPeriod(period: DriverScoreQuery["period"], date: string, step: 1 | -1): string {
  const { from, to } = periodRange(period, date);
  return iso(Date.parse(`${step > 0 ? to : from}T00:00:00Z`) + step * DAY_MS);
}

const clamp = (n: number) => Math.round(Math.max(0, Math.min(100, n)));
const round1 = (n: number) => Math.round(n * 10) / 10;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Per 100 km; runs shorter than 100 km count as 100 km so one event on a short hop is not extreme. */
export const per100Km = (value: number, km: number) => (value * DRIVER_SCORE.perKm) / Math.max(km, DRIVER_SCORE.perKm);

/**
 * The score and why. Nothing is scored for a driver with no completed trip, or with nothing but
 * attendance to go on.
 */
export function scoreDriver(m: DriverMeasures): { score: number | null; parts: ScorePart[] } {
  const part = (factor: ScoreFactor, points: number | null, text: string): ScorePart => ({ factor, points: points === null ? null : clamp(points), weight: DRIVER_SCORE.weights[factor], text });
  const gps = m.trackedTrips < m.trips ? `, from GPS on ${m.trackedTrips} of ${plural(m.trips, "trip")}` : "";

  const events = (factor: "overspeed" | "harshBraking", count: number | null, zeroAt: number, word: string) => {
    if (count === null || !m.trackedTrips) return part(factor, null, "No GPS data, not counted");
    const rate = per100Km(count, m.trackedKm);
    return part(factor, 100 * (1 - rate / zeroAt), count ? `${plural(count, word)}, ${round1(rate)} per 100 km${gps}` : `No ${word}s${gps}`);
  };

  let idle = part("idle", null, "No engine data from GPS, not counted");
  if (m.idleMinutes !== null) {
    const rate = per100Km(m.idleMinutes, m.idleKm);
    const { idleFreeMinPer100Km: free, idleZeroMinPer100Km: zero } = DRIVER_SCORE;
    idle = part("idle", 100 * (1 - (rate - free) / (zero - free)), `${Math.round(m.idleMinutes)} min idling, ${Math.round(rate)} min per 100 km (up to ${free} is free)`);
  }

  let mileage = part("mileage", null, "No fuel entries, not counted");
  if (m.kmPerLitre !== null) {
    if (m.km < DRIVER_SCORE.mileageMinKm) mileage = part("mileage", null, `${m.kmPerLitre} km/l, not counted below ${DRIVER_SCORE.mileageMinKm} km`);
    else if (m.typicalKmPerLitre === null) mileage = part("mileage", null, `${m.kmPerLitre} km/l, not counted: too few drivers on this vehicle type to compare`);
    else mileage = part("mileage", 100 * (1 - (1 - m.kmPerLitre / m.typicalKmPerLitre) / DRIVER_SCORE.mileageZeroBelow), `${m.kmPerLitre} km/l against a typical ${m.typicalKmPerLitre} for this vehicle type`);
  }

  const expected = (m.elapsedDays * DRIVER_SCORE.workDaysPerWeek) / 7;
  const parts: ScorePart[] = [
    m.timedTrips
      ? part("onTime", (100 * m.onTimeTrips) / m.timedTrips, `${m.onTimeTrips} of ${plural(m.timedTrips, "trip")} on time (${DRIVER_SCORE.onTimeGraceMinutes} min allowed)`)
      : part("onTime", null, "No planned arrival times, not counted"),
    events("overspeed", m.overspeed, DRIVER_SCORE.overspeedZeroPer100Km, "overspeed alert"),
    events("harshBraking", m.harshBraking, DRIVER_SCORE.harshZeroPer100Km, "harsh braking event"),
    idle,
    mileage,
    expected > 0 ? part("attendance", (100 * m.daysWorked) / expected, `On trips ${m.daysWorked} of ${plural(m.elapsedDays, "day")}`) : part("attendance", null, "The period has not started"),
  ];

  const counted = parts.filter((p) => p.points !== null);
  if (!m.trips || !counted.some((p) => p.factor !== "attendance")) return { score: null, parts };
  const weight = counted.reduce((s, p) => s + p.weight, 0);
  return { score: Math.round(counted.reduce((s, p) => s + p.points! * p.weight, 0) / weight), parts };
}

/** The breakdown as one line, for the Excel file. */
export const explainScore = (parts: ScorePart[]): string =>
  parts.map((p) => `${FACTOR_LABELS[p.factor]}${p.points === null ? "" : ` ${p.points}/100`}: ${p.text}`).join("; ");
