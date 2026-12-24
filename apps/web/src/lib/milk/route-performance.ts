import { routeById } from "./routes";
import type { Route, Trip } from "./types";

export interface RoutePerf {
  routeId: string;
  name: string;
  corridor: string;
  trips: number;
  avgHours: number;
  standardHours: number;
  latePct: number;
}

/** Average actual journey against the standard time for every route with arrived trips, latest first. */
export function routePerformance(trips: Trip[], delayThresholdMin: number, routes: Route[] = []): RoutePerf[] {
  const byRoute = new Map<string, Trip[]>();
  for (const t of trips) {
    if (!t.actualArrival || !t.actualDeparture) continue;
    byRoute.set(t.routeId, [...(byRoute.get(t.routeId) ?? []), t]);
  }
  return [...byRoute.entries()]
    .map(([routeId, list]) => {
      const r = routes.find((x) => x.id === routeId) ?? routeById(routeId);
      const hours = list.reduce((s, t) => s + (Date.parse(t.actualArrival!) - Date.parse(t.actualDeparture!)) / 3_600_000, 0) / list.length;
      return {
        routeId,
        name: r.name,
        corridor: r.corridor,
        trips: list.length,
        avgHours: Math.round(hours * 10) / 10,
        standardHours: r.standardHours,
        latePct: Math.round((list.filter((t) => t.delayMinutes >= delayThresholdMin).length / list.length) * 100),
      };
    })
    .sort((a, b) => b.latePct - a.latePct || b.trips - a.trips);
}
