import type { ClientId, Route } from "./types";
import { geofence, pathLengthKm, WAYPOINTS } from "./geo";
import { round } from "./random";
import roadPaths from "./road-paths.json";

/**
 * One-off build-time snapshot of real road geometry (OSRM demo server, via tools/fetch-roads.mjs).
 * The app never calls OSRM at runtime; with no entry for a route it falls back to the coarse path.
 */
const ROAD_PATHS = roadPaths as unknown as Record<string, [number, number][]>;

interface RouteSpec {
  id: string;
  clientId: ClientId;
  originId: string;
  stopIds?: string[];
  via?: string[];
  destinationId: string;
  avgKmh: number;
  targetKmpl: number;
  corridor: string;
}

const SPECS: RouteSpec[] = [
  { id: "R-UTH-CHN", clientId: "hatsun", originId: "GF-UTH", via: ["Karur", "Namakkal"], stopIds: [], destinationId: "GF-CHN", avgKmh: 46, targetKmpl: 4.2, corridor: "Salem–Chennai" },
  { id: "R-UTH-CBE", clientId: "hatsun", originId: "GF-UTH", via: ["Palladam"], destinationId: "GF-CBE", avgKmh: 40, targetKmpl: 4.4, corridor: "Western TN" },
  { id: "R-UTH-MDU", clientId: "hatsun", originId: "GF-UTH", via: ["Dharapuram", "Dindigul"], destinationId: "GF-MDU", avgKmh: 44, targetKmpl: 4.4, corridor: "Southern TN" },
  { id: "R-VEL-CHN", clientId: "hatsun", originId: "GF-VEL", via: ["Villupuram", "Tindivanam"], destinationId: "GF-CHN", avgKmh: 45, targetKmpl: 4.3, corridor: "Salem–Chennai" },
  { id: "R-VEL-TRY", clientId: "hatsun", originId: "GF-VEL", via: ["Perambalur"], destinationId: "GF-TRY", avgKmh: 40, targetKmpl: 4.5, corridor: "Central TN" },
  { id: "R-SLM-BLR", clientId: "hatsun", originId: "GF-SLM", via: ["Krishnagiri", "Hosur"], destinationId: "GF-BLR", avgKmh: 45, targetKmpl: 4.2, corridor: "Salem–Bengaluru" },
  { id: "R-SLM-CBE", clientId: "hatsun", originId: "GF-SLM", via: ["Sankari"], destinationId: "GF-CBE", avgKmh: 44, targetKmpl: 4.3, corridor: "Western TN" },
  { id: "R-ELN-CBE", clientId: "elanadu", originId: "GF-ELN", via: ["Palakkad"], destinationId: "GF-CBE", avgKmh: 38, targetKmpl: 4.4, corridor: "Kerala–Coimbatore" },
  { id: "R-ELN-KCH", clientId: "elanadu", originId: "GF-ELN", via: ["Thrissur"], destinationId: "GF-KCH", avgKmh: 36, targetKmpl: 4.5, corridor: "Kerala" },
  { id: "R-SHR-TPT-BTP", clientId: "shreeja", originId: "GF-TPT", stopIds: ["GF-MDP"], via: ["Kadiri"], destinationId: "GF-BTP", avgKmh: 40, targetKmpl: 3.6, corridor: "Tirupati" },
  { id: "R-SHR-TPT-SKA", clientId: "shreeja", originId: "GF-TPT", via: ["Chittoor"], stopIds: ["GF-PLM"], destinationId: "GF-SKA", avgKmh: 40, targetKmpl: 3.7, corridor: "Tirupati" },
  { id: "R-SHR-PUN-KMF", clientId: "shreeja", originId: "GF-PUN", stopIds: ["GF-PLM"], via: ["Mulbagal", "Kolar"], destinationId: "GF-KMF", avgKmh: 38, targetKmpl: 3.8, corridor: "Bangalore–Krishnagiri" },
  { id: "R-SHR-KUP-SKA", clientId: "shreeja", originId: "GF-KUP", via: [], destinationId: "GF-SKA", avgKmh: 40, targetKmpl: 3.9, corridor: "Bangalore–Krishnagiri" },
];

/** Roads are longer than straight lines. */
const ROAD_FACTOR = 1.2;

function lngLat(id: string): [number, number] {
  const g = geofence(id);
  return [g.lng, g.lat];
}

/** Coarse origin → stops → via → destination points, used as OSRM input and as fallback path. */
export function coarsePath(spec: RouteSpec): [number, number][] {
  const stops = spec.stopIds ?? [];
  return [
    lngLat(spec.originId),
    ...stops.map(lngLat),
    ...(spec.via ?? []).map((w) => {
      const p = WAYPOINTS[w];
      if (!p) throw new Error(`Unknown waypoint ${w}`);
      return p;
    }),
    lngLat(spec.destinationId),
  ];
}

export const ROUTE_SPECS = SPECS;

function build(spec: RouteSpec): Route {
  const origin = geofence(spec.originId);
  const dest = geofence(spec.destinationId);
  const stops = spec.stopIds ?? [];
  const coarse = coarsePath(spec);
  const distanceKm = round(pathLengthKm(coarse) * ROAD_FACTOR, 0);
  const stopHours = stops.length * 0.75;
  return {
    id: spec.id,
    name: `${origin.town} → ${dest.town}`,
    clientId: spec.clientId,
    originId: spec.originId,
    stopIds: stops,
    destinationId: spec.destinationId,
    path: ROAD_PATHS[spec.id] ?? coarse,
    distanceKm,
    standardHours: round(distanceKm / spec.avgKmh + stopHours + 0.5, 1),
    targetKmpl: spec.targetKmpl,
    corridor: spec.corridor,
  };
}

export const ROUTES: Route[] = SPECS.map(build);

export function routeById(id: string): Route {
  const r = ROUTES.find((x) => x.id === id);
  if (!r) throw new Error(`Unknown route ${id}`);
  return r;
}
