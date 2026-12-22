"use client";

import { Clock, Gauge, Navigation, Route as RouteIcon, Search, Snowflake, User, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { TextInput } from "@/components/common/field";
import { EmptyState } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { MapView } from "@/components/map/map-view";
import { ProgressBar } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { geofence } from "@/lib/milk/geo";
import { type FleetView } from "@/lib/milk/engine";
import { livePosition, temperatureSeries } from "@/lib/milk/telemetry";
import type { LivePosition, LiveState, Vehicle } from "@/lib/milk/types";
import { cn } from "@/lib/utils";
import { clockLabel } from "./milk-page";
import { MilkCamera, MilkRouteLayer, MilkVehiclesLayer } from "./milk-map";
import { CLIENT_NAME, hhmm, Pill } from "./milk-ui";

/** How much faster than real time the sample clock runs, so the trucks visibly move. */
const CLOCK_SPEED = 60;

const STATE_LABEL: Record<LiveState, string> = { moving: "Moving", idle: "Idle", stopped: "Stopped", loading: "Loading", offline: "No signal" };
const STATE_TONE: Record<LiveState, string> = { moving: "tone-moving", idle: "tone-warning", stopped: "tone-good", loading: "tone-info", offline: "tone-neutral" };
type Filter = "all" | LiveState;

/** Sample clock that starts at the view's time and runs CLOCK_SPEED times faster than real time. */
function useSampleClock(startMs: number): number {
  const [ms, setMs] = useState(startMs);
  useEffect(() => {
    const id = window.setInterval(() => setMs((m) => m + 2_000 * CLOCK_SPEED), 2_000);
    return () => window.clearInterval(id);
  }, []);
  return ms;
}

function VehicleRow({ v, p, active, onClick }: { v: Vehicle; p: LivePosition; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn("flex w-full items-start gap-3 rounded-xl px-3.5 py-3 text-left transition-colors duration-[120ms] hover:bg-surface-inset", active && "bg-surface-inset ring-1 ring-foreground/80 hover:bg-surface-inset")}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[0.9375rem] font-semibold">{v.registration}</p>
        <p className="truncate text-[0.8125rem] text-ink-3">
          {CLIENT_NAME[v.clientId]} · {v.category === "tanker" ? "Tanker" : "A/C container"}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <Pill tone={STATE_TONE[p.state]}>{STATE_LABEL[p.state]}</Pill>
        <p className="num mt-1 text-xs text-ink-3">{p.state === "moving" ? `${p.speedKmh} km/h` : hhmm(p.updatedAt)}</p>
      </div>
    </button>
  );
}

function Details({ view, v, p, atMs, onClose }: { view: FleetView; v: Vehicle; p: LivePosition; atMs: number; onClose: () => void }) {
  const driver = view.ds.drivers.find((d) => d.id === v.driverId);
  const trip = p.tripId ? view.ds.trips.find((t) => t.id === p.tripId) : undefined;
  const route = trip ? view.ds.routes.find((r) => r.id === trip.routeId) : undefined;
  const last = v.hasTemperatureSensor ? temperatureSeries(view.ds, v, atMs - 20 * 60_000, atMs).at(-1) : undefined;
  const over = last ? last.celsius > view.settings.tempThresholdC : false;
  const pct = p.progress !== undefined ? Math.round(Math.min(1, p.progress) * 100) : null;
  const rows: { icon: typeof Gauge; label: string; value: React.ReactNode }[] = [
    { icon: Gauge, label: "Speed", value: p.state === "moving" ? `${p.speedKmh} km/h` : "0 km/h" },
    { icon: Navigation, label: "GPS provider", value: v.gpsProvider },
    { icon: Clock, label: "Last position", value: hhmm(p.updatedAt) },
    {
      icon: Snowflake,
      label: "Reefer temperature",
      value: v.hasTemperatureSensor ? (
        last ? (
          <span className={cn(over && "font-semibold text-status-critical")}>
            {last.celsius} °C · {last.loaded ? "loaded" : "empty"}
            {over ? " · above limit" : ""}
          </span>
        ) : (
          "—"
        )
      ) : (
        "No reefer sensor"
      ),
    },
  ];
  return (
    <div>
      <div className="flex items-start justify-between gap-3 p-5 pb-3">
        <div className="min-w-0">
          <p className="truncate text-lg font-semibold">{v.registration}</p>
          <p className="text-[0.8125rem] text-ink-3">
            {CLIENT_NAME[v.clientId]} · {v.bodyLabel}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close details" className="grid size-9 shrink-0 place-items-center rounded-full hover:bg-surface-inset">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="grid gap-4 px-5 pb-5">
        <Pill tone={STATE_TONE[p.state]} className="w-fit">
          {STATE_LABEL[p.state]}
        </Pill>
        {route && (
          <div className="grid gap-2">
            <p className="flex items-center gap-2 text-sm font-medium">
              <RouteIcon className="size-4 text-ink-3" aria-hidden /> {route.name}
            </p>
            <ProgressBar value={pct} />
            <p className="text-[0.8125rem] text-ink-3">
              {pct}% of the round trip{trip && !trip.actualReturn ? ` · reaches the destination about ${hhmm(trip.simulated.arrival)}` : ""}
            </p>
            {trip && trip.delayMinutes >= view.settings.delayThresholdMin && <p className="text-[0.8125rem] font-medium text-status-warning">Running {trip.delayMinutes} min late</p>}
          </div>
        )}
        {driver && (
          <div className="flex items-center gap-3 rounded-xl bg-surface-inset px-3.5 py-3">
            <User className="size-4 text-ink-3" aria-hidden />
            <div className="min-w-0">
              <p className="truncate font-medium">{driver.name}</p>
              <p className="num text-[0.8125rem] text-ink-3">{driver.phoneMasked}</p>
            </div>
          </div>
        )}
        <dl className="grid gap-2">
          {rows.map(({ icon: Icon, label, value }) => (
            <div key={label} className="flex items-center justify-between gap-3">
              <dt className="flex items-center gap-2 text-ink-3">
                <Icon className="size-4" aria-hidden /> {label}
              </dt>
              <dd className="num text-right">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/** Live view of the milk vehicles on the sample clock: positions, route, progress, speed and reefer temperature. */
export function MilkTracking({ view }: { view: FleetView }) {
  const atMs = useSampleClock(view.nowMs);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  // The details panel: focus moves to it when a vehicle is picked, and Escape closes it.
  useEffect(() => {
    if (!selectedId) return;
    panelRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId]);

  const positions = useMemo(() => view.vehicles.map((v) => livePosition(view.ds, v, atMs)), [view, atMs]);
  const byId = useMemo(() => new Map(positions.map((p) => [p.vehicleId, p])), [positions]);
  const regOf = useMemo(() => (id: string) => view.vehicleById.get(id)?.registration ?? id, [view]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: positions.length, moving: 0, idle: 0, stopped: 0, loading: 0, offline: 0 };
    for (const p of positions) c[p.state] += 1;
    return c;
  }, [positions]);

  const term = search.trim().toLowerCase().replace(/[\s-]/g, "");
  const shown = view.vehicles.filter((v) => {
    const p = byId.get(v.id)!;
    return (filter === "all" || p.state === filter) && (!term || v.registration.toLowerCase().replace(/\s/g, "").includes(term) || CLIENT_NAME[v.clientId]!.toLowerCase().includes(term));
  });

  const selected = selectedId ? (view.vehicleById.get(selectedId) ?? null) : null;
  const selectedPos = selected ? (byId.get(selected.id) ?? null) : null;
  const trip = selectedPos?.tripId ? view.ds.trips.find((t) => t.id === selectedPos.tripId) : undefined;
  const route = trip ? (view.ds.routes.find((r) => r.id === trip.routeId) ?? null) : null;
  const stops = useMemo(() => (route ? [route.originId, ...route.stopIds, route.destinationId].map(geofence) : []), [route]);

  return (
    <div className="flex flex-col gap-3 lg:h-[calc(100dvh-18rem)] lg:min-h-[32rem] lg:flex-row">
      <aside className="vms-card order-2 flex max-h-[70dvh] flex-col overflow-hidden lg:order-1 lg:max-h-none lg:w-[21.25rem] lg:shrink-0">
        <div className="space-y-3 p-5 pb-3">
          <p className="text-[0.8125rem] text-ink-3" data-testid="milk-tracking-summary">
            {positions.length} vehicles · {counts.moving} moving · {counts.offline} without signal · sample clock {clockLabel(atMs)} (runs {CLOCK_SPEED} times faster)
          </p>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <TextInput aria-label="Find a milk vehicle" placeholder="Registration or client" className="h-10 rounded-full border-transparent bg-surface-warm pl-10 hover:border-transparent" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="overflow-x-auto">
            <FilterChips
              label="Vehicle state"
              scrollOnPhone
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All", count: counts.all },
                { value: "moving", label: "Moving", count: counts.moving },
                { value: "idle", label: "Idle", count: counts.idle },
                { value: "loading", label: "Loading", count: counts.loading },
                { value: "stopped", label: "Stopped", count: counts.stopped },
                { value: "offline", label: "No signal", count: counts.offline },
              ]}
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          {shown.length === 0 ? (
            <EmptyState icon={Search} title="No vehicles" text="No milk vehicle matches these filters." />
          ) : (
            shown.map((v) => <VehicleRow key={v.id} v={v} p={byId.get(v.id)!} active={v.id === selectedId} onClick={() => setSelectedId(v.id)} />)
          )}
        </div>
      </aside>

      <div className="vms-card relative order-1 h-[52dvh] min-h-[18.75rem] overflow-hidden p-2 lg:order-2 lg:h-auto lg:min-w-0 lg:flex-1">
        <MapView className="absolute inset-2" basemapSwitch initial={{ center: [78.4, 12.2], zoom: 6 }}>
          <MilkRouteLayer route={route} stops={stops} />
          <MilkVehiclesLayer positions={positions} regOf={regOf} selectedId={selectedId} onSelect={setSelectedId} />
          <MilkCamera positions={positions} selected={selectedPos} />
        </MapView>
      </div>

      {selected && selectedPos && (
        <aside ref={panelRef} tabIndex={-1} aria-label="Vehicle details" className="vms-card order-3 overflow-y-auto outline-none max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-40 max-lg:max-h-[70dvh] max-lg:rounded-b-none max-lg:shadow-[var(--shadow-pop)] lg:w-[20rem] lg:shrink-0">
          <Details view={view} v={selected} p={selectedPos} atMs={atMs} onClose={() => setSelectedId(null)} />
          <div className="border-t border-border px-5 py-4">
            <Button size="sm" variant="outline" onClick={() => setSelectedId(null)}>
              Close
            </Button>
          </div>
        </aside>
      )}
    </div>
  );
}
