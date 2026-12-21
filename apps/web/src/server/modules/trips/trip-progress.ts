// Port of apps/api/src/modules/trips/trip-progress.ts (unchanged: pure computation).
import { estimateArrival, haversineKm, ROAD_FACTOR, runningLateMinutes, type TripStatus, tripDelayMinutes } from "@vms/domain";

export interface ProgressInput {
  status: TripStatus;
  plannedDepartureAt: Date | null;
  expectedArrivalAt: Date | null;
  startedAt: Date | null;
  arrivedAt: Date | null;
  origin: { latitude: number | null; longitude: number | null } | undefined;
  destination: { latitude: number | null; longitude: number | null } | undefined;
  /** The vehicle's last position (running trips). */
  position: { latitude: number; longitude: number } | null;
}

export interface Progress {
  progressPct: number | null;
  etaAt: Date | null;
  remainingKm: number | null;
  /** The speed the estimate uses: the truck's own so far, or 45 until there is enough of the trip to measure. */
  averageKph: number | null;
  delayMinutes: number;
}

/**
 * Progress of a running trip from the vehicle's position: share of the straight-line distance
 * covered, kilometres to go (by road, estimated) and arrival estimate from the average speed so far.
 */
export function tripProgress(t: ProgressInput, now: Date = new Date()): Progress {
  let progressPct: number | null = null;
  let etaAt: Date | null = null;
  let remainingKm: number | null = null;
  let averageKph: number | null = null;
  const dest = t.destination?.latitude != null && t.destination.longitude != null ? { lat: t.destination.latitude, lng: t.destination.longitude } : null;
  const origin = t.origin?.latitude != null && t.origin.longitude != null ? { lat: t.origin.latitude, lng: t.origin.longitude } : null;

  if (t.status === "running" && dest && t.position) {
    const here = { lat: t.position.latitude, lng: t.position.longitude };
    const straightLeft = haversineKm(here, dest);
    remainingKm = Math.round(straightLeft * ROAD_FACTOR * 10) / 10;
    let speed = 45;
    if (origin) {
      const total = haversineKm(origin, dest);
      if (total > 0.5) progressPct = Math.max(0, Math.min(99, Math.round((1 - straightLeft / total) * 100)));
      const hours = t.startedAt ? (now.getTime() - t.startedAt.getTime()) / 3_600_000 : 0;
      const covered = Math.max(0, total - straightLeft) * ROAD_FACTOR;
      if (hours > 0.25 && covered > 2) speed = Math.max(25, Math.min(70, covered / hours));
    }
    etaAt = estimateArrival(straightLeft, speed, now);
    averageKph = Math.round(speed);
  } else if (t.status === "arrived" || t.status === "completed") {
    progressPct = 100;
    remainingKm = 0;
  }
  // On the road: past the planned arrival. Arrived: how late it arrived. Not left yet: not a delay here (the alert covers it).
  const delayMinutes = t.status === "arrived" || t.status === "completed" ? tripDelayMinutes(t, now) : runningLateMinutes(t, now);
  return { progressPct, etaAt, remainingKm, averageKph, delayMinutes };
}
