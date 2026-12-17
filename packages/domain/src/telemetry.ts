import { haversineKm, isValidCoordinate } from "./geo";

/** A position in the provider-independent form every adapter produces (specification 07). */
import type { DriverEvent } from "./alerts";

export interface NormalizedPosition {
  /** The provider's device identifier (IMEI for most trackers). */
  deviceIdentifier: string;
  timestamp: Date;
  latitude: number;
  longitude: number;
  speedKph: number | null;
  heading: number | null;
  ignition: boolean | null;
  odometerKm: number | null;
  fuelLevelPct: number | null;
  /** A telematics event reported with this position (SOS, harsh braking, …), if any. */
  event?: DriverEvent | null;
}

/** Faster than this between two positions is a GPS jump, not driving. */
export const MAX_PLAUSIBLE_SPEED_KPH = 200;
/** Device clocks may run slightly ahead. */
export const MAX_FUTURE_SKEW_MS = 2 * 60_000;
/** Older positions are not accepted (partitions and trip logic assume recent data). */
export const MAX_POSITION_AGE_MS = 30 * 86_400_000;
/** Below this speed a vehicle is not moving (GPS drift). */
export const MOVING_SPEED_KPH = 5;

export type PositionVerdict =
  | { accept: false; reason: "invalid_coordinates" | "invalid_speed" | "future_timestamp" | "too_old" }
  | { accept: true; quality: "ok" | "late" | "jump" };

export interface PreviousPosition {
  timestamp: Date;
  latitude: number;
  longitude: number;
}

/**
 * Decide whether a position can be used. Invalid ones are dropped; a position older than the
 * vehicle's last one is stored as "late" (history only); a jump is stored but not used for the
 * vehicle's state or distance.
 */
export function assessPosition(p: NormalizedPosition, previous: PreviousPosition | null, now: Date = new Date()): PositionVerdict {
  if (!isValidCoordinate(p.latitude, p.longitude)) return { accept: false, reason: "invalid_coordinates" };
  if (p.speedKph !== null && (!Number.isFinite(p.speedKph) || p.speedKph < 0 || p.speedKph > 300)) return { accept: false, reason: "invalid_speed" };
  if (p.timestamp.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) return { accept: false, reason: "future_timestamp" };
  if (p.timestamp.getTime() < now.getTime() - MAX_POSITION_AGE_MS) return { accept: false, reason: "too_old" };
  if (!previous) return { accept: true, quality: "ok" };
  if (p.timestamp.getTime() <= previous.timestamp.getTime()) return { accept: true, quality: "late" };
  const km = haversineKm({ lat: previous.latitude, lng: previous.longitude }, { lat: p.latitude, lng: p.longitude });
  const hours = (p.timestamp.getTime() - previous.timestamp.getTime()) / 3_600_000;
  if (km > 1 && km / hours > MAX_PLAUSIBLE_SPEED_KPH) return { accept: true, quality: "jump" };
  return { accept: true, quality: "ok" };
}

export type Motion = "moving" | "idle" | "stopped";

/** Moving, idling (engine on, standing) or stopped (engine off or unknown while standing). */
export function motionOf(speedKph: number | null, ignition: boolean | null): Motion {
  if ((speedKph ?? 0) >= MOVING_SPEED_KPH) return "moving";
  return ignition ? "idle" : "stopped";
}

type DistancePoint = { latitude: number; longitude: number; timestamp: Date; speedKph?: number | null };

/** Running distance: the total so far and the last point it was measured from. */
export interface DrivenDistance {
  km: number;
  last: { latitude: number; longitude: number; timestamp: Date } | null;
}

/**
 * Extend a running distance with later points (in time order). Feeding points in several batches
 * gives exactly the total of one pass over all of them, so the distance can be kept as points arrive.
 */
export function extendDrivenDistance(state: DrivenDistance, points: readonly DistancePoint[]): DrivenDistance {
  let total = state.km;
  let last = state.last;
  for (const p of points) {
    if (!last) {
      last = p;
      continue;
    }
    const km = haversineKm({ lat: last.latitude, lng: last.longitude }, { lat: p.latitude, lng: p.longitude });
    const hours = Math.max(1 / 3600, (p.timestamp.getTime() - last.timestamp.getTime()) / 3_600_000);
    if (km / hours > MAX_PLAUSIBLE_SPEED_KPH && km > 1) continue; // jump: keep the last good point
    if (km < 0.02 && (p.speedKph ?? 0) < MOVING_SPEED_KPH) continue; // drift while standing
    total += km;
    last = p;
  }
  return { km: total, last: last ? { latitude: last.latitude, longitude: last.longitude, timestamp: last.timestamp } : null };
}

/**
 * Distance driven along validated positions: GPS drift while standing is ignored, and gaps that
 * would need an implausible speed are skipped rather than counted.
 */
export function drivenDistanceKm(points: readonly DistancePoint[]): number {
  return extendDrivenDistance({ km: 0, last: null }, points).km;
}
