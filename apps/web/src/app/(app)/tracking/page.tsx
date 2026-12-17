"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AlertSummary, GeofenceItem, Page, TrackingDemoAction, TrackingDemoStatus, TrackResponse, VehicleLive } from "@vms/contracts";
import { ArrowRight, Crosshair, Fuel, Gauge, History, Loader2, MapPinned, Navigation, Phone, Radio, Search, Truck, X, Zap } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState } from "@/components/common/page";
import { CONNECTIVITY_STATUS, StatusPill, VEHICLE_STATUS } from "@/components/common/status";
import { GeofencesLayer, TripLayer, VehiclesLayer } from "@/components/map/layers";
import { MapView, useMapEffect } from "@/components/map/map-view";
import { formatWhen, ProgressBar, timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatKm, formatPhone, formatRegistration } from "@/lib/format";
import { useLiveFleet } from "@/lib/live";
import { boundsOf } from "@/lib/map";
import { cn } from "@/lib/utils";
import { QueryError } from "@/components/common/query-error";

type Filter = "all" | "moving" | "idle" | "stopped" | "offline" | "overspeed" | "geofence";

/** Status legend = filter. Colours match the map markers (lib/map statusColors, red overspeed halo). */
const FILTERS: { key: Filter; label: string; color?: string; ring?: boolean; test: (v: VehicleLive) => boolean }[] = [
  { key: "all", label: "All", test: () => true },
  { key: "moving", label: "Moving", color: "var(--series-1)", test: (v) => v.motion === "moving" && v.connectivity !== "offline" },
  { key: "idle", label: "Idle", color: "var(--status-warning)", test: (v) => v.motion === "idle" && v.connectivity !== "offline" },
  { key: "stopped", label: "Stopped", color: "var(--status-good)", test: (v) => v.motion === "stopped" && v.connectivity !== "offline" },
  { key: "offline", label: "No signal", color: "var(--muted-foreground)", test: (v) => v.connectivity !== "online" },
  { key: "overspeed", label: "Overspeed", color: "var(--status-critical)", ring: true, test: (v) => v.overspeed },
  { key: "geofence", label: "In geofence", color: "var(--primary)", test: (v) => v.geofences.length > 0 },
];

/** A position from the Demo simulation: never presented as live GPS. */
function SimulatedTag() {
  return <span className="tone-info inline-flex h-[22px] shrink-0 items-center rounded-full px-2.5 text-xs font-semibold">Simulated</span>;
}

/**
 * Demo simulation (server: tracking/demo.ts): seven vehicles with simulated positions through the
 * real GPS pipeline. While it is on, this status is polled every 15 s and each poll advances it.
 */
function DemoBar({ empty }: { empty: boolean }) {
  const tenant = useTenantKey();
  const can = useCan();
  const qc = useQueryClient();
  const canRun = can("device.manage") && can("geofence.manage");
  const [confirming, setConfirming] = useState(false);
  const demo = useQuery({
    queryKey: [tenant, "tracking-demo"],
    queryFn: () => api<TrackingDemoStatus>("/gps/demo"),
    refetchInterval: (q) => (q.state.data?.on ? 15_000 : false),
  });
  const on = !!demo.data?.on;
  // each status poll moves the demo vehicles: refresh the map with it
  useEffect(() => {
    if (on) void qc.invalidateQueries({ queryKey: ["live", tenant] });
  }, [demo.dataUpdatedAt, on, qc, tenant]);
  const post = (action: TrackingDemoAction["action"]) => api<TrackingDemoStatus>("/gps/demo", { method: "POST", body: { action } });
  const act = useMutation({
    // Loading goes in steps (each request is kept short): ask again until it is done.
    // A step cut off by the server's time limit (or the network) is continued, not restarted.
    mutationFn: async (action: TrackingDemoAction["action"]) => {
      if (action !== "seed") return post(action);
      let d: TrackingDemoStatus | null = null;
      for (let i = 0, failures = 0; i < 80 && (!d || d.loading); i++) {
        try {
          d = await post("seed");
          failures = 0;
          qc.setQueryData([tenant, "tracking-demo"], d);
        } catch (e) {
          if (++failures > 4) throw e;
          await new Promise((r) => setTimeout(r, 2000));
          const now = await api<TrackingDemoStatus>("/gps/demo").catch(() => null);
          if (now && !now.loading && now.present && d) return now;
        }
      }
      return d!;
    },
    onSuccess: (d, action) => {
      setConfirming(false);
      qc.setQueryData([tenant, "tracking-demo"], d);
      void qc.invalidateQueries({ queryKey: ["live", tenant] });
      void qc.invalidateQueries({ queryKey: [tenant, "geofences"] });
      void qc.invalidateQueries({ queryKey: [tenant, "alerts"] });
      toast.success(
        action === "seed" ? `Demo loaded: ${d.vehicles.length} vehicles` : action === "clear" ? "Demo removed" : action === "start" ? "Simulated movement on" : "Simulated movement off",
      );
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!demo.data || (!demo.data.present && !(canRun && empty))) return null;
  const busy = act.isPending;
  const loading = demo.data.loading;
  const link = "min-h-8 rounded-full font-semibold text-foreground underline underline-offset-2 hover:text-ink-2 disabled:opacity-50";
  return (
    <div className="vms-hatch rounded-[20px] px-4 py-3 text-[13px]" data-testid="demo-bar">
      {demo.data.present ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-foreground">Demo simulation</p>
            {canRun && (
              <label className="inline-flex items-center gap-2 text-ink-3">
                {on ? "Moving" : "Paused"}
                <Switch size="sm" checked={on} disabled={busy} onCheckedChange={(c) => act.mutate(c ? "start" : "stop")} aria-label="Simulated movement" />
              </label>
            )}
          </div>
          <p className="mt-1 text-ink-2">
            {loading
              ? `Loading the demo: step ${loading.done} of ${loading.total}. Positions are simulated, not live GPS.`
              : `${demo.data.vehicles.length} vehicles with simulated positions, not live GPS. ${on ? "Two trucks keep driving while this page is open." : "Movement is paused; the last positions are kept."}`}
          </p>
          {canRun && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              {busy ? (
                <span className="inline-flex items-center gap-1.5 text-ink-3">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden /> {loading ? `Loading… ${loading.done}/${loading.total}` : "Working…"}
                </span>
              ) : loading && !confirming ? (
                <>
                  <span className="text-foreground">Loading stopped before it finished.</span>
                  <button type="button" className={link} onClick={() => act.mutate("seed")}>
                    Continue loading
                  </button>
                  <button type="button" className={link} onClick={() => setConfirming(true)}>
                    Remove demo
                  </button>
                </>
              ) : confirming ? (
                <>
                  <span className="text-foreground">Remove all demo data?</span>
                  <button type="button" className={cn(link, "text-status-critical")} onClick={() => act.mutate("clear")}>
                    Yes, remove
                  </button>
                  <button type="button" className={link} onClick={() => setConfirming(false)}>
                    Keep
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className={link} onClick={() => act.mutate("seed")}>
                    Reload demo
                  </button>
                  <button type="button" className={link} onClick={() => setConfirming(true)}>
                    Remove demo
                  </button>
                </>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <p className="text-ink-2">No tracker reports yet. Load 7 demo vehicles with simulated positions to show tracking and geofencing.</p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => act.mutate("seed")}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {busy ? "Loading…" : "Load demo"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** One line across the top of the map: what each colour means and how many vehicles are in it; tap to filter. */
function StatusLegend({ counts, filter, setFilter }: { counts: Record<Filter, number>; filter: Filter; setFilter: (f: Filter) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label="Vehicle status"
      className="absolute top-4 left-4 z-10 flex w-fit max-w-[calc(100%-5rem)] flex-nowrap items-center gap-1 overflow-x-auto rounded-full bg-card p-1 text-[13px] shadow-[var(--shadow-pop)] ring-1 ring-[var(--edge)] [scrollbar-width:none]"
    >
      {FILTERS.map((f) => (
        <button
          key={f.key}
          type="button"
          role="radio"
          aria-checked={filter === f.key}
          onClick={() => setFilter(f.key)}
          className={cn(
            "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 font-medium whitespace-nowrap text-ink-2 transition-colors duration-[180ms] hover:bg-surface-inset hover:text-foreground",
            filter === f.key && "bg-primary text-primary-foreground hover:bg-primary-hover hover:text-primary-foreground",
          )}
        >
          {f.color && (
            <span
              className={cn("size-2.5 shrink-0 rounded-full", f.ring && "ring-2 ring-[var(--status-critical)]/35")}
              style={{ background: f.color }}
              aria-hidden
            />
          )}
          {f.label}
          <span className={cn("num font-semibold", filter === f.key ? "opacity-90" : "text-foreground")}>{counts[f.key]}</span>
        </button>
      ))}
    </div>
  );
}

/** Fit the map to the vehicles once, and fly to the selected one. */
function Camera({ vehicles, selected, follow }: { vehicles: VehicleLive[]; selected: VehicleLive | null; follow: boolean }) {
  const [fitted, setFitted] = useState(false);
  useMapEffect(
    (map) => {
      if (!fitted && vehicles.length) {
        const b = boundsOf(vehicles.map((v) => ({ lat: v.latitude, lng: v.longitude })));
        if (b) map.fitBounds(b, { padding: 60, maxZoom: 11, duration: 0 });
        setFitted(true);
      }
    },
    [vehicles.length],
  );
  useMapEffect(
    (map) => {
      if (selected) map.easeTo({ center: [selected.longitude, selected.latitude], zoom: Math.max(map.getZoom(), 11), duration: 800 });
    },
    [selected?.vehicleId, follow ? `${selected?.latitude},${selected?.longitude}` : ""],
  );
  return null;
}

function VehicleRow({ v, active, onClick }: { v: VehicleLive; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      data-testid="live-vehicle"
      className={cn("flex w-full items-start gap-3 rounded-[20px] px-3.5 py-3 text-left transition-colors duration-[120ms] hover:bg-surface-inset", active && "bg-surface-inset ring-1 ring-foreground/80 hover:bg-surface-inset")}
    >
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold">
          <span className="truncate">{formatRegistration(v.registrationNumber)}</span>
          {v.simulated && <SimulatedTag />}
        </p>
        <p className="truncate text-[13px] text-ink-3">{v.trip ? `${v.trip.code} → ${v.trip.destination}` : (v.driver?.name ?? v.vendor.name)}</p>
        {v.geofences.length > 0 && <p className="truncate text-[13px] font-medium text-foreground">In {v.geofences.map((g) => g.name).join(", ")}</p>}
      </div>
      <div className="shrink-0 text-right">
        <StatusPill styles={VEHICLE_STATUS} value={v.displayStatus} />
        <p className="num mt-1 text-xs text-ink-3">
          {v.motion === "moving" ? `${Math.round(v.speedKph ?? 0)} km/h · ` : ""}
          {timeAgo(v.lastAt)}
        </p>
      </div>
    </button>
  );
}

function Details({ v, onClose, follow, setFollow, history, setHistory }: { v: VehicleLive; onClose: () => void; follow: boolean; setFollow: (f: boolean) => void; history: boolean; setHistory: (h: boolean) => void }) {
  const rows = [
    { icon: Gauge, label: "Speed", value: v.speedKph !== null ? `${Math.round(v.speedKph)} km/h${v.overspeed ? " · overspeed" : ""}` : "—" },
    { icon: Navigation, label: "Heading", value: v.heading !== null ? `${Math.round(v.heading)}°` : "—" },
    { icon: Zap, label: "Ignition", value: v.ignition === null ? "—" : v.ignition ? "On" : "Off" },
    { icon: Fuel, label: "Fuel", value: v.fuelLevelPct !== null ? `${Math.round(v.fuelLevelPct)}%` : "—" },
    { icon: Truck, label: "Odometer", value: v.odometerKm ? formatKm(v.odometerKm) : "—" },
    { icon: Radio, label: "Last position", value: `${timeAgo(v.lastAt)} (${formatWhen(v.lastAt)})` },
  ];
  return (
    <div className="flex h-full flex-col" data-testid="vehicle-details">
      <div className="flex items-start justify-between gap-2 p-5 pb-3">
        <div className="min-w-0">
          <p className="text-xl font-semibold">{formatRegistration(v.registrationNumber)}</p>
          <p className="text-[13px] text-ink-3">{v.vendor.name}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <StatusPill styles={VEHICLE_STATUS} value={v.displayStatus} />
            <StatusPill styles={CONNECTIVITY_STATUS} value={v.connectivity} />
            {v.simulated && <SimulatedTag />}
          </div>
          {v.simulated && <p className="mt-2 text-[13px] text-ink-3">Demo simulation: this position is simulated, not from a real tracker.</p>}
        </div>
        <Button variant="secondary" size="icon-sm" onClick={onClose} aria-label="Close details">
          <X aria-hidden />
        </Button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto px-5 pb-4 text-sm">
        {v.trip && (
          <Link href={`/trips/view?id=${v.trip.id}`} className="block rounded-[20px] bg-surface-inset p-4 transition-colors duration-[120ms] hover:bg-surface-sunken">
            <p className="flex items-center gap-1.5 font-semibold">
              {v.trip.code} <ArrowRight className="size-3.5 text-ink-3" aria-hidden /> {v.trip.destination}
            </p>
            <div className="mt-2 flex items-center gap-2">
              <ProgressBar value={v.trip.progressPct} />
              <span className="num shrink-0 text-xs font-medium text-ink-2">{v.trip.progressPct ?? 0}%</span>
            </div>
            {v.trip.etaAt && <p className="num mt-1.5 text-xs text-ink-3">ETA {formatWhen(v.trip.etaAt)}</p>}
          </Link>
        )}
        {v.driver && (
          <div className="flex items-center justify-between gap-2 rounded-[20px] bg-surface-inset px-4 py-2.5">
            <span className="font-medium">{v.driver.name}</span>
            <a href={`tel:${v.driver.phone}`} className="num inline-flex min-h-9 items-center gap-1.5 rounded-full font-medium text-foreground underline-offset-2 hover:underline">
              <Phone className="size-3.5" aria-hidden /> {formatPhone(v.driver.phone)}
            </a>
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
        {v.geofences.length > 0 && (
          <p className="text-[13px] text-ink-3">
            Inside: <span className="text-foreground">{v.geofences.map((g) => g.name).join(", ")}</span>
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2 border-t border-border px-5 py-4">
        <Button size="sm" variant={follow ? "default" : "outline"} onClick={() => setFollow(!follow)}>
          <Crosshair aria-hidden /> {follow ? "Following" : "Follow"}
        </Button>
        <Button size="sm" variant={history ? "default" : "outline"} onClick={() => setHistory(!history)}>
          <History aria-hidden /> Last 6 h
        </Button>
        <Button size="sm" variant="ghost" nativeButton={false} render={<Link href={`/vehicles/view?id=${v.vehicleId}`} />}>
          Vehicle 360
        </Button>
      </div>
    </div>
  );
}

function TrackingScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const params = useSearchParams();
  const live = useLiveFleet();
  const vendors = useVendorOptions();
  const [filter, setFilter] = useState<Filter>("all");
  const [vendorId, setVendorId] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(params.get("vehicle"));
  const [follow, setFollow] = useState(false);
  const [history, setHistory] = useState(false);

  const fences = useQuery({
    queryKey: [tenant, "geofences", "map"],
    queryFn: () => api<Page<GeofenceItem>>("/geofences", { query: { status: "active", limit: 500 } }),
    enabled: can("geofence.read"),
    staleTime: 5 * 60_000,
  });
  const all = useMemo(() => live.data?.items ?? [], [live.data]);
  const term = search.trim().toLowerCase().replace(/[\s-]/g, "");
  const shown = all.filter(
    (v) =>
      FILTERS.find((f) => f.key === filter)!.test(v) &&
      (!vendorId || v.vendor.id === vendorId) &&
      (!term || v.registrationNumber.toLowerCase().includes(term) || v.driver?.name.toLowerCase().includes(term) || v.trip?.code.toLowerCase().includes(term)),
  );
  const selected = all.find((v) => v.vehicleId === selectedId) ?? null;
  const track = useQuery({
    queryKey: [tenant, "vehicle", selectedId, "history", "6h"],
    queryFn: () => {
      const to = new Date();
      return api<TrackResponse>(`/gps/vehicles/${selectedId}/history`, { query: { from: new Date(to.getTime() - 6 * 3600_000).toISOString(), to: to.toISOString(), maxPoints: 1500 } });
    },
    enabled: history && !!selectedId,
  });
  const counts = Object.fromEntries(FILTERS.map((f) => [f.key, all.filter(f.test).length])) as Record<Filter, number>;
  const alerts = useQuery({
    queryKey: [tenant, "alerts", "summary"],
    queryFn: () => api<AlertSummary>("/alerts/summary"),
    enabled: can("alert.read"),
    refetchInterval: 60_000,
  });

  return (
    <div className="flex flex-col gap-3 lg:h-[calc(100dvh-8rem)] lg:flex-row">
      <aside className="vms-card order-2 flex max-h-[70dvh] flex-col overflow-hidden lg:order-1 lg:max-h-none lg:w-[340px] lg:shrink-0">
        <div className="space-y-3 p-5 pb-3">
          <div className="flex items-center justify-between">
            <h1 className="text-xl leading-tight font-semibold">Live tracking</h1>
            <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-surface-inset px-2.5 text-xs font-medium text-ink-2" data-testid="stream-state">
              <span className={cn("size-2 rounded-full", live.stream === "live" ? "bg-status-good" : live.stream === "connecting" ? "bg-status-warning" : "bg-muted-foreground")} aria-hidden />
              {live.stream === "live" ? "Live" : live.stream === "connecting" ? "Connecting" : "Refreshing every minute"}
            </span>
          </div>
          {all.length > 0 && (
            <p className="text-[13px] text-ink-3" data-testid="tracking-summary">
              {all.length} vehicles · {counts.moving} moving · {counts.offline} without signal · {counts.geofence} in a geofence
              {alerts.data && (
                <>
                  {" · "}
                  <Link href="/alerts" className={cn("hover:underline", alerts.data.active > 0 && "font-medium text-status-critical")}>
                    {alerts.data.active} open alert{alerts.data.active === 1 ? "" : "s"}
                  </Link>
                </>
              )}
            </p>
          )}
          <DemoBar empty={!live.isLoading && all.length === 0} />
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <TextInput aria-label="Find a vehicle" placeholder="Registration, driver or trip" className="h-10 rounded-full border-transparent bg-surface-warm pl-10 hover:border-transparent" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {(vendors.data?.length ?? 0) > 1 && (
            <NativeSelect aria-label="Vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="h-10 rounded-full">
              <option value="">All vendors</option>
              {vendors.data!.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          {live.isError && !live.data ? (
            <QueryError query={live} what="Live positions" card={false} />
          ) : live.isLoading ? (
            <div className="flex justify-center p-6">
              <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading" />
            </div>
          ) : shown.length === 0 ? (
            <EmptyState icon={MapPinned} title="No vehicles" text={all.length ? "No vehicle matches these filters." : "Vehicles appear once their GPS reports a position."} />
          ) : (
            shown.map((v) => (
              <VehicleRow
                key={v.vehicleId}
                v={v}
                active={v.vehicleId === selectedId}
                onClick={() => {
                  setSelectedId(v.vehicleId);
                  setHistory(false);
                }}
              />
            ))
          )}
        </div>
        {(live.data?.awaitingFirstPosition ?? 0) > 0 && (
          <p className="border-t border-border px-5 py-3 text-[13px] text-ink-3">{live.data!.awaitingFirstPosition} vehicles with GPS have not reported yet.</p>
        )}
      </aside>

      <div className="vms-card relative order-1 h-[52dvh] min-h-[300px] overflow-hidden p-2 lg:order-2 lg:h-auto lg:min-w-0 lg:flex-1">
        <MapView className="absolute inset-2">
          {fences.data && <GeofencesLayer geofences={fences.data.items} />}
          <TripLayer stops={[]} track={history ? (track.data?.points ?? []) : []} />
          <VehiclesLayer vehicles={shown} selectedId={selectedId} onSelect={setSelectedId} />
          <Camera vehicles={all} selected={selected} follow={follow} />
        </MapView>
        <StatusLegend counts={counts} filter={filter} setFilter={setFilter} />
        {history && track.data && (
          <div className="absolute top-[4.25rem] left-4 rounded-2xl bg-card px-4 py-2.5 text-[13px] font-medium shadow-[var(--shadow-pop)] ring-1 ring-[var(--edge)]">
            Last 6 hours: {track.data.distanceKm.toFixed(1)} km driven{track.data.sampled ? " (simplified)" : ""}
          </div>
        )}
      </div>

      {selected && (
        <aside className="vms-card order-3 overflow-hidden max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-40 max-lg:max-h-[70dvh] max-lg:rounded-b-none max-lg:shadow-[var(--shadow-pop)] lg:w-[320px] lg:shrink-0">
          <Details v={selected} onClose={() => setSelectedId(null)} follow={follow} setFollow={setFollow} history={history} setHistory={setHistory} />
        </aside>
      )}
    </div>
  );
}

export default function TrackingPage() {
  return (
    <Suspense>
      <TrackingScreen />
    </Suspense>
  );
}
