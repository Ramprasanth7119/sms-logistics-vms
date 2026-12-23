/** Suggested places (geo-fences) found from repeated GPS halts. A person approves each one before it is used. */
import type { Geofence, Trip } from "./types";
import { haversineKm } from "./geo";
import { round } from "./random";
import { routeById } from "./routes";

export interface ZoneSuggestion {
  id: string;
  lat: number;
  lng: number;
  radiusM: number;
  halts: number;
  vehicles: number;
  avgMinutes: number;
  routeNames: string[];
  clientId: Geofence["clientId"];
  /** Halts of milk tankers, so the place may be a milk loading point. */
  tanker: boolean;
}

/** Halts this close together count as the same place. */
const JOIN_KM = 4;
const MIN_HALTS = 3;
/** There are only 9 tankers, so 2 halts are enough to ask about a possible milk point. */
const MIN_TANKER_HALTS = 2;

export function suggestZones(trips: Trip[], known: Geofence[], rejected: string[], nowMs: number): ZoneSuggestion[] {
  const halts = trips
    .flatMap((t) => t.stoppages.filter((s) => !s.explained && Date.parse(s.at) <= nowMs).map((s) => ({ ...s, t })))
    .filter((h) => !known.some((g) => haversineKm(g, h) * 1000 <= g.radiusM));
  const left = new Set(halts);
  const out: ZoneSuggestion[] = [];
  for (;;) {
    let best: typeof halts = [];
    for (const h of left) {
      const near = [...left].filter((x) => haversineKm(h, x) <= JOIN_KM);
      if (near.length > best.length) best = near;
    }
    if (best.length < MIN_TANKER_HALTS) break;
    best.forEach((h) => left.delete(h));
    if (best.length < MIN_HALTS && !best.every((h) => h.t.clientId === "shreeja")) continue;
    const lat = best.reduce((s, h) => s + h.lat, 0) / best.length;
    const lng = best.reduce((s, h) => s + h.lng, 0) / best.length;
    const far = Math.max(...best.map((h) => haversineKm({ lat, lng }, h)));
    const id = `Z-${lat.toFixed(2)}-${lng.toFixed(2)}`;
    if (rejected.includes(id)) continue;
    out.push({
      id,
      lat: round(lat, 4),
      lng: round(lng, 4),
      radiusM: Math.max(500, Math.ceil((far * 1000) / 100 + 1) * 100),
      halts: best.length,
      vehicles: new Set(best.map((h) => h.t.vehicleId)).size,
      avgMinutes: Math.round(best.reduce((s, h) => s + h.minutes, 0) / best.length),
      routeNames: [...new Set(best.map((h) => routeById(h.t.routeId).name))],
      clientId: best[0]!.t.clientId,
      tanker: best.some((h) => h.t.clientId === "shreeja"),
    });
  }
  return out.sort((a, b) => Number(b.tanker) - Number(a.tanker) || b.halts - a.halts);
}
