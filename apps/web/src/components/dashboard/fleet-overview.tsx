"use client";

import { useQuery } from "@tanstack/react-query";
import type { DashboardOverview, DashboardOverviewLiveTruck, TripStats } from "@vms/contracts";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight, Expand, FileUp, Info, LineChart, Plus, Route, Table2, Truck, Wallet } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { AreaChart, SegBar, Ticks } from "@/components/ds/charts";
import { CountUp, Delta, Pill, Popover, PopoverTitle, Tip, type Tone } from "@/components/ds/primitives";
import { QueryError } from "@/components/common/query-error";
import { TripPaymentTotals } from "@/components/trips/trip-payments";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { tenantTimeZone } from "@/lib/dates";
import { RevenueSplit } from "./revenue-more";
import { place } from "./route-map";
import { MapView, ensureLayer, ensureSource, useMapEffect, useMapState } from "@/components/map/map-view";
import { boundsOf, token } from "@/lib/map";
import type { MapLayerMouseEvent } from "maplibre-gl";

/**
 * Fleet overview (the home dashboard), in the design system's bento: trips per month, this month's
 * busiest lanes, live tracking of the trucks on a trip, the trucks that need watching and this
 * month's revenue. One request (/dashboard/overview), refreshed every minute.
 */

const EASE = [0.22, 1, 0.36, 1] as const;
type BoardStatus = DashboardOverview["board"]["rows"][number]["status"];
const STATUS: Record<BoardStatus, { label: string; tone: Tone; cab: "orange" | "black" }> = {
  in_transit: { label: "In transit", tone: "moving", cab: "orange" },
  waiting_unloading: { label: "Waiting for unloading", tone: "warning", cab: "black" },
  no_driver: { label: "No driver", tone: "critical", cab: "orange" },
  waiting_loading: { label: "Waiting for loading", tone: "info", cab: "black" },
  maintenance: { label: "Maintenance", tone: "neutral", cab: "black" },
  available: { label: "Available", tone: "good", cab: "black" },
};

const n0 = (v: number) => Math.round(v).toLocaleString("en-IN");
const rupees = (v: number | string) => `₹${n0(Number(v))}`;
/** ₹ in lakh or crore, the way the office reads money. */
function short(v: number | string): string {
  const n = Number(v);
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(1)} L`;
  return rupees(n);
}
const monthName = (m: string, style: "short" | "long" = "long") => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: style, timeZone: "UTC" });
const lane = (o: string | null, d: string | null) => (o || d ? `${place(o)} → ${place(d)}` : "No route yet");
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: tenantTimeZone() });
function ago(iso: string): string {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

export function FleetOverview() {
  const tenant = useTenantKey();
  const can = useCan();
  // Every truck of the organization (the overview API has no client filter, so no selector).
  const ready = true;
  const ops = can("trip.read") && can("vehicle.read");

  const q = useQuery({
    queryKey: [tenant, "dashboard", "overview"],
    queryFn: () => api<DashboardOverview>("/dashboard/overview"),
    enabled: ops && ready,
    refetchInterval: 60_000,
  });
  const d = q.data;
  // Same numbers and key as the trips page: the late trips are one click away.
  const stats = useQuery({ queryKey: [tenant, "trips", "stats"], queryFn: () => api<TripStats>("/trips/stats"), enabled: ops, refetchInterval: 60_000 });
  const delayed = stats.data?.delayed ?? 0;

  if (!ops) {
    return (
      <div className="ds ds-app">
        <div className="ds-card">
          <h1 className="ds-card-title" style={{ marginTop: 0 }}>Fleet overview</h1>
          <p className="ds-card-note">Your role does not include trips or vehicles. Use the menu to open the pages you work with.</p>
        </div>
      </div>
    );
  }

  const dateLabel = d ? new Date(`${d.today}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) : null;
  const onRoad = d?.board.counts.in_transit;

  return (
    <div className="ds ds-app">
      <section className="ds-dash-head">
        <div>
          <p className="ds-eyebrow">{dateLabel ? `${dateLabel} · ${onRoad} ${onRoad === 1 ? "truck" : "trucks"} on the road` : " "}</p>
          <h1 className="ds-dash-title">Fleet overview</h1>
        </div>
        <div className="ds-app-actions">
          <p className="ds-dash-meta">{d ? `Updated ${clock(d.generatedAt)}` : " "}</p>
          <div className="ds-row" style={{ gap: 8 }}>
            {delayed > 0 && (
              <Link href="/trips?view=active&delayed=1" className="ds-pill ds-pill--warning" title="Show the delayed trips">
                Delayed {delayed}
              </Link>
            )}
            {can("advance.read") && <LinkIcon href="/advances" label="Advances"><Wallet /></LinkIcon>}
            {can("data.import") && <LinkIcon href="/imports" label="Import Excel"><FileUp /></LinkIcon>}
            {can("report.read") && <LinkIcon href="/reports" label="Reports"><LineChart /></LinkIcon>}
            <LinkIcon href="/dashboard/details" label="Detailed figures"><Table2 /></LinkIcon>
            {can("trip.create") && (
              <Link href="/trips?new=1" className="ds-btn ds-btn--primary">
                <span className="ds-btn-label"><Plus />Create trip</span>
              </Link>
            )}
          </div>
        </div>
      </section>

      {can("finance.read") && can("trip.read") && (
        <section aria-label="Trip payments">
          <TripPaymentTotals />
        </section>
      )}

      {q.isError && !d ? (
        <QueryError query={q} what="The fleet overview" />
      ) : !d ? (
        <Loading />
      ) : (
        <div className="ds-bento">
          <div className="ds-bento-main">
            <TripsCard d={d} />
            <LanesCard d={d} />
            <TrackingCard trucks={d.live} />
          </div>
          <div className="ds-bento-side">
            <BoardCard board={d.board} canPay={can("advance.pay")} />
            {d.finance && <RevenueCard f={d.finance} day={d.thisMonth.elapsedDays} />}
          </div>
        </div>
      )}
    </div>
  );
}

export function LinkIcon({ href, label, children, tone = "white", size }: { href: string; label: string; children: React.ReactNode; tone?: "white" | "inset" | "accent"; size?: "md" }) {
  return (
    <Tip content={label}>
      <Link href={href} aria-label={label} className={`ds-icon-btn ds-icon-btn--${tone}${size ? ` ds-icon-btn--${size}` : ""}`}>
        {children}
      </Link>
    </Tip>
  );
}

function Loading() {
  return (
    <div className="ds-bento" aria-busy="true" aria-label="Loading the fleet overview">
      <div className="ds-bento-main">
        {[0, 1, 2].map((i) => (
          <div key={i} className="ds-card" data-area={["trips", "lanes", "track"][i]}>
            <span className="ds-skel" style={{ width: 120, height: 14 }} />
            <span className="ds-skel" style={{ width: 200, height: 26, marginTop: 12 }} />
            <span className="ds-skel" style={{ height: i === 2 ? 360 : 200, marginTop: 26 }} />
          </div>
        ))}
      </div>
      <div className="ds-bento-side">
        {[0, 1].map((i) => (
          <div key={i} className="ds-card" data-area={["board", "revenue"][i]}>
            <span className="ds-skel" style={{ width: 100, height: 14 }} />
            <span className="ds-skel" style={{ height: 240, marginTop: 26 }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Monthly trips */

/** Axis values for the chart: four round steps that hold every month. */
function niceTicks(values: number[]): number[] {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const raw = Math.max(1, (hi - lo) / 2.4);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const start = Math.max(0, Math.floor((lo - step * 0.4) / step) * step);
  return [0, 1, 2, 3].map((i) => start + i * step);
}

function TripsCard({ d }: { d: DashboardOverview }) {
  const complete = d.months.slice(0, -1);
  const m = d.thisMonth;
  const pace = m.elapsedDays ? Math.round((m.trips / m.elapsedDays) * m.daysInMonth) : null;
  const hasTrips = complete.some((x) => x.trips > 0);
  return (
    <article data-area="trips" className="ds-card ds-hcard">
      <div className="ds-delivery">
        <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
          <header className="ds-card-head">
            <div>
              <p className="ds-eyebrow">Trips completed</p>
              <h2 className="ds-card-title">Monthly trips</h2>
            </div>
            {d.averageChangePct !== null && (
              <Delta value={d.averageChangePct} title={`Average month-on-month change, ${monthName(complete[0]!.month)} to ${monthName(complete.at(-1)!.month)}`} />
            )}
          </header>
          <div style={{ marginTop: "auto", paddingTop: 30 }}>
            {hasTrips ? (
              <AreaChart
                data={complete.map((x) => ({ month: monthName(x.month, "short"), trips: x.trips, title: new Date(`${x.month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }) }))}
                ticks={niceTicks(complete.map((x) => x.trips))}
                label="Completed trips per month"
                unit="trips"
              />
            ) : (
              <p className="ds-card-note">No completed trips in the last six months yet.</p>
            )}
          </div>
        </div>
        <div className="ds-kpi-pair">
          <Link href="/trips?view=history" className="ds-tile ds-kpi">
            <p className="ds-label" style={{ color: "var(--ds-ink-2)", fontSize: 14 }}>Trips in {monthName(m.month)} so far</p>
            <p className="ds-kpi-row">
              <span className="ds-kpi-icon"><Route /></span>
              <span className="ds-kpi-value"><CountUp value={m.trips} /></span>
              <span className="ds-kpi-unit">trips</span>
            </p>
            {pace !== null && <p className="ds-label">On pace for {n0(pace)}</p>}
          </Link>
          <section className="ds-tile ds-kpi">
            <p className="ds-label" style={{ color: "var(--ds-ink-2)", fontSize: 14 }}>Distance run</p>
            {m.km === null ? (
              <p className="ds-label">No km recorded on this month&apos;s trips</p>
            ) : (
              <p className="ds-kpi-row">
                <span className="ds-kpi-icon"><Truck /></span>
                {m.km >= 100_000 ? (
                  <>
                    <span className="ds-kpi-value"><CountUp value={m.km / 100_000} format={(v) => v.toFixed(2)} /></span>
                    <span className="ds-kpi-unit">lakh km</span>
                  </>
                ) : (
                  <>
                    <span className="ds-kpi-value"><CountUp value={m.km} /></span>
                    <span className="ds-kpi-unit">km</span>
                  </>
                )}
              </p>
            )}
            <p className="ds-label">Completed trips, {m.elapsedDays} {m.elapsedDays === 1 ? "day" : "days"}</p>
          </section>
        </div>
      </div>
    </article>
  );
}

/* ---------------------------------------------------------------- Top lanes */

function LanesCard({ d }: { d: DashboardOverview }) {
  const rest = d.thisMonth.trips - d.lanes.reduce((sum, l) => sum + l.trips, 0);
  return (
    <article data-area="lanes" className="ds-card ds-hcard">
      <header className="ds-card-head">
        <div>
          <p className="ds-eyebrow">Top lanes · {monthName(d.thisMonth.month)}</p>
          <h2 className="ds-card-title">Where trucks went</h2>
        </div>
        <LinkIcon href="/rates" label="Lane rate card" tone="inset" size="md"><ChevronRight /></LinkIcon>
      </header>
      {d.lanes.length ? (
        <ul style={{ marginTop: 26 }}>
          {d.lanes.map((l) => (
            <li key={l.route} className="ds-lane">
              <div className="ds-lane-row">
                <span className="ds-lane-badge" aria-hidden="true">{(l.origin[0] ?? "") + (l.destination[0] ?? "")}</span>
                <span className="ds-lane-name">{lane(l.origin, l.destination)}</span>
                <span className="ds-lane-pct ds-num">{l.trips} · {l.sharePct}%</span>
              </div>
              <SegBar value={l.sharePct} label={`${l.trips} of ${d.thisMonth.trips} trips, ${l.sharePct} percent`} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="ds-card-note">No trips completed this month yet.</p>
      )}
      {rest > 0 && d.lanes.length > 0 && (
        <p className="ds-board-foot" style={{ padding: 0, marginTop: 20 }}>
          <b className="ds-num" style={{ color: "var(--ds-ink)" }}>{n0(rest)}</b> more {rest === 1 ? "trip" : "trips"} on other lanes · {Math.round((rest / d.thisMonth.trips) * 100)}%
        </p>
      )}
    </article>
  );
}

/* ---------------------------------------------------------------- Live tracking */

function truckNote(t: DashboardOverviewLiveTruck): { text: string; tone: Tone } {
  if (t.trip.status === "arrived") return { text: "Unloading", tone: "warning" };
  if (t.trip.status === "dispatched") return { text: "Going to load", tone: "info" };
  if (!t.position) return { text: "No GPS", tone: "neutral" };
  if (!t.position.live) return { text: `Seen ${ago(t.position.at)}`, tone: "neutral" };
  return t.position.moving ? { text: `${t.position.speedKph ?? 0} km/h`, tone: "moving" } : { text: "Stopped", tone: "warning" };
}

/** The on-trip trucks as dots (blue when moving), and the chosen truck's route as a dashed line. */
function TruckDots({ trucks, selectedId, onSelect }: { trucks: DashboardOverviewLiveTruck[]; selectedId: string | null; onSelect: (id: string) => void }) {
  const { map } = useMapState();
  useMapEffect(
    (m) => {
      const sel = trucks.find((t) => t.vehicleId === selectedId);
      ensureSource(m, "dash-route", {
        type: "FeatureCollection",
        features: sel?.route
          ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[sel.route.from.lng, sel.route.from.lat], ...(sel.position ? [[sel.position.lng, sel.position.lat]] : []), [sel.route.to.lng, sel.route.to.lat]] } }]
          : [],
      });
      ensureSource(m, "dash-trucks", {
        type: "FeatureCollection",
        features: trucks
          .filter((t) => t.position)
          .map((t) => ({
            type: "Feature",
            properties: { id: t.vehicleId, reg: t.registrationNumber, moving: !!(t.position!.live && t.position!.moving), selected: t.vehicleId === selectedId },
            geometry: { type: "Point", coordinates: [t.position!.lng, t.position!.lat] },
          })),
      });
      const card = token("--card", "#ffffff");
      const brand = token("--series-1", "#2453c4");
      ensureLayer(m, { id: "dash-route", type: "line", source: "dash-route", paint: { "line-color": brand, "line-width": 3, "line-dasharray": [2, 1.5], "line-opacity": 0.85 } });
      ensureLayer(m, { id: "dash-halo", type: "circle", source: "dash-trucks", filter: ["==", ["get", "selected"], true], paint: { "circle-radius": 16, "circle-color": brand, "circle-opacity": 0.25 } });
      ensureLayer(m, {
        id: "dash-dot",
        type: "circle",
        source: "dash-trucks",
        paint: { "circle-radius": ["case", ["==", ["get", "selected"], true], 8, 6], "circle-color": ["case", ["==", ["get", "moving"], true], brand, token("--ink-4", "#8a93a3")], "circle-stroke-width": 2, "circle-stroke-color": card },
      });
      ensureLayer(m, {
        id: "dash-label",
        type: "symbol",
        source: "dash-trucks",
        layout: { "text-field": ["get", "reg"], "text-size": 11, "text-offset": [0, 1.3], "text-anchor": "top", "text-optional": true },
        paint: { "text-color": token("--foreground", "#111"), "text-halo-color": card, "text-halo-width": 1.5 },
      });
    },
    [trucks, selectedId],
  );
  React.useEffect(() => {
    if (!map) return;
    const click = (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id;
      if (typeof id === "string") onSelect(id);
    };
    const enter = () => (map.getCanvas().style.cursor = "pointer");
    const leave = () => (map.getCanvas().style.cursor = "");
    map.on("click", "dash-dot", click);
    map.on("mouseenter", "dash-dot", enter);
    map.on("mouseleave", "dash-dot", leave);
    return () => {
      map.off("click", "dash-dot", click);
      map.off("mouseenter", "dash-dot", enter);
      map.off("mouseleave", "dash-dot", leave);
    };
  }, [map, onSelect]);
  return null;
}

/**
 * Fits the map to all trucks when the set of trucks changes (not on every refresh, so a pan or zoom
 * stays), and moves to a truck only when it is picked.
 */
function FitTrucks({ trucks, selectedId }: { trucks: DashboardOverviewLiveTruck[]; selectedId: string | null }) {
  const { map } = useMapState();
  const latest = React.useRef(trucks);
  React.useEffect(() => {
    latest.current = trucks;
  }, [trucks]);
  const fleetKey = trucks.map((t) => t.vehicleId).join(",");

  React.useEffect(() => {
    if (!map) return;
    const b = boundsOf(latest.current.flatMap((t) => (t.position ? [t.position] : t.route ? [t.route.from, t.route.to] : [])));
    if (b) map.fitBounds(b, { padding: 60, maxZoom: 9, duration: 0 });
  }, [map, fleetKey]);

  React.useEffect(() => {
    if (!map || !selectedId) return;
    const sel = latest.current.find((t) => t.vehicleId === selectedId);
    if (!sel) return;
    if (sel.position) {
      map.easeTo({ center: [sel.position.lng, sel.position.lat], zoom: Math.max(map.getZoom(), 9), duration: 800 });
      return;
    }
    const b = sel.route ? boundsOf([sel.route.from, sel.route.to]) : null;
    if (b) map.fitBounds(b, { padding: 60, maxZoom: 9, duration: 800 });
  }, [map, selectedId]);
  return null;
}

function TrackingCard({ trucks }: { trucks: DashboardOverviewLiveTruck[] }) {
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const select = React.useCallback((id: string) => setSelectedId((cur) => (cur === id ? null : id)), []);
  const liveCount = trucks.filter((t) => t.position?.live).length;

  return (
    <article data-area="track" className="ds-card ds-track ds-hcard">
      <div className="ds-track-map" role="region" aria-label="Map of trucks on a trip; pick a truck in the list">
        <MapView className="absolute inset-0" basemapSwitch>
          <TruckDots trucks={trucks} selectedId={selectedId} onSelect={select} />
          <FitTrucks trucks={trucks} selectedId={selectedId} />
        </MapView>
      </div>

      <div className="ds-track-side">
        <header className="ds-card-head" style={{ marginBottom: 12 }}>
          <div>
            <p className="ds-eyebrow">Live tracking</p>
            <h2 className="ds-card-title">{trucks.length ? `${trucks.length} on trip` : "No trucks on trip"}</h2>
            <p className="ds-label" style={{ marginTop: 4 }}>{liveCount} sending GPS now</p>
          </div>
          <LinkIcon href="/tracking" label="Open Live tracking" size="md"><Expand /></LinkIcon>
        </header>

        {trucks.length === 0 ? (
          <p className="ds-card-note">
            Trucks appear here once a trip starts. <Link href="/board" style={{ textDecoration: "underline" }}>Open the daily board</Link>
          </p>
        ) : (
          <ul className="ds-track-list">
            {trucks.map((t) => {
              const note = truckNote(t);
              const on = t.vehicleId === selectedId;
              return (
                <li key={t.vehicleId}>
                  <button type="button" data-active={on} aria-pressed={on} onClick={() => select(t.vehicleId)}>
                    <span className="ds-track-ic" data-moving={!!(t.position?.live && t.position.moving)} aria-hidden="true"><Truck /></span>
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <b className="ds-num">{t.registrationNumber}</b>
                      <small>{lane(t.trip.origin, t.trip.destination)}{t.kmLeft !== null ? ` · ${t.kmLeft} km left` : ""}</small>
                    </span>
                    <Pill tone={note.tone}>{note.text}</Pill>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </article>
  );
}

/* ---------------------------------------------------------------- Daily board */

function BoardCard({ board, canPay }: { board: DashboardOverview["board"]; canPay: boolean }) {
  const reduce = useReducedMotion();
  const first = board.rows.find((r) => r.advance)?.vehicleId ?? null;
  const [open, setOpen] = React.useState<string | null>(first);
  const [listRef, footRef, fits] = useTrucksThatFit(board.rows.length);
  const c = board.counts;
  const foot = [
    c.waiting_loading ? `${c.waiting_loading} waiting for loading` : null,
    c.maintenance ? `${c.maintenance} maintenance` : null,
    c.available ? `${c.available} available` : null,
  ].filter(Boolean);

  return (
    <article data-area="board" className="ds-card ds-hcard">
      <header className="ds-card-head">
        <div>
          <p className="ds-eyebrow">Daily board</p>
          <h2 className="ds-card-title">Trucks right now</h2>
        </div>
      </header>
      {board.rows.length ? (
        <ul className="ds-truck-list" ref={listRef}>
          {board.rows.map((r, i) => {
            const s = STATUS[r.status];
            const expandable = !!(r.trip || r.advance);
            const isOpen = open === r.vehicleId && expandable;
            const pct = r.trip?.tonnes && r.trip.capacityTonnes ? Math.round((r.trip.tonnes / r.trip.capacityTonnes) * 100) : null;
            const sub = r.place ? (r.status === "in_transit" ? lane(r.trip?.origin ?? null, r.trip?.destination ?? null) : `At ${place(r.place)}`) : r.status === "no_driver" ? "No driver assigned" : r.status === "maintenance" ? "In the workshop" : "—";
            return (
              <li key={r.vehicleId} data-extra={i >= 2 ? (i < fits ? "shown" : "") : undefined} style={{ borderRadius: 20, background: isOpen ? "var(--ds-inset)" : undefined, transition: "background-color 180ms" }}>
                <button
                  type="button"
                  className="ds-truck"
                  aria-expanded={expandable ? isOpen : undefined}
                  onClick={() => expandable && setOpen(isOpen ? null : r.vehicleId)}
                  style={{ background: isOpen ? "transparent" : undefined, cursor: expandable ? "pointer" : "default" }}
                >
                  <span className={`ds-cab ds-cab--${s.cab}`} aria-hidden="true" />
                  <span><b className="ds-num">{r.registrationNumber}</b><small>{sub}</small></span>
                  <Pill tone={s.tone}>{s.label}</Pill>
                </button>
                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div
                      className="ds-truck-detail"
                      initial={reduce ? false : { height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.32, ease: EASE }}
                    >
                      <div className="ds-truck-detail-inner" style={{ paddingLeft: 12 }}>
                        {r.trip && (
                          <>
                            <div className="ds-prog-head" style={{ marginTop: 4 }}>
                              <Link href={`/trips/view?id=${r.trip.id}`} style={{ textDecoration: "underline", textUnderlineOffset: 2, whiteSpace: "nowrap", flexShrink: 0 }}>{r.trip.code}</Link>
                              <b className="ds-num">{pct !== null ? `${r.trip.tonnes} / ${r.trip.capacityTonnes} T · ${pct}%` : "Load not recorded"}</b>
                            </div>
                            {pct !== null && <Ticks value={pct} label={`${r.trip.tonnes} of ${r.trip.capacityTonnes} tonnes loaded`} />}
                          </>
                        )}
                        {r.advance && (
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 12 }}>
                            <p className="ds-row" style={{ gap: 8, fontSize: 13 }}>
                              <Wallet size={18} aria-hidden="true" />
                              <b className="ds-num">{rupees(r.advance.amount)}</b>
                              <Pill tone="warning">Requested</Pill>
                            </p>
                            <Link href="/advances" className="ds-btn ds-btn--primary ds-btn--sm">
                              <span className="ds-btn-label">{canPay ? "Pay advance" : "View advance"}</span>
                            </Link>
                          </div>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ds-card-note">Every truck is available. Nothing needs watching.</p>
      )}
      <p className="ds-board-foot" ref={footRef}>
        <Link href="/board">View all {board.total}</Link>
        {foot.map((f) => ` · ${f}`)}
      </p>
    </article>
  );
}

/**
 * In the bento the board fills whatever height its column has left over, so instead of leaving it blank
 * it shows a third, fourth or fifth truck for each whole row that fits above the "View all" line (two
 * are always shown). Outside the bento every truck shows and this count is ignored by the CSS.
 */
function useTrucksThatFit(total: number) {
  const listRef = React.useRef<HTMLUListElement>(null);
  const footRef = React.useRef<HTMLParagraphElement>(null);
  const [fits, setFits] = React.useState(2);
  React.useLayoutEffect(() => {
    const ul = listRef.current;
    const foot = footRef.current;
    if (!ul || !foot) return;
    // Measured from the two-truck baseline each time (extras hidden for the reading, then restored), so
    // a truck shown earlier can never be what makes the column tall enough to keep it.
    const measure = () => {
      const extras = Array.from(ul.querySelectorAll<HTMLElement>(":scope > li[data-extra]"));
      const before = extras.map((li) => li.style.display);
      for (const li of extras) li.style.display = "none";
      const spare = foot.getBoundingClientRect().top - ul.getBoundingClientRect().bottom - 10;
      const gap = parseFloat(getComputedStyle(ul).rowGap) || 0;
      let used = 0;
      let n = 2;
      for (const li of extras) {
        li.style.display = "list-item";
        const h = li.offsetHeight + gap;
        li.style.display = "none";
        if (used + h > spare) break;
        used += h;
        n += 1;
      }
      extras.forEach((li, i) => (li.style.display = before[i]!));
      setFits(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ul);
    ro.observe(foot.parentElement ?? foot);
    return () => ro.disconnect();
  }, [total]);
  return [listRef, footRef, fits] as const;
}

/* ---------------------------------------------------------------- Revenue */

/** The design system's finance mark: a line rising inside a rounded square. */
function TrendIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <path d="m7 15 3.5-3.5 2.5 2.5L17 10" />
    </svg>
  );
}

function RevenueCard({ f, day }: { f: NonNullable<DashboardOverview["finance"]>; day: number }) {
  const reduce = useReducedMotion();
  const mtd = Number(f.monthToDate);
  const prevTotal = Number(f.previousMonthTotal);
  const projected = Number(f.projected);
  const share = prevTotal ? Math.min(1, mtd / prevTotal) : 0;
  const onPace = prevTotal ? projected >= prevTotal : true;
  const prevName = monthName(f.previousMonth);
  const a = f.advances;
  return (
    <article data-area="revenue" className="ds-card ds-hcard" style={{ display: "flex", flexDirection: "column" }}>
      <header className="ds-card-head">
        <div>
          <p className="ds-eyebrow">Finance · {monthName(f.month)}</p>
          <div className="ds-title-row">
            <h2 className="ds-card-title">Revenue</h2>
            {f.spent.categories.length > 0 && (
              <Popover openOnHover align="start" trigger={<button type="button" className="ds-info-btn" aria-label={`Where every ₹100 of ${monthName(f.month)} went`}><Info aria-hidden="true" /></button>}>
                <RevenueSplit f={f} />
              </Popover>
            )}
          </div>
        </div>
        <LinkIcon href="/finance-dashboard" label="Open finance" tone="accent"><TrendIcon /></LinkIcon>
      </header>
      <Popover
        openOnHover
        align="center"
        trigger={
          <button type="button" className="ds-revenue-track" style={{ border: 0, width: "100%", cursor: "default" }} aria-label={`Revenue so far ${short(mtd)}, ${Math.round(share * 100)} percent of ${prevName}`}>
            <motion.span
              className="ds-revenue-pill ds-num"
              initial={reduce ? false : { width: "34%" }}
              whileInView={{ width: "66%" }}
              viewport={{ once: true }}
              transition={{ duration: 1, ease: EASE }}
            >
              {short(mtd)}
            </motion.span>
            <Pill tone={onPace ? "good" : "warning"}>{onPace ? "On track" : `Behind ${monthName(f.previousMonth, "short")}`}</Pill>
          </button>
        }
      >
        <div className="ds-quick">
          <div>
            <PopoverTitle className="ds-popup-title">{monthName(f.month)} so far</PopoverTitle>
            <p className="ds-popup-sub">Posted income, before expenses</p>
          </div>
          <div className="ds-quick-grid">
            <div><small>Invoiced so far</small><b className="ds-num">{short(mtd)}</b></div>
            <div><small>{prevName} in full</small><b className="ds-num">{short(prevTotal)}</b></div>
            <div><small>Same days of {monthName(f.previousMonth, "short")}</small><b className="ds-num">{short(f.previousSameDays)}</b></div>
            <div><small>At this pace</small><b className="ds-num">{short(projected)}</b></div>
          </div>
        </div>
      </Popover>
      <div className="ds-revenue-foot">
        <div>
          {f.changePct !== null ? (
            <p className="ds-big ds-num">{f.changePct >= 0 ? "+" : "−"}<CountUp value={Math.abs(f.changePct)} format={(v) => v.toFixed(1)} /><small>%</small></p>
          ) : (
            <p className="ds-big ds-num">—</p>
          )}
          <p className="ds-label" style={{ marginTop: 10 }}>vs 1–{day} {monthName(f.previousMonth, "short")} {short(f.previousSameDays)}</p>
        </div>
        {a && (
          <p className="ds-revenue-note">
            Advances: {short(a.paidThisMonth)} paid, {a.requestedCount} requested
          </p>
        )}
      </div>
    </article>
  );
}
