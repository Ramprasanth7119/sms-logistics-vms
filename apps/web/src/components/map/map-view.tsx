"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import type { AddLayerObject, GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useTheme } from "next-themes";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Basemap, DEFAULT_VIEW, MAP_STYLES, satelliteStyle } from "@/lib/map";
import { cn } from "@/lib/utils";

interface MapState {
  map: MapLibreMap | null;
  /** Increments each time a style finishes loading (layers must be added again after a theme switch). */
  styleKey: number;
  /** A style is loaded and not being replaced: sources and layers can be added. */
  ready: boolean;
}

const MapContext = createContext<MapState>({ map: null, styleKey: 0, ready: false });

export function useMapState(): MapState {
  return useContext(MapContext);
}

/**
 * Run `fn` once the style is loaded, again whenever `deps` change, and after every style switch.
 * Use ensureSource/ensureLayer inside so repeated runs update instead of duplicating.
 */
export function useMapEffect(fn: (map: MapLibreMap) => void, deps: unknown[]): void {
  const { map, styleKey, ready } = useMapState();
  useEffect(() => {
    if (map && ready) fn(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, styleKey, ready, ...deps]);
}

export function ensureSource(map: MapLibreMap, id: string, data: GeoJSON.FeatureCollection): void {
  const source = map.getSource(id) as GeoJSONSource | undefined;
  if (source) source.setData(data);
  else map.addSource(id, { type: "geojson", data });
}

export function ensureLayer(map: MapLibreMap, layer: AddLayerObject, before?: string): void {
  if (!map.getLayer(layer.id)) map.addLayer(layer, before && map.getLayer(before) ? before : undefined);
}

/** A white chevron, rotated by heading, drawn over moving vehicles. */
function addArrowImage(map: MapLibreMap): void {
  if (map.hasImage("vehicle-arrow")) return;
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  // A canvas paint value (MapLibre icon), not a CSS colour: it cannot read a token.
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(16, 7);
  ctx.lineTo(23, 23);
  ctx.lineTo(16, 19);
  ctx.lineTo(9, 23);
  ctx.closePath();
  ctx.fill();
  map.addImage("vehicle-arrow", ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
}

let workerConfigured = false;

const BASEMAP_KEY = "vms.basemap";

/** Kept in the browser only. If storage is unavailable, the choice still holds for this visit. */
let basemapFallback: Basemap = "map";
const basemapListeners = new Set<() => void>();

function readBasemap(): Basemap {
  try {
    return window.localStorage.getItem(BASEMAP_KEY) === "satellite" ? "satellite" : "map";
  } catch {
    return basemapFallback;
  }
}

function writeBasemap(b: Basemap) {
  basemapFallback = b;
  try {
    window.localStorage.setItem(BASEMAP_KEY, b);
  } catch {
    // Storage unavailable: basemapFallback keeps the choice for this visit.
  }
  basemapListeners.forEach((fn) => fn());
}

function subscribeBasemap(fn: () => void) {
  basemapListeners.add(fn);
  // Another tab changed it: follow along.
  const onStorage = (e: StorageEvent) => {
    if (e.key === BASEMAP_KEY) fn();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    basemapListeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * A MapLibre map following the app's light/dark theme. Children add sources and layers.
 * With `basemapSwitch`, a "Map | Satellite" switch sits in the bottom-right corner; the choice is
 * remembered on this device for every map.
 */
export function MapView({
  className,
  children,
  initial,
  onReady,
  basemapSwitch = false,
}: {
  className?: string;
  children?: React.ReactNode;
  initial?: { center: [number, number]; zoom: number };
  onReady?: (map: MapLibreMap) => void;
  basemapSwitch?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<MapState>({ map: null, styleKey: 0, ready: false });
  const { resolvedTheme } = useTheme();
  // The server always renders the street map; the browser then uses the saved choice (no hydration mismatch).
  const saved = useSyncExternalStore(subscribeBasemap, readBasemap, () => "map" as Basemap);
  const basemap: Basemap = basemapSwitch ? saved : "map";
  const setBasemap = writeBasemap;
  // A string names the style, so a change of theme or basemap can be detected; the style itself follows.
  const styleUrl = basemap === "satellite" ? "satellite" : resolvedTheme === "dark" ? MAP_STYLES.dark : MAP_STYLES.light;
  const appliedStyle = useRef(styleUrl);
  const readyCallback = useRef(onReady);

  useEffect(() => {
    let disposed = false;
    let created: MapLibreMap | null = null;
    void (async () => {
      const maplibre = await import("maplibre-gl");
      if (!workerConfigured) {
        maplibre.setWorkerUrl(new URL("/vendor/maplibre-gl-worker.js", window.location.origin).href);
        workerConfigured = true;
      }
      if (disposed || !container.current) return;
      const map = new maplibre.Map({
        container: container.current,
        style: appliedStyle.current === "satellite" ? satelliteStyle() : appliedStyle.current,
        center: initial?.center ?? DEFAULT_VIEW.center,
        zoom: initial?.zoom ?? DEFAULT_VIEW.zoom,
        attributionControl: { compact: true },
        dragRotate: false,
        pitchWithRotate: false,
      });
      created = map;
      map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
      map.addControl(new maplibre.ScaleControl({ unit: "metric" }), "bottom-left");
      // Tiles that fail (offline, blocked) must not flood the console; the map keeps what it has.
      map.on("error", (e) => console.warn("Map:", e.error?.message ?? e));
      map.on("style.load", () => {
        addArrowImage(map);
        setState((s) => ({ map, styleKey: s.styleKey + 1, ready: true }));
      });
      map.once("load", () => readyCallback.current?.(map));
    })();
    return () => {
      disposed = true;
      created?.remove();
    };
    // The map is created once; view changes go through the map instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!state.map || appliedStyle.current === styleUrl) return;
    appliedStyle.current = styleUrl;
    setState((s) => ({ ...s, ready: false }));
    state.map.setStyle(styleUrl === "satellite" ? satelliteStyle() : styleUrl, { diff: false });
  }, [state.map, styleUrl]);

  return (
    <div className={cn("relative overflow-hidden rounded-xl bg-surface-inset", className)}>
      {/* Full size of the wrapper: MapLibre makes its container position: relative, so it cannot be absolutely positioned. */}
      <div ref={container} className="h-full w-full" data-testid="map" data-ready={state.ready} />
      <MapContext.Provider value={state}>{children}</MapContext.Provider>
      {basemapSwitch && (
        <div role="radiogroup" aria-label="Map type" className="vms-seg absolute right-3 bottom-8 z-10 shadow-[var(--shadow-pop)]">
          {(
            [
              { key: "map", label: "Map" },
              { key: "satellite", label: "Satellite" },
            ] as { key: Basemap; label: string }[]
          ).map((o) => (
            <button key={o.key} type="button" role="radio" aria-checked={basemap === o.key} data-active={basemap === o.key} onClick={() => setBasemap(o.key)}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
