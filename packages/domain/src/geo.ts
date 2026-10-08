// Geographic helpers (WGS 84). Distances in kilometres unless stated.

export interface LatLng {
  lat: number;
  lng: number;
}

const R_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Great-circle distance. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, 0–360° clockwise from north. */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** The point `km` along the bearing from `from`. */
export function destination(from: LatLng, bearing: number, km: number): LatLng {
  const d = km / R_KM;
  const lat1 = rad(from.lat);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(rad(bearing)));
  const lng2 = rad(from.lng) + Math.atan2(Math.sin(rad(bearing)) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: deg(lat2), lng: ((deg(lng2) + 540) % 360) - 180 };
}

/** Ray casting; ring as [lng, lat] pairs (GeoJSON order). Fine for geofence-sized polygons. */
export function pointInPolygon(p: LatLng, ring: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Total length of a path. */
export function pathLengthKm(points: readonly LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineKm(points[i - 1]!, points[i]!);
  return total;
}

/** The point at `km` along a path (clamped to its ends), with the bearing of that leg. */
export function alongPath(points: readonly LatLng[], km: number): { point: LatLng; bearing: number; done: boolean } {
  let remaining = Math.max(0, km);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const leg = haversineKm(a, b);
    if (remaining <= leg) {
      const bearing = bearingDeg(a, b);
      return { point: leg === 0 ? a : destination(a, bearing, remaining), bearing, done: false };
    }
    remaining -= leg;
  }
  const last = points[points.length - 1]!;
  const prev = points[points.length - 2] ?? last;
  return { point: last, bearing: bearingDeg(prev, last), done: true };
}

/** Roads are longer than straight lines: a typical factor for Indian highways. */
export const ROAD_FACTOR = 1.25;

/** Estimated arrival from the straight-line distance left and an average speed. */
export function estimateArrival(remainingStraightKm: number, averageSpeedKph: number, now: Date = new Date()): Date {
  const speed = Math.max(15, averageSpeedKph);
  return new Date(now.getTime() + ((remainingStraightKm * ROAD_FACTOR) / speed) * 3_600_000);
}

/** Valid WGS 84 coordinates (and not the 0,0 a GPS reports without a fix). */
export function isValidCoordinate(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);
}
