"use client";

import type { MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useState } from "react";
import { ensureLayer, ensureSource, useMapEffect, useMapState } from "@/components/map/map-view";
import { token } from "@/lib/map";
import type { Geofence, LivePosition, Route } from "@/lib/milk/types";

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });

/** Dot colour per sample state: the same meaning as the status pills on the page. */
export function stateColors(): Record<string, string> {
  return {
    moving: token("--series-1"),
    idle: token("--status-warning"),
    stopped: token("--status-good"),
    loading: token("--series-3"),
    offline: token("--muted-foreground"),
  };
}

/** The sample vehicles as state-coloured dots, with the registration when zoomed in. */
export function MilkVehiclesLayer({ positions, regOf, selectedId, onSelect }: { positions: LivePosition[]; regOf: (vehicleId: string) => string; selectedId: string | null; onSelect: (id: string) => void }) {
  useMapEffect(
    (map) => {
      const colors = stateColors();
      ensureSource(
        map,
        "milk-vehicles",
        fc(
          positions.map((p) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [p.lng, p.lat] },
            properties: { id: p.vehicleId, reg: regOf(p.vehicleId), state: p.state, selected: p.vehicleId === selectedId },
          })),
        ),
      );
      const card = token("--card", "#ffffff");
      ensureLayer(map, {
        id: "milk-vehicles-halo",
        type: "circle",
        source: "milk-vehicles",
        filter: ["==", ["get", "selected"], true],
        paint: { "circle-radius": 15, "circle-color": token("--series-1"), "circle-opacity": 0.22 },
      });
      ensureLayer(map, {
        id: "milk-vehicles-dot",
        type: "circle",
        source: "milk-vehicles",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 5, 10, 8, 14, 10],
          "circle-color": ["match", ["get", "state"], ...Object.entries(colors).flat(), colors.offline!] as never,
          "circle-stroke-width": 2,
          "circle-stroke-color": card,
        },
      });
      ensureLayer(map, {
        id: "milk-vehicles-label",
        type: "symbol",
        source: "milk-vehicles",
        minzoom: 9,
        layout: { "text-field": ["get", "reg"], "text-size": 11, "text-offset": [0, 1.4], "text-anchor": "top", "text-optional": true },
        paint: { "text-color": token("--foreground", "#111"), "text-halo-color": card, "text-halo-width": 1.5 },
      });
    },
    [positions, selectedId],
  );
  const { map } = useMapState();
  useEffect(() => {
    if (!map) return;
    const click = (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id;
      if (typeof id === "string") onSelect(id);
    };
    const enter = () => (map.getCanvas().style.cursor = "pointer");
    const leave = () => (map.getCanvas().style.cursor = "");
    map.on("click", "milk-vehicles-dot", click);
    map.on("mouseenter", "milk-vehicles-dot", enter);
    map.on("mouseleave", "milk-vehicles-dot", leave);
    return () => {
      map.off("click", "milk-vehicles-dot", click);
      map.off("mouseenter", "milk-vehicles-dot", enter);
      map.off("mouseleave", "milk-vehicles-dot", leave);
    };
  }, [map, onSelect]);
  return null;
}

/** The selected vehicle's route (line) and its loading points and destination. */
export function MilkRouteLayer({ route, stops }: { route: Route | null; stops: Geofence[] }) {
  useMapEffect(
    (map) => {
      ensureSource(map, "milk-route", fc(route ? [{ type: "Feature", geometry: { type: "LineString", coordinates: route.path }, properties: {} }] : []));
      ensureSource(
        map,
        "milk-stops",
        fc(stops.map((g) => ({ type: "Feature", geometry: { type: "Point", coordinates: [g.lng, g.lat] }, properties: { name: g.name } }))),
      );
      ensureLayer(map, { id: "milk-route", type: "line", source: "milk-route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": token("--series-1"), "line-width": 3.5, "line-opacity": 0.75 } }, "milk-vehicles-halo");
      ensureLayer(map, {
        id: "milk-stops",
        type: "circle",
        source: "milk-stops",
        paint: { "circle-radius": 6, "circle-color": token("--series-3"), "circle-stroke-width": 2, "circle-stroke-color": token("--card", "#fff") },
      });
      ensureLayer(map, {
        id: "milk-stops-label",
        type: "symbol",
        source: "milk-stops",
        layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.3], "text-anchor": "top", "text-optional": true },
        paint: { "text-color": token("--foreground", "#111"), "text-halo-color": token("--card", "#fff"), "text-halo-width": 1.5 },
      });
    },
    [route, stops],
  );
  return null;
}

/** Fit the map to the route of the selected vehicle (or to all vehicles at first). */
export function MilkCamera({ positions, selected }: { positions: LivePosition[]; selected: LivePosition | null }) {
  const [fitted, setFitted] = useState(false);
  useMapEffect(
    (map) => {
      if (fitted || !positions.length) return;
      let w = 180;
      let s = 90;
      let e = -180;
      let n = -90;
      for (const p of positions) {
        w = Math.min(w, p.lng);
        e = Math.max(e, p.lng);
        s = Math.min(s, p.lat);
        n = Math.max(n, p.lat);
      }
      map.fitBounds([[w, s], [e, n]], { padding: 60, maxZoom: 9, duration: 0 });
      setFitted(true);
    },
    [positions.length],
  );
  useMapEffect(
    (map) => {
      if (selected) map.easeTo({ center: [selected.lng, selected.lat], zoom: Math.max(map.getZoom(), 8), duration: 800 });
    },
    [selected?.vehicleId],
  );
  return null;
}
