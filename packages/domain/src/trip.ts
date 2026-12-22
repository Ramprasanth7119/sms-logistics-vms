import { fixed, multiply } from "./decimal";
// ── Trip lifecycle (specification 07) ───────────────────────────────────────
//
//   draft → scheduled → assigned → dispatched → running → arrived → completed
//
// Side states: cancelled (before the trip starts), aborted (after it started), on_hold (pause,
// resumes to the state it came from). "Delayed" is not a state: it is derived from the planned
// times. A vehicle swap is an event on a dispatched or running trip, not a state.

export const TRIP_STATUSES = ["draft", "scheduled", "assigned", "dispatched", "running", "arrived", "completed", "cancelled", "aborted", "on_hold"] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

export const TRIP_ACTIONS = ["schedule", "assign", "unassign", "dispatch", "start", "arrive", "complete", "cancel", "abort", "hold", "resume"] as const;
export type TripAction = (typeof TRIP_ACTIONS)[number];

/** Final states: nothing changes afterwards. */
export const CLOSED_TRIP_STATUSES: readonly TripStatus[] = ["completed", "cancelled", "aborted"];
/** The vehicle and driver are committed to the trip (one such trip per vehicle / driver). */
export const UNDERWAY_TRIP_STATUSES: readonly TripStatus[] = ["dispatched", "running", "arrived"];

const FROM: Record<TripAction, readonly TripStatus[]> = {
  schedule: ["draft"],
  assign: ["draft", "scheduled", "assigned"],
  unassign: ["assigned"],
  dispatch: ["assigned"],
  start: ["assigned", "dispatched"],
  arrive: ["running"],
  complete: ["arrived"],
  cancel: ["draft", "scheduled", "assigned", "dispatched"],
  abort: ["running", "arrived"],
  hold: ["scheduled", "assigned", "dispatched", "running"],
  resume: ["on_hold"],
};

const TO: Record<Exclude<TripAction, "resume">, TripStatus> = {
  schedule: "scheduled",
  assign: "assigned",
  unassign: "scheduled",
  dispatch: "dispatched",
  start: "running",
  arrive: "arrived",
  complete: "completed",
  cancel: "cancelled",
  abort: "aborted",
  hold: "on_hold",
};

export class TripTransitionError extends Error {
  constructor(
    readonly from: TripStatus,
    readonly action: TripAction,
  ) {
    super(`A ${statusLabel(from)} trip cannot be ${ACTION_PAST[action]}.`);
  }
}

const ACTION_PAST: Record<TripAction, string> = {
  schedule: "scheduled",
  assign: "assigned",
  unassign: "unassigned",
  dispatch: "dispatched",
  start: "started",
  arrive: "marked as arrived",
  complete: "completed",
  cancel: "cancelled",
  abort: "aborted",
  hold: "put on hold",
  resume: "resumed",
};

const STATUS_LABELS: Record<TripStatus, string> = {
  draft: "draft",
  scheduled: "scheduled",
  assigned: "assigned",
  dispatched: "dispatched",
  running: "running",
  arrived: "arrived",
  completed: "completed",
  cancelled: "cancelled",
  aborted: "aborted",
  on_hold: "held",
};

export function statusLabel(s: TripStatus): string {
  return STATUS_LABELS[s];
}

/** The status after an action, or a TripTransitionError when the action is not allowed. */
export function nextTripStatus(current: TripStatus, action: TripAction, heldFrom: TripStatus | null = null): TripStatus {
  if (!FROM[action].includes(current)) throw new TripTransitionError(current, action);
  if (action === "resume") {
    if (!heldFrom || CLOSED_TRIP_STATUSES.includes(heldFrom) || heldFrom === "on_hold") throw new TripTransitionError(current, action);
    return heldFrom;
  }
  return TO[action];
}

/** Actions allowed in a status (for showing buttons). The server checks again. */
export function allowedTripActions(current: TripStatus): TripAction[] {
  return TRIP_ACTIONS.filter((a) => FROM[a].includes(current));
}

/** The vehicle and driver are taken by this trip (including a trip on hold while under way). */
export function tripOccupiesVehicle(status: TripStatus, heldFrom: TripStatus | null): boolean {
  return UNDERWAY_TRIP_STATUSES.includes(status) || (status === "on_hold" && !!heldFrom && UNDERWAY_TRIP_STATUSES.includes(heldFrom));
}

/** The vehicle can be swapped while the trip is dispatched or under way (also when held in those states). */
export function canSwapVehicle(status: TripStatus, heldFrom: TripStatus | null): boolean {
  const effective = status === "on_hold" ? heldFrom : status;
  return effective === "dispatched" || effective === "running";
}

/** Minutes of grace before a trip that has not left counts as late. */
export const DEPARTURE_GRACE_MINUTES = 30;

export interface TripTiming {
  status: TripStatus;
  plannedDepartureAt: Date | null;
  expectedArrivalAt: Date | null;
  startedAt: Date | null;
  arrivedAt: Date | null;
  /** Current estimate (running trips), if known. */
  etaAt?: Date | null;
}

/**
 * The one meaning of "Delayed" (tile, list, chips, dashboard): the truck is on the road and the
 * planned arrival has passed. No plan, or not on the road, is never delayed. Minutes, or 0.
 */
export function runningLateMinutes(t: Pick<TripTiming, "status" | "expectedArrivalAt">, now: Date = new Date()): number {
  if (t.status !== "running" || !t.expectedArrivalAt) return 0;
  return Math.max(0, Math.ceil((now.getTime() - t.expectedArrivalAt.getTime()) / 60_000));
}

/**
 * Minutes behind plan, or 0. A trip waiting to leave is late after the departure grace; a running
 * trip is late when its estimate (or now) passes the expected arrival.
 */
export function tripDelayMinutes(t: TripTiming, now: Date = new Date()): number {
  const late = (due: Date | null, actual: Date) => (due ? Math.max(0, Math.round((actual.getTime() - due.getTime()) / 60_000)) : 0);
  switch (t.status) {
    case "scheduled":
    case "assigned":
    case "dispatched": {
      const minutes = late(t.plannedDepartureAt, now);
      return minutes > DEPARTURE_GRACE_MINUTES ? minutes : 0;
    }
    case "running": {
      const projected = t.etaAt && t.etaAt > now ? t.etaAt : now;
      return late(t.expectedArrivalAt, projected);
    }
    case "arrived":
    case "completed":
      return late(t.expectedArrivalAt, t.arrivedAt ?? now);
    default:
      return 0;
  }
}

// ── Trip income ─────────────────────────────────────────────────────────────

export type RateType = "fixed" | "per_km" | "per_tonne";

/**
 * Income from the rate: a fixed amount, per kilometre (estimated distance until the actual one is
 * known) or per tonne. Returns null when it cannot be calculated. Amounts are decimal strings.
 */
export function tripIncome(rateType: RateType | null, rateAmount: string | null, distanceKm: string | null, weightTonnes: string | null): string | null {
  if (!rateType || rateAmount === null) return null;
  const times = (n: string | null) => (n === null ? null : multiply(rateAmount, n, 2));
  switch (rateType) {
    case "fixed":
      return fixed(rateAmount, 2);
    case "per_km":
      return times(distanceKm);
    case "per_tonne":
      return times(weightTonnes);
  }
}

/** Words that describe a facility rather than the place (dropped from the end of a stop name). */
const FACILITY_WORDS = new Set(
  "centre center dc depot plant hub warehouse gate yard terminal market factory godown office site store unit distribution chilling dairy pharma apmc spice textile textiles electronics cold storage logistics park facility point".split(" "),
);

/**
 * A short place label for boards and maps: the site's city when known, else the locality of the
 * stop name — "MRF Plant, Sriperumbudur" → "Sriperumbudur", "Chakan Chilling Centre" → "Chakan".
 */
export function shortPlaceName(name: string, city?: string | null): string {
  if (city?.trim()) return city.trim();
  const afterComma = name.split(",").map((p) => p.trim()).filter(Boolean);
  const base = afterComma.length > 1 ? afterComma[afterComma.length - 1]! : (afterComma[0] ?? name.trim());
  const words = base.split(/\s+/);
  while (words.length > 1 && FACILITY_WORDS.has(words[words.length - 1]!.toLowerCase())) words.pop();
  return words.join(" ") || name.trim();
}

/** The words shown when a trip is completed without its LR copy (the server refuses; screens show it first). */
export const LR_COPY_REQUIRED_MESSAGE = "Upload the LR copy before completing this trip.";

/**
 * Why a lifecycle action cannot go ahead because the LR copy is missing, or null when it can.
 * Only completing a trip needs the copy (requirement BR-05, decided 2026-12-22).
 */
export function lrCopyBlockReason(action: TripAction, hasLrCopy: boolean): string | null {
  return action === "complete" && !hasLrCopy ? LR_COPY_REQUIRED_MESSAGE : null;
}
