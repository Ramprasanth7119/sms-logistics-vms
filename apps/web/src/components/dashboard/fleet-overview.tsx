"use client";

import { useQuery } from "@tanstack/react-query";
import type { DashboardOverview, DashboardOverviewLiveTruck } from "@vms/contracts";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight, Expand, FileUp, Gauge, Info, LineChart, Navigation, Plus, Route, Table2, Truck, Wallet } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { AreaChart, Dial, Donut, Gauges, Ruler, SegBar, Spark, Ticks } from "@/components/ds/charts";
import { Kpi, KpiRow } from "@/components/ds/kpi";
import { CountUp, Pill, Popover, PopoverTitle, Select, Tip, type Tone } from "@/components/ds/primitives";
import { QueryError } from "@/components/common/query-error";
import { api } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { usePersistentState } from "@/lib/persist";
import { RevenueSplit } from "./revenue-more";
import { place, RouteMap } from "./route-map";

/**
 * Fleet overview (the home dashboard), numbers first: four big figures for the month, then trips per
 * month beside the fleet's status, the busiest lanes, the trucks that need watching, this month's
 * revenue and live tracking. One request (/dashboard/overview), refreshed every minute.
 */

const EASE = [0.22, 1, 0.36, 1] as const;
type BoardStatus = DashboardOverview["board"]["rows"][number]["status"];
const STATUS: Record<BoardStatus, { label: string; tone: Tone; cab: "orange" | "black"; color: string }> = {
  in_transit: { label: "In transit", tone: "moving", cab: "orange", color: "var(--ds-o500)" },
  waiting_unloading: { label: "Waiting for unloading", tone: "warning", cab: "black", color: "var(--ds-a500)" },
  no_driver: { label: "No driver", tone: "critical", cab: "orange", color: "var(--ds-r500)" },
  waiting_loading: { label: "Waiting for loading", tone: "info", cab: "black", color: "var(--ds-o300)" },
  maintenance: { label: "Maintenance", tone: "neutral", cab: "black", color: "var(--ds-ink-4)" },
  available: { label: "Available", tone: "good", cab: "black", color: "var(--ds-g500)" },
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
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => /[a-z]/i.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
const hm = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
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
  const vendors = useVendorOptions();
  const mrfId = vendors.data?.find((v) => v.code === "MRF")?.id;
  // Shared with the daily board: the MRF fleet unless someone picks another.
  const [fleet, setFleet] = usePersistentState<string>("board.fleet", "default");
  const vendorId = fleet === "default" ? (mrfId ?? "") : fleet;
  const ready = fleet !== "default" || !vendors.isLoading;
  const ops = can("trip.read") && can("vehicle.read");

  const q = useQuery({
    queryKey: [tenant, "dashboard", "overview", vendorId],
    queryFn: () => api<DashboardOverview>("/dashboard/overview", { query: vendorId ? { vendorId } : {} }),
    enabled: ops && ready,
    refetchInterval: 60_000,
  });
  const d = q.data;
  const fleets = vendors.data ?? [];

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
            {fleets.length > 1 && (
              <div className="ds-app-fleet">
                <Select
                  id="overview-fleet"
                  value={vendorId || "all"}
                  onChange={(v) => setFleet(v === "all" ? "" : v)}
                  placeholder="Fleet"
                  items={[{ value: "all", label: "All fleets" }, ...fleets.map((v) => ({ value: v.id, label: v.name }))]}
                />
              </div>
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

      {q.isError && !d ? (
        <QueryError query={q} what="The fleet overview" />
      ) : !d ? (
        <Loading />
      ) : (
        <>
          <Figures d={d} />
          <div className="ds-dgrid">
            <TripsCard d={d} />
            <MixCard board={d.board} />
            <LanesCard d={d} />
            <BoardCard board={d.board} canPay={can("advance.pay")} />
            {d.finance && <RevenueCard f={d.finance} day={d.thisMonth.elapsedDays} />}
            <TrackingCard trucks={d.live} />
          </div>
        </>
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
    <div aria-busy="true" aria-label="Loading the fleet overview">
      <div className="ds-stats">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="ds-card ds-stat">
            <span className="ds-skel" style={{ width: 110, height: 14 }} />
            <span className="ds-skel" style={{ width: 140, height: 34 }} />
          </div>
        ))}
      </div>
      <div className="ds-dgrid">
        {["trips", "mix", "lanes", "board", "revenue"].map((a) => (
          <div key={a} className="ds-card" data-area={a}>
            <span className="ds-skel" style={{ width: 120, height: 14 }} />
            <span className="ds-skel" style={{ height: 220, marginTop: 26 }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- The month in four figures */

function Figures({ d }: { d: DashboardOverview }) {
  const m = d.thisMonth;
  const c = d.board.counts;
  const f = d.finance;
  const pace = m.elapsedDays ? Math.round((m.trips / m.elapsedDays) * m.daysInMonth) : null;
  const waiting = c.waiting_loading + c.waiting_unloading;
  return (
    <KpiRow label={`${monthName(m.month)} at a glance`}>
      <Kpi
        hero
        label="Trips this month"
        icon={<Route />}
        value={<CountUp value={m.trips} />}
        unit="trips"
        delta={d.averageChangePct}
        deltaTitle="Average month-on-month change over the last complete months"
        note={pace !== null ? `On pace for ${n0(pace)} by month end` : "No days run yet"}
        href="/trips?view=history"
      />
      <Kpi
        label="Distance run"
        icon={<Gauge />}
        value={m.km === null ? "—" : m.km >= 100_000 ? <CountUp value={m.km / 100_000} format={(v) => v.toFixed(2)} /> : <CountUp value={m.km} />}
        unit={m.km === null ? undefined : m.km >= 100_000 ? "lakh km" : "km"}
        note={m.km === null ? "No km recorded on this month's trips" : `Completed trips, ${m.elapsedDays} ${m.elapsedDays === 1 ? "day" : "days"}`}
      />
      {f ? (
        <Kpi
          label="Revenue so far"
          icon={<Wallet />}
          value={short(f.monthToDate)}
          delta={f.changePct}
          deltaTitle={`Against 1–${m.elapsedDays} ${monthName(f.previousMonth, "short")} (${short(f.previousSameDays)})`}
          note={`${monthName(f.previousMonth)} in full: ${short(f.previousMonthTotal)}`}
          href="/finance-dashboard"
        />
      ) : (
        <Kpi label="Trucks available" icon={<Truck />} value={<CountUp value={c.available} />} unit={`of ${d.board.total}`} note={`${c.maintenance} in the workshop`} href="/board" />
      )}
      <Kpi
        label="On the road"
        icon={<Navigation />}
        value={<CountUp value={c.in_transit} />}
        unit={`of ${d.board.total} trucks`}
        note={`${waiting} waiting to load or unload${c.no_driver ? ` · ${c.no_driver} without a driver` : ""}`}
        href="/board"
      />
    </KpiRow>
  );
}

/* ---------------------------------------------------------------- Fleet status */

function MixCard({ board }: { board: DashboardOverview["board"] }) {
  const order: BoardStatus[] = ["in_transit", "waiting_loading", "waiting_unloading", "no_driver", "maintenance", "available"];
  const slices = order.map((k) => ({ key: k, label: STATUS[k].label, value: board.counts[k], color: STATUS[k].color }));
  return (
    <article data-area="mix" className="ds-card ds-hcard">
      <header className="ds-card-head">
        <div>
          <p className="ds-eyebrow">Daily board</p>
          <h2 className="ds-card-title">Fleet status</h2>
        </div>
        <LinkIcon href="/board" label="Open the daily board" tone="inset" size="md"><ChevronRight /></LinkIcon>
      </header>
      <div className="ds-mix">
        <Donut slices={slices} total={board.total} unit="trucks" label={slices.map((s) => `${s.label} ${s.value}`).join(", ")} />
        <ul className="ds-mix-legend">
          {slices.map((s) => (
            <li key={s.key} data-empty={s.value === 0 || undefined}>
              <i style={{ background: s.color }} aria-hidden="true" />
              <span>{s.label}</span>
              <b className="ds-num">{s.value}</b>
            </li>
          ))}
        </ul>
      </div>
    </article>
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
  const hasTrips = complete.some((x) => x.trips > 0);
  return (
    <article data-area="trips" className="ds-card ds-hcard">
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, height: "100%" }}>
        <header className="ds-card-head">
          <div>
            <p className="ds-eyebrow">Trips completed</p>
            <h2 className="ds-card-title">Monthly trips</h2>
          </div>
        </header>
        <div style={{ marginTop: "auto", paddingTop: 30 }}>
          {hasTrips ? (
            <AreaChart
              data={complete.map((x) => ({ month: monthName(x.month, "short"), trips: x.trips, title: new Date(`${x.month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }) }))}
              ticks={niceTicks(complete.map((x) => x.trips))}
              label="Completed trips per month"
              unit="trips"
              width={640}
            />
          ) : (
            <p className="ds-card-note">No completed trips in the last six months yet.</p>
          )}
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

function TrackingCard({ trucks }: { trucks: DashboardOverviewLiveTruck[] }) {
  const [vehicleId, setVehicleId] = React.useState<string | null>(null);
  const t = trucks.find((x) => x.vehicleId === vehicleId) ?? trucks[0];
  const [bar, setBar] = React.useState<number | null>(null);

  if (!t) {
    return (
      <article data-area="track" className="ds-card ds-hcard">
        <p className="ds-eyebrow">Live tracking</p>
        <h2 className="ds-card-title">No truck is on a trip right now</h2>
        <p className="ds-card-note">
          Trucks appear here once a trip starts. <Link href="/board" style={{ textDecoration: "underline" }}>Open the daily board</Link>
        </p>
      </article>
    );
  }

  const speed = t.position?.speedKph ?? 0;
  const status = t.trip.status === "arrived" ? "Waiting to unload" : t.trip.status === "dispatched" ? "Going to load" : null;
  const papers = t.papers?.filter((p) => p.daysLeft !== null) ?? null;
  const worst = papers?.length ? [...papers].sort((a, b) => a.daysLeft! - b.daysLeft!)[0]! : null;
  const papersPill: { tone: Tone; text: string } | null = !worst
    ? null
    : worst.daysLeft! < 0
      ? { tone: "critical", text: `${worst.label} expired` }
      : worst.daysLeft! <= 30
        ? { tone: "warning", text: `${worst.label} in ${worst.daysLeft} d` }
        : { tone: "good", text: "All current" };
  const floor = t.mileage.length ? Math.min(...t.mileage) - 0.6 : 0;
  const kmpl = bar === null ? t.kmPerLitre : (t.mileage[bar] ?? null);
  const payloadPct = t.payload ? Math.round((t.payload.tonnes / t.payload.capacityTonnes) * 100) : null;

  return (
    <article data-area="track" className="ds-card ds-track ds-hcard">
      <figure className="ds-live ds-live--map">
        {t.route ? (
          <RouteMap from={t.route.from} to={t.route.to} at={t.position} fromName={t.trip.origin} toName={t.trip.destination} />
        ) : (
          <p className="ds-live-empty">The trip&apos;s stops have no map position</p>
        )}
        {t.position?.live ? (
          <span className="ds-pill ds-pill--live"><i aria-hidden="true" />Live</span>
        ) : (
          <span className="ds-pill ds-pill--neutral ds-live-pill">{t.position ? `Last seen ${ago(t.position.at)}` : "No GPS"}</span>
        )}
        <div className="ds-live-tools">
          <LinkIcon href={`/tracking?vehicle=${t.vehicleId}`} label="Open in Live tracking" size="md"><Expand /></LinkIcon>
        </div>
        {t.position && <Dial speed={speed} />}
        <figcaption className="ds-live-read">
          <span>{t.position ? clock(t.position.at) : "—"}</span>
          <b className="ds-num">{t.position ? `${speed} KM/H` : status ?? "No GPS"}</b>
          <span>{t.kmLeft !== null ? `${t.kmLeft} km left` : t.trip.status === "arrived" ? "Reached" : "—"}</span>
        </figcaption>
      </figure>

      <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <header className="ds-card-head">
          <div>
            <p className="ds-eyebrow">Live tracking · {t.registrationNumber}</p>
            <AnimatePresence mode="wait" initial={false}>
              <motion.h2
                key={t.vehicleId}
                className="ds-card-title"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22, ease: EASE }}
              >
                {lane(t.trip.origin, t.trip.destination)}
              </motion.h2>
            </AnimatePresence>
          </div>
          {trucks.length > 1 && (
            <div className="ds-track-select">
              <Select
                id="track-vehicle"
                value={t.vehicleId}
                onChange={(v) => { setVehicleId(v); setBar(null); }}
                placeholder="Choose a truck"
                items={trucks.map((x) => ({
                  value: x.vehicleId,
                  label: x.registrationNumber,
                  note: x.trip.status === "arrived" ? "Unloading" : x.trip.status === "dispatched" ? "Loading" : x.position?.live ? `${x.position.speedKph ?? 0} km/h` : "No live GPS",
                }))}
              />
            </div>
          )}
        </header>

        <div className="ds-track-grid">
          <div style={{ display: "grid", gap: 12 }}>
            <section className="ds-tile">
              <div className="ds-person">
                <span className="ds-avatar ds-avatar--soft" aria-hidden="true">{t.driver ? initials(t.driver.name) : "—"}</span>
                <div>
                  <b>{t.driver ? place(t.driver.name) : "No driver on the trip"}</b>
                  <small>{t.model ?? "Model not recorded"}</small>
                </div>
              </div>
              <div className="ds-prog-head"><span>Driving today</span><b className="ds-num">{t.drivingMinutesToday === null ? "No GPS today" : hm(t.drivingMinutesToday)}</b></div>
              <Ruler value={Math.min(100, ((t.drivingMinutesToday ?? 0) / 600) * 100)} label={t.drivingMinutesToday === null ? "No GPS track today" : `${hm(t.drivingMinutesToday)} of a 10 hour day`} />
              <div className="ds-ruler-scale"><span>0 h</span><span>10 h</span></div>
            </section>
            <section className="ds-tile" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 16 }}>
              <div className="ds-prog-head" style={{ margin: 0 }}>
                <span>Payload</span>
                <b className="ds-num">{t.payload ? `${t.payload.tonnes} T` : "Not recorded"}</b>
              </div>
              {t.payload && payloadPct !== null && (
                <>
                  <div>
                    <p className="ds-big"><CountUp value={payloadPct} duration={0.6} /><small>%</small></p>
                    <p className="ds-label" style={{ marginTop: 8 }}>of {t.payload.capacityTonnes} T capacity</p>
                  </div>
                  <Ticks value={payloadPct} count={18} label={`${t.payload.tonnes} of ${t.payload.capacityTonnes} tonnes`} />
                </>
              )}
            </section>
          </div>

          <section className="ds-tile" style={{ display: "flex", flexDirection: "column" }}>
            {papers && (
              <>
                <div className="ds-prog-head" style={{ marginTop: 0 }}>
                  <span>Papers and service</span>
                  {papersPill ? <Pill tone={papersPill.tone}>{papersPill.text}</Pill> : <Pill tone="neutral">None recorded</Pill>}
                </div>
                {papers.length > 0 && (
                  <Gauges
                    values={Object.fromEntries(papers.map((p) => [p.label, p.pct ?? 0]))}
                    display={Object.fromEntries(papers.map((p) => [p.label, p.daysLeft! < 0 ? "Expired" : `${p.daysLeft} d`]))}
                    low={(_, name) => (papers.find((p) => p.label === name)?.daysLeft ?? 99) <= 30}
                  />
                )}
              </>
            )}
            <div className="ds-prog-head" style={{ marginTop: papers ? 18 : 0 }}>
              <span>{bar !== null ? `Fill ${bar + 1} of ${t.mileage.length}` : t.mileage.length ? `Mileage, last ${t.mileage.length} fills` : "Mileage"}</span>
              <b className="ds-num">{t.litresThisMonth !== null ? `${n0(t.litresThisMonth)} L this month` : ""}</b>
            </div>
            {t.mileage.length > 1 ? (
              <Spark
                values={t.mileage.map((v) => v - floor)}
                label="Kilometres per litre between full tanks"
                onHover={setBar}
                barLabel={(_, i) => `Fill ${i + 1}: ${t.mileage[i]!.toFixed(1)} km per litre`}
              />
            ) : (
              <p className="ds-label">Two full-tank fills with odometer readings are needed.</p>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginTop: "auto", paddingTop: 12 }}>
              <p className="ds-big ds-num">{kmpl !== null ? kmpl.toFixed(1) : "—"}<small>km/L</small></p>
              <Link href={`/trips/view?id=${t.trip.id}`} className="ds-label" style={{ textDecoration: "underline", textUnderlineOffset: 2 }}>{t.trip.code}</Link>
            </div>
          </section>
        </div>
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
                              <Link href={`/trips/view?id=${r.trip.id}`} style={{ textDecoration: "underline", textUnderlineOffset: 2 }}>{r.trip.code}</Link>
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
