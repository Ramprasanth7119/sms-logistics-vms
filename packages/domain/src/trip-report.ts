import { compareDecimals, sumDecimals } from "./decimal";
import type { TripStatus } from "./trip";

// ── Trip report logic (client meeting 16 Dec 2026, items 1, 2 and 6) ─────────────────────────────
// Pure: the trip page, the PDF and the Excel report all read the same timeline and summary.

/** One row of trips.events as the API returns it. */
export interface TimelineEvent {
  id: string;
  type: string;
  at: string;
  source: "user" | "gps" | "system";
  actorName: string | null;
  payload: Record<string, unknown>;
}

/** The stage a trip reaches by an event, when the event moves the trip to a new status. */
const STATUS_AFTER: Record<string, TripStatus | null> = {
  created: "draft",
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

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Plain-language label of a trip event ("Arrived at Pune", "Unloading started at Pune"). */
export function tripEventLabel(type: string, payload: Record<string, unknown>): string {
  const stop = str(payload.stop);
  switch (type) {
    case "created":
      return "Trip created";
    case "updated":
      return "Details changed";
    case "schedule":
      return "Scheduled";
    case "assign": {
      const reg = str(payload.registrationNumber);
      const driver = str(payload.driverName);
      return `${reg ? `Vehicle ${reg} assigned` : "Vehicle assigned"}${driver ? ` · ${driver}` : ""}`;
    }
    case "unassign":
      return "Vehicle unassigned";
    case "dispatch":
      return "Dispatched";
    case "start":
      return "Left the pickup";
    case "arrive":
      return stop ? `Reached destination at ${stop}` : "Reached destination";
    case "complete":
      return "Completed";
    case "cancel":
      return "Cancelled";
    case "abort":
      return "Aborted";
    case "hold":
      return "Put on hold";
    case "resume":
      return "Resumed";
    case "vehicle_swapped": {
      const reg = str(payload.toRegistrationNumber);
      return `Vehicle swapped to ${reg || "another vehicle"}`;
    }
    case "stop_arrived":
      return `Reached ${stop || "a stop"}`;
    case "stop_departed":
      return `Left ${stop || "a stop"}`;
    case "unloading_started":
      return `Unloading started${stop ? ` at ${stop}` : ""}`;
    case "unloading_finished":
      return `Unloading finished${stop ? ` at ${stop}` : ""}`;
    default:
      return type;
  }
}

export interface TimelineEntry {
  id: string;
  type: string;
  /** The trip status this step moved the trip to; null for steps that do not change the status. */
  status: TripStatus | null;
  label: string;
  at: string;
  /** Who did it: the person, "GPS" for automatic detections, "System" otherwise. */
  by: string;
  reason: string | null;
}

/** The trip's stages oldest first (ties keep the stored order), each with its status, time and who did it. */
export function buildTripTimeline(events: readonly TimelineEvent[]): TimelineEntry[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.at.localeCompare(b.e.at) || a.i - b.i)
    .map(({ e }) => ({
      id: e.id,
      type: e.type,
      status: STATUS_AFTER[e.type] ?? null,
      label: tripEventLabel(e.type, e.payload),
      at: e.at,
      by: e.source === "gps" ? "GPS" : (e.actorName ?? "System"),
      reason: typeof e.payload.reason === "string" && e.payload.reason.trim() ? e.payload.reason.trim() : null,
    }));
}

// ── Destination and unloading ───────────────────────────────────────────────────────────────────

export interface UnloadingStop {
  kind: string;
  name: string;
  arrivedAt: string | null;
  arrivalSource: "manual" | "gps" | null;
  unloadStartedAt?: string | null;
  unloadFinishedAt?: string | null;
}

export interface DestinationSummary {
  name: string;
  reachedAt: string | null;
  reachedBy: "manual" | "gps" | null;
  unloadStartedAt: string | null;
  unloadFinishedAt: string | null;
  /** Whole minutes from "started" to "finished"; null until both exist. */
  unloadingMinutes: number | null;
}

/** The last drop stop of a trip with when it was reached and unloaded; null when the trip has no drop. */
export function destinationSummary(stops: readonly UnloadingStop[], tripArrivedAt: string | null = null): DestinationSummary | null {
  const drop = [...stops].reverse().find((s) => s.kind === "drop");
  if (!drop) return null;
  const started = drop.unloadStartedAt ?? null;
  const finished = drop.unloadFinishedAt ?? null;
  const minutes = started && finished ? Math.max(0, Math.round((Date.parse(finished) - Date.parse(started)) / 60_000)) : null;
  return {
    name: drop.name,
    reachedAt: drop.arrivedAt ?? tripArrivedAt,
    reachedBy: drop.arrivalSource,
    unloadStartedAt: started,
    unloadFinishedAt: finished,
    unloadingMinutes: minutes,
  };
}

// ── Advances against a trip ─────────────────────────────────────────────────────────────────────

export interface TripAdvanceLike {
  status: string;
  amount: string;
  balance: { tracked: boolean; settled: string; recovered: string; pending: string; outstanding: string } | null;
}

export interface TripAdvanceSummary {
  /** Paid out to the driver (paid advances). */
  given: string;
  /** Approved settlements: what the driver showed was spent. */
  settled: string;
  /** Submitted settlements waiting for accounts. */
  pending: string;
  /** Money that came back. */
  recovered: string;
  /** Still with the driver: given − settled − recovered on advances that need settlement. */
  balance: string;
  /** Requested but not paid yet (not in "given"). */
  requested: string;
  /** Paid advances of types that need no settlement (counted in "given", never in "balance"). */
  untracked: string;
  /** Advances with money still to settle, and with settlements waiting for approval. */
  openCount: number;
  pendingCount: number;
}

/** Exact-decimal totals of a trip's advances. Rejected and cancelled advances count for nothing. */
export function summarizeTripAdvances(items: readonly TripAdvanceLike[]): TripAdvanceSummary {
  const paid = items.filter((a) => a.status === "paid");
  const tracked = paid.filter((a) => a.balance?.tracked);
  const untracked = paid.filter((a) => !a.balance?.tracked);
  const sum = (list: readonly TripAdvanceLike[], pick: (a: TripAdvanceLike) => string) => sumDecimals(list.map(pick));
  const pendingRows = tracked.filter((a) => compareDecimals(a.balance!.pending, "0") > 0);
  return {
    given: sum(paid, (a) => a.amount),
    settled: sum(tracked, (a) => a.balance!.settled),
    pending: sum(tracked, (a) => a.balance!.pending),
    recovered: sum(tracked, (a) => a.balance!.recovered),
    balance: sum(tracked, (a) => a.balance!.outstanding),
    requested: sum(
      items.filter((a) => a.status === "requested"),
      (a) => a.amount,
    ),
    untracked: sum(untracked, (a) => a.amount),
    openCount: tracked.filter((a) => compareDecimals(a.balance!.outstanding, "0") > 0).length,
    pendingCount: pendingRows.length,
  };
}
