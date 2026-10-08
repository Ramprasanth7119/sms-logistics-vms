import { destination } from "@vms/domain";

/** Basemaps: OpenFreeMap (OpenStreetMap data, no key). Override per deployment. */
export const MAP_STYLES = {
  light: process.env.NEXT_PUBLIC_MAP_STYLE_LIGHT ?? "https://tiles.openfreemap.org/styles/positron",
  dark: process.env.NEXT_PUBLIC_MAP_STYLE_DARK ?? "https://tiles.openfreemap.org/styles/dark",
};

/** India, for maps with nothing to show yet. */
export const DEFAULT_VIEW = { center: [78.9, 17.5] as [number, number], zoom: 4.3 };

/** A design token (CSS custom property) as a colour the map can use. */
export function token(name: string, fallback = "#888888"): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/** Map colours for vehicle display statuses: the same meaning as the status pills. */
export function statusColors(): Record<string, string> {
  return {
    available: token("--status-good"),
    assigned: token("--series-1"),
    running: token("--series-1"),
    idle: token("--status-warning"),
    maintenance: token("--status-serious"),
    offline: token("--muted-foreground"),
    inactive: token("--muted-foreground"),
  };
}

/** A circle as a polygon ring (GeoJSON order), for drawing circular geofences. */
export function circleRing(center: { lat: number; lng: number }, radiusM: number, points = 64): [number, number][] {
  const ring: [number, number][] = [];
  for (let i = 0; i <= points; i++) {
    const p = destination(center, (i / points) * 360, radiusM / 1000);
    ring.push([p.lng, p.lat]);
  }
  return ring;
}

/** Bounds [[west, south], [east, north]] around points, or null. */
export function boundsOf(points: { lat: number; lng: number }[]): [[number, number], [number, number]] | null {
  if (!points.length) return null;
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  return [
    [Math.min(...lngs), Math.min(...lats)],
    [Math.max(...lngs), Math.max(...lats)],
  ];
}
