"use client";

import type { GeofenceItem, TrackPoint, TripStopItem, VehicleLive } from "@vms/contracts";
import type { MapLayerMouseEvent } from "maplibre-gl";
import { useEffect } from "react";
import { circleRing, statusColors, token } from "@/lib/map";
import { ensureLayer, ensureSource, useMapEffect, useMapState } from "./map-view";

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });

/** Click and hover cursor for a layer; returns the clicked feature's `id` property. */
function useLayerClick(layerId: string, onClick?: (id: string) => void) {
  const { map } = useMapState();
  useEffect(() => {
    if (!map || !onClick) return;
    const click = (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id;
      if (typeof id === "string") onClick(id);
    };
    const enter = () => (map.getCanvas().style.cursor = "pointer");
    const leave = () => (map.getCanvas().style.cursor = "");
    map.on("click", layerId, click);
    map.on("mouseenter", layerId, enter);
    map.on("mouseleave", layerId, leave);
    return () => {
      map.off("click", layerId, click);
      map.off("mouseenter", layerId, enter);
      map.off("mouseleave", layerId, leave);
    };
  }, [map, layerId, onClick]);
}

/** Vehicles as status-coloured dots with a heading arrow when moving and the registration when zoomed in. */
export function VehiclesLayer({ vehicles, selectedId, onSelect }: { vehicles: VehicleLive[]; selectedId?: string | null; onSelect?: (id: string) => void }) {
  useMapEffect(
    (map) => {
      const colors = statusColors();
      ensureSource(
        map,
        "vehicles",
        fc(
          vehicles.map((v) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [v.longitude, v.latitude] },
            properties: {
              id: v.vehicleId,
              reg: v.registrationNumber,
              status: v.displayStatus,
              moving: v.motion === "moving" && v.connectivity !== "offline",
              heading: v.heading ?? 0,
              faded: v.connectivity !== "online",
              selected: v.vehicleId === selectedId,
              alert: v.overspeed,
            },
          })),
        ),
      );
      const card = token("--card", "#ffffff");
      ensureLayer(map, {
        id: "vehicles-halo",
        type: "circle",
        source: "vehicles",
        filter: ["any", ["==", ["get", "selected"], true], ["==", ["get", "alert"], true]],
        paint: {
          "circle-radius": 15,
          "circle-color": ["case", ["==", ["get", "alert"], true], token("--status-critical"), token("--series-1")],
          "circle-opacity": 0.22,
        },
      });
      ensureLayer(map, {
        id: "vehicles-dot",
        type: "circle",
        source: "vehicles",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 5, 10, 8, 14, 10],
          "circle-color": ["match", ["get", "status"], ...Object.entries(colors).flat(), colors.offline!] as never,
          "circle-opacity": ["case", ["==", ["get", "faded"], true], 0.55, 1],
          "circle-stroke-width": 2,
          "circle-stroke-color": card,
        },
      });
      ensureLayer(map, {
        id: "vehicles-arrow",
        type: "symbol",
        source: "vehicles",
        filter: ["==", ["get", "moving"], true],
        layout: { "icon-image": "vehicle-arrow", "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-size": 0.9 },
      });
      ensureLayer(map, {
        id: "vehicles-label",
        type: "symbol",
        source: "vehicles",
        minzoom: 9,
        layout: { "text-field": ["get", "reg"], "text-size": 11, "text-offset": [0, 1.4], "text-anchor": "top", "text-optional": true },
        paint: { "text-color": token("--foreground", "#111"), "text-halo-color": card, "text-halo-width": 1.5 },
      });
    },
    [vehicles, selectedId],
  );
  useLayerClick("vehicles-dot", onSelect);
  return null;
}

/** Geofences as translucent areas; restricted zones in the critical colour. */
export function GeofencesLayer({ geofences, onSelect, highlightId }: { geofences: GeofenceItem[]; onSelect?: (id: string) => void; highlightId?: string | null }) {
  useMapEffect(
    (map) => {
      ensureSource(
        map,
        "geofences",
        fc(
          geofences
            .filter((g) => g.status === "active" || g.id === highlightId)
            .map((g) => ({
              type: "Feature",
              geometry: { type: "Polygon", coordinates: [g.shape === "circle" ? circleRing(g.center, g.radiusM ?? 100) : closeRing(g.polygon ?? [])] },
              properties: { id: g.id, name: g.name, restricted: g.restricted, highlight: g.id === highlightId },
            })),
        ),
      );
      const zone = token("--series-7");
      const critical = token("--status-critical");
      ensureLayer(
        map,
        { id: "geofences-fill", type: "fill", source: "geofences", paint: { "fill-color": ["case", ["get", "restricted"], critical, zone], "fill-opacity": ["case", ["get", "highlight"], 0.28, 0.12] } },
        "vehicles-halo",
      );
      ensureLayer(
        map,
        { id: "geofences-line", type: "line", source: "geofences", paint: { "line-color": ["case", ["get", "restricted"], critical, zone], "line-width": ["case", ["get", "highlight"], 2.5, 1.5] } },
        "vehicles-halo",
      );
      ensureLayer(
        map,
        {
          id: "geofences-label",
          type: "symbol",
          source: "geofences",
          minzoom: 11,
          layout: { "text-field": ["get", "name"], "text-size": 11, "text-optional": true },
          paint: { "text-color": token("--muted-foreground"), "text-halo-color": token("--card", "#fff"), "text-halo-width": 1.5 },
        },
        "vehicles-halo",
      );
    },
    [geofences, highlightId],
  );
  useLayerClick("geofences-fill", onSelect);
  return null;
}

function closeRing(ring: [number, number][]): [number, number][] {
  if (!ring.length) return ring;
  const [first, last] = [ring[0]!, ring[ring.length - 1]!];
  return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
}

/** A trip: planned route between stops (dashed), the GPS track driven (solid) and the stops. */
export function TripLayer({ stops, track }: { stops: TripStopItem[]; track: TrackPoint[] }) {
  useMapEffect(
    (map) => {
      const located = stops.filter((s) => s.latitude !== null && s.longitude !== null);
      ensureSource(map, "trip-route", fc(located.length > 1 ? [{ type: "Feature", geometry: { type: "LineString", coordinates: located.map((s) => [s.longitude!, s.latitude!]) }, properties: {} }] : []));
      ensureSource(map, "trip-track", fc(track.length > 1 ? [{ type: "Feature", geometry: { type: "LineString", coordinates: track.map((p) => [p.longitude, p.latitude]) }, properties: {} }] : []));
      ensureSource(
        map,
        "trip-stops",
        fc(
          located.map((s) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [s.longitude!, s.latitude!] },
            properties: { id: s.id, name: s.name, kind: s.kind, done: !!s.arrivedAt },
          })),
        ),
      );
      ensureLayer(map, { id: "trip-route", type: "line", source: "trip-route", paint: { "line-color": token("--muted-foreground"), "line-width": 2, "line-dasharray": [2, 2] } }, "vehicles-halo");
      ensureLayer(map, { id: "trip-track", type: "line", source: "trip-track", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": token("--series-1"), "line-width": 3.5 } }, "vehicles-halo");
      ensureLayer(map, {
        id: "trip-stops",
        type: "circle",
        source: "trip-stops",
        paint: {
          "circle-radius": 7,
          "circle-color": ["match", ["get", "kind"], "pickup", token("--series-3"), "drop", token("--series-2"), token("--series-4")],
          "circle-stroke-width": 2,
          "circle-stroke-color": token("--card", "#fff"),
        },
      });
      ensureLayer(map, {
        id: "trip-stops-label",
        type: "symbol",
        source: "trip-stops",
        layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.3], "text-anchor": "top", "text-optional": true },
        paint: { "text-color": token("--foreground", "#111"), "text-halo-color": token("--card", "#fff"), "text-halo-width": 1.5 },
      });
    },
    [stops, track],
  );
  return null;
}
