import { type DrivenDistance, extendDrivenDistance, haversineKm, MOVING_SPEED_KPH } from "@vms/domain";

/** A stop is standing (below MOVING_SPEED_KPH) for at least this long. */
export const MIN_STOP_MS = 5 * 60_000;
/** A longer silence between two positions is not counted as running or idle time (tracker off or out of reach). */
export const MAX_GPS_GAP_MS = 30 * 60_000;
/** A position this close to where a stop began means the vehicle has not left it. */
export const STOP_RADIUS_KM = 0.2;

export interface TrackPoint {
  timestamp: Date;
  latitude: number;
  longitude: number;
  speedKph: number | null;
  ignition: boolean | null;
}

export interface Stop {
  from: Date;
  to: Date;
  latitude: number;
  longitude: number;
}

export interface Movement {
  stops: Stop[];
  stoppedMs: number;
  runningMs: number;
  /** Standing with the engine on; null when the tracker never reports ignition. */
  idleMs: number | null;
  distanceKm: number;
}

const km = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => haversineKm({ lat: a.latitude, lng: a.longitude }, { lat: b.latitude, lng: b.longitude });

const speedBetween = (a: TrackPoint, b: TrackPoint) => {
  const hours = (b.timestamp.getTime() - a.timestamp.getTime()) / 3_600_000;
  return hours > 0 ? km(a, b) / hours : 0;
};

/** Stops, times and distance of one vehicle's positions, which must be in time order. */
export function analyseMovement(points: readonly TrackPoint[]): Movement {
  const stops: Stop[] = [];
  let open: Stop | null = null;
  let runningMs = 0;
  let idleMs = 0;
  let ignitionSeen = false;
  let distance: DrivenDistance = { km: 0, last: null };
  let prev: TrackPoint | null = null;
  let prevMoving = false;

  const close = () => {
    if (open && open.to.getTime() - open.from.getTime() >= MIN_STOP_MS) stops.push(open);
    open = null;
  };

  for (const [i, p] of points.entries()) {
    const dt = prev ? p.timestamp.getTime() - prev.timestamp.getTime() : 0;
    // without a reported speed, the speed needed to cover the ground since the last position (the first one: to the next)
    const speed = p.speedKph ?? speedBetween(prev ?? p, prev ? p : (points[i + 1] ?? p));
    const moving = speed >= MOVING_SPEED_KPH;
    if (p.ignition !== null) ignitionSeen = true;
    if (prev && dt <= MAX_GPS_GAP_MS) {
      if (prevMoving) runningMs += dt;
      else if (prev.ignition) idleMs += dt;
    }
    distance = extendDrivenDistance(distance, [p]);

    if (open) {
      const near = km(open, p) <= STOP_RADIUS_KM;
      if (!moving && near) open.to = p.timestamp;
      else {
        // The first position on the move ends the stop, unless it is far away after a long silence.
        if (near || (moving && dt <= MAX_GPS_GAP_MS)) open.to = p.timestamp;
        close();
      }
    }
    if (!open && !moving) open = { from: p.timestamp, to: p.timestamp, latitude: p.latitude, longitude: p.longitude };
    prev = p;
    prevMoving = moving;
  }
  close();

  return {
    stops,
    stoppedMs: stops.reduce((t, s) => t + (s.to.getTime() - s.from.getTime()), 0),
    runningMs,
    idleMs: ignitionSeen ? idleMs : null,
    distanceKm: Math.round(distance.km * 10) / 10,
  };
}
