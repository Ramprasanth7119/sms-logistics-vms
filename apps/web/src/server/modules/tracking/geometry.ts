import "server-only";
import { destination, haversineKm, type LatLng, pointInPolygon } from "@vms/domain";

// Replaces the PostGIS functions the tracking module used:
//   ST_Buffer(point::geography, r, 'quad_segs=16')  → circleRing() (stored as GeoJSON in `area`)
//   ST_IsValid / ST_Area(geography)                  → polygonProblem()
//   ST_Covers(area, point)                           → geofenceCovers() (exact circle test, ray casting for polygons)

export type Ring = [number, number][];

const sameCoord = (a: readonly [number, number], b: readonly [number, number]) => a[0] === b[0] && a[1] === b[1];

/** The ring closed (first point repeated at the end), as the old polygonWkt() did. */
export function closeRing(ring: Ring): Ring {
  return sameCoord(ring[0]!, ring[ring.length - 1]!) ? ring : [...ring, ring[0]!];
}

/** A 64-point ring around the centre: the polygon ST_Buffer(…, 'quad_segs=16') produced. */
export function circleRing(center: LatLng, radiusM: number): Ring {
  const ring: Ring = [];
  for (let i = 0; i < 64; i++) {
    const p = destination(center, (i * 360) / 64, radiusM / 1000);
    ring.push([p.lng, p.lat]);
  }
  return closeRing(ring);
}

/** GeoJSON geometry kept in `area` (the old geography column). */
export function areaGeometry(g: { shape: string; center?: LatLng | null; radiusM?: number | null; polygon?: Ring | null }): { type: "Polygon"; coordinates: Ring[] } {
  return { type: "Polygon", coordinates: [g.shape === "circle" ? circleRing(g.center!, g.radiusM!) : closeRing(g.polygon!)] };
}

const R_M = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Area of a ring on the sphere, in m² (ST_Area of a geography, spherical approximation). */
export function ringAreaM2(ring: Ring): number {
  const pts = closeRing(ring);
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [lng1, lat1] = pts[i]!;
    const [lng2, lat2] = pts[i + 1]!;
    total += rad(lng2 - lng1) * (2 + Math.sin(rad(lat1)) + Math.sin(rad(lat2)));
  }
  return Math.abs((total * R_M * R_M) / 2);
}

function orientation(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): number {
  const v = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
  return Math.abs(v) < 1e-15 ? 0 : v > 0 ? 1 : 2;
}

function onSegment(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): boolean {
  return b[0] <= Math.max(a[0], c[0]) && b[0] >= Math.min(a[0], c[0]) && b[1] <= Math.max(a[1], c[1]) && b[1] >= Math.min(a[1], c[1]);
}

function segmentsIntersect(p1: readonly [number, number], q1: readonly [number, number], p2: readonly [number, number], q2: readonly [number, number]): boolean {
  const o1 = orientation(p1, q1, p2);
  const o2 = orientation(p1, q1, q2);
  const o3 = orientation(p2, q2, p1);
  const o4 = orientation(p2, q2, q1);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment(p2, q1, q2)) return true;
  return false;
}

/** ST_IsValid for a simple ring: at least 3 distinct points, non-zero area, no crossing or touching edges. */
export function isValidRing(ring: Ring): boolean {
  const pts = closeRing(ring).filter((p, i, all) => i === 0 || !sameCoord(p, all[i - 1]!));
  if (pts.length < 4) return false;
  const n = pts.length - 1; // edges
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) {
        // adjacent edges share one vertex; they are invalid only when they fold back onto each other
        const shared = j === i + 1 ? pts[j]! : pts[0]!;
        const a = j === i + 1 ? pts[i]! : pts[1]!;
        const b = j === i + 1 ? pts[j + 1]! : pts[n - 1]!;
        if (orientation(a, shared, b) === 0 && ((b[0] - shared[0]) * (a[0] - shared[0]) + (b[1] - shared[1]) * (a[1] - shared[1]) > 0)) return false;
        continue;
      }
      if (segmentsIntersect(pts[i]!, pts[i + 1]!, pts[j]!, pts[j + 1]!)) return false;
    }
  }
  return ringAreaM2(pts) > 0;
}

/** True when the point lies in the geofence (boundary included, like ST_Covers). */
export function geofenceCovers(g: { shape: string; centerLat: number; centerLng: number; radiusM?: number | null; polygon?: unknown }, p: LatLng): boolean {
  if (g.shape === "circle") return g.radiusM != null && haversineKm({ lat: g.centerLat, lng: g.centerLng }, p) * 1000 <= g.radiusM;
  const ring = g.polygon as Ring | null | undefined;
  if (!ring || ring.length < 3) return false;
  const closed = closeRing(ring);
  if (closed.some(([lng, lat]) => lng === p.lng && lat === p.lat)) return true;
  return pointInPolygon(p, closed);
}
