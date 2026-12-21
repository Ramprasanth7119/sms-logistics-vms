import { destination } from "@vms/domain";

/** Basemaps: OpenFreeMap (OpenStreetMap data, no key). Override per deployment. */
export const MAP_STYLES = {
  light: process.env.NEXT_PUBLIC_MAP_STYLE_LIGHT ?? "https://tiles.openfreemap.org/styles/positron",
  dark: process.env.NEXT_PUBLIC_MAP_STYLE_DARK ?? "https://tiles.openfreemap.org/styles/dark",
};

/**
 * Satellite photos: Esri World Imagery (no key), with Esri's place-name and road-label overlay on top.
 * Before production use, confirm Esri's terms or set NEXT_PUBLIC_SATELLITE_TILES to a licensed source.
 */
export const SATELLITE_TILES =
  process.env.NEXT_PUBLIC_SATELLITE_TILES ?? "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
/** Place names over the photos. Set NEXT_PUBLIC_SATELLITE_LABELS to "" to show photos only. */
export const SATELLITE_LABELS =
  process.env.NEXT_PUBLIC_SATELLITE_LABELS ?? "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";
/** Fonts for our own map labels (truck numbers, place names): the same source the street map uses. */
const SATELLITE_GLYPHS = process.env.NEXT_PUBLIC_MAP_GLYPHS ?? "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

export type Basemap = "map" | "satellite";

/** The satellite map style: photos plus labels. Our own layers (trucks, routes, fences) go on top. */
export function satelliteStyle(): import("maplibre-gl").StyleSpecification {
  return {
    version: 8,
    glyphs: SATELLITE_GLYPHS,
    sources: {
      photo: { type: "raster", tiles: [SATELLITE_TILES], tileSize: 256, maxzoom: 18, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" },
      ...(SATELLITE_LABELS ? { names: { type: "raster" as const, tiles: [SATELLITE_LABELS], tileSize: 256, maxzoom: 18 } } : {}),
    },
    layers: [
      { id: "photo", type: "raster", source: "photo" },
      ...(SATELLITE_LABELS ? [{ id: "names", type: "raster" as const, source: "names" }] : []),
    ],
  };
}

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
