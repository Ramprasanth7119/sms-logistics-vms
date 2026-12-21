"use client";

import { useQuery } from "@tanstack/react-query";
import type { AnalyticsResponse } from "@vms/contracts";
import { FileBarChart, Gauge, IndianRupee, Route, TrendingUp } from "lucide-react";
import * as React from "react";
import { QueryError } from "@/components/common/query-error";
import { LinkIcon } from "@/components/dashboard/fleet-overview";
import { Kpi, KpiRow } from "@/components/ds/kpi";
import { Segmented, Select } from "@/components/ds/primitives";
import { localDay } from "@/components/finance/finance-ui";
import { ComplianceCalendarPanel } from "@/components/fleet/compliance-calendar";
import { api } from "@/lib/api/client";
import { SLOW_QUERY } from "@/lib/api/query-client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { DepartureClock } from "./departure-clock";
import { DriverQuadrant } from "./driver-quadrant";
import { Efficiency } from "./efficiency";
import { Card, dayShort, n0, pct, short } from "./kit";
import { LaneMap } from "./lane-map";
import { MoneyRibbon } from "./money-ribbon";
import { ProfitLollipop } from "./profit-lollipop";
import { RupeeGrid } from "./rupee-grid";
import { AnomalyDots, SpendColumns } from "./small-charts";
import { UtilCalendar } from "./util-calendar";

type Period = "30" | "90" | "180" | "fy";

function range(p: Period): { from: string; to: string } {
  const to = localDay();
  if (p === "fy") {
    const [y, m] = to.split("-").map(Number) as [number, number];
    return { from: `${m >= 4 ? y : y - 1}-04-01`, to };
  }
  return { from: new Date(Date.parse(`${to}T00:00:00Z`) - (Number(p) - 1) * 86_400_000).toISOString().slice(0, 10), to };
}

/** The month that is still running when the period ends before its last day: drawn as not final. */
function partialMonth(to: string): string | null {
  const d = new Date(`${to}T00:00:00Z`);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return d.getUTCDate() < last ? to.slice(0, 7) : null;
}

/**
 * Fleet & financial analytics in the design system's bento. The page answers "is the fleet making
 * money, and where does it go?" first (money in and out, every ₹100), then where the trucks run and
 * when, how efficiently, who drives well, which trucks earn, and the leaks (fuel, workshop).
 */
export function AnalyticsScreen() {
  const tenant = useTenantKey();
  const vendors = useVendorOptions();
  const [period, setPeriod] = React.useState<Period>("180");
  const [vendorId, setVendorId] = React.useState("");
  const r = range(period);
  const q = useQuery({
    queryKey: [tenant, "analytics", r.from, r.to, vendorId],
    queryFn: () => api<AnalyticsResponse>("/analytics", { query: { ...r, vendorId: vendorId || undefined } }),
    ...SLOW_QUERY,
  });
  const fleets = vendors.data ?? [];
  const fleetName = vendorId ? fleets.find((v) => v.id === vendorId)?.name : "All fleets";

  return (
    <div className="ds ds-app">
      <section className="ds-dash-head">
        <div>
          <p className="ds-eyebrow">
            {dayShort(r.from)} to {dayShort(r.to)} · {fleetName ?? "Fleet"}
          </p>
          <h1 className="ds-dash-title">Fleet & financial analytics</h1>
          <Finding a={q.data} />
        </div>
        <div className="ds-app-actions">
          <p className="ds-dash-meta">{q.isFetching && q.data ? "Updating…" : " "}</p>
          <div className="ds-row ds-an-head-controls">
            <Segmented
              id="analytics-period"
              label="Period"
              value={period}
              onChange={setPeriod}
              items={[
                { value: "30", label: "30 days" },
                { value: "90", label: "90 days" },
                { value: "180", label: "6 months" },
                { value: "fy", label: "This FY" },
              ]}
            />
            {fleets.length > 1 && (
              <div className="ds-app-fleet">
                <Select
                  id="analytics-fleet"
                  value={vendorId || "all"}
                  onChange={(v) => setVendorId(v === "all" ? "" : v)}
                  placeholder="Fleet"
                  items={[{ value: "all", label: "All fleets" }, ...fleets.map((v) => ({ value: v.id, label: v.name }))]}
                />
              </div>
            )}
            <LinkIcon href="/reports" label="Reports">
              <FileBarChart />
            </LinkIcon>
          </div>
        </div>
      </section>
      {q.isError && !q.data ? <QueryError query={q} what="Analytics" /> : !q.data ? <Loading /> : <Board a={q.data} />}
    </div>
  );
}

/** The one line under the title: the period's result and the cost that takes the most. */
function Finding({ a }: { a: AnalyticsResponse | undefined }) {
  if (!a) return <p className="ds-an-finding"> </p>;
  const revenue = Number(a.totals.revenue);
  const profit = Number(a.totals.profit);
  if (revenue <= 0) return <p className="ds-an-finding">No revenue was posted in this period.</p>;
  const top = a.waterfall.filter((s) => s.kind === "expense").sort((x, y) => Number(y.amount) - Number(x.amount))[0];
  return (
    <p className="ds-an-finding">
      {profit >= 0 ? "Kept" : "Lost"} <strong>{short(Math.abs(profit))}</strong> of {short(revenue)} earned ({pct(a.totals.marginPct)} margin).
      {top && (
        <>
          {" "}
          {top.label} takes <strong>₹{Math.round((Number(top.amount) / revenue) * 100)}</strong> of every ₹100.
        </>
      )}
    </p>
  );
}

function Board({ a }: { a: AnalyticsResponse }) {
  const can = useCan();
  const partial = partialMonth(a.to);
  const money = a.trend.map((m) => ({ month: m.month, revenue: Number(m.revenue), expenses: Number(m.expenses), profit: Number(m.profit) }));
  const maint = new Map(a.maintenance.map((m) => [m.month, Number(m.amount)]));
  const t = a.totals;
  // The fleet under each truck only helps when the trucks come from more than one fleet.
  const mixed = new Set([...a.vehiclesTop, ...a.vehiclesBottom].map((v) => v.vendorName)).size > 1;
  const truck = (v: AnalyticsResponse["vehiclesTop"][number]) => ({ id: v.id, label: formatRegistration(v.name), sub: mixed ? v.vendorName : null, profit: Number(v.profit), marginPct: v.marginPct, href: `/vehicles/view?id=${v.id}&tab=finance` });

  return (
    <>
    <KpiRow label="The period in four figures">
      <Kpi hero label="Revenue" icon={<IndianRupee />} value={short(t.revenue)} note={`Expenses ${short(t.expenses)}`} />
      <Kpi label="Profit" icon={<TrendingUp />} value={short(t.profit)} note={t.marginPct === null ? "No revenue to compare" : `${pct(t.marginPct, 1)} margin`} />
      <Kpi label="Trips completed" icon={<Route />} value={n0(t.trips)} unit="trips" note={`${n0(t.distanceKm)} km run`} />
      <Kpi
        label="Fleet utilisation"
        icon={<Gauge />}
        value={t.utilizationPct === null ? "—" : pct(t.utilizationPct, 0)}
        note={t.onTimePct === null ? "On-time not recorded" : `${pct(t.onTimePct, 0)} delivered on time`}
      />
    </KpiRow>
    <div className="ds-an-grid">
      <Card id="an-money" className="ds-an-span-8" eyebrow="Posted income and expenses, per month" title="Money in, money out">
        {/* The totals sit in the figures row above; this is the chart's key. */}
        <p className="ds-an-kpis ds-an-legend">
          <span><i className="ds-an-key ds-an-key--in" />Revenue</span>
          <span><i className="ds-an-key ds-an-key--out" />Expenses</span>
          <span><i className="ds-an-key ds-an-key--profit" />Profit</span>
        </p>
        {money.length ? <MoneyRibbon months={money} partial={partial} /> : <p className="ds-card-note">Nothing was posted in this period.</p>}
      </Card>

      <Card id="an-rupee" className="ds-an-span-4" eyebrow="Revenue, cost by cost, to profit" title="Where every ₹100 goes">
        <RupeeGrid steps={a.waterfall} />
      </Card>

      <Card id="an-lanes" className="ds-an-span-8" eyebrow={`${a.routes.length} busiest lanes · trip costs only`} title="Lanes and what they keep">
        {a.routes.length ? <LaneMap routes={a.routes} /> : <p className="ds-card-note">No completed trips in this period.</p>}
      </Card>

      <Card id="an-clock" className="ds-an-span-4" eyebrow="Completed trips by start time" title="When trucks leave">
        <DepartureClock departures={a.departures} />
      </Card>

      <Card id="an-eff" className="ds-an-span-6" eyebrow={`${n0(t.trips)} trips · ${n0(t.distanceKm)} km`} title="Running efficiency">
        {a.trend.length ? <Efficiency months={a.trend} partial={partial} /> : <p className="ds-card-note">No months in this period.</p>}
      </Card>

      <Card id="an-util" className="ds-an-span-6" eyebrow="Active trucks on a trip, each day" title="Fleet utilisation">
        <UtilCalendar days={a.utilization} />
      </Card>

      <Card id="an-drivers" className="ds-an-span-7" eyebrow="Drivers with two or more completed trips" title="Who drives well">
        <DriverQuadrant drivers={a.drivers} hrefFor={(id) => `/drivers/view?id=${id}`} />
      </Card>

      <Card id="an-profit" className="ds-an-span-5" eyebrow="Profit after posted costs" title="Which trucks earn">
        <ProfitLollipop
          best={a.vehiclesTop.map(truck)}
          weakest={a.vehiclesBottom.map(truck)}
          fleets={a.vendors.map((v) => ({ id: v.id, label: v.name, profit: Number(v.profit), marginPct: v.marginPct, href: `/reports?report=vehicle_pnl&vendorId=${v.id}&from=${a.from}&to=${a.to}` }))}
        />
      </Card>

      <Card id="an-fuel" className="ds-an-span-6" eyebrow="Sensor against bills" title="Fuel anomalies">
        <AnomalyDots weeks={a.fuelAnomalies} from={a.from} to={a.to} />
      </Card>

      <Card id="an-workshop" className="ds-an-span-6" eyebrow="Services, repairs and tyres" title="Workshop spend">
        <SpendColumns months={a.trend.map((m) => ({ month: m.month, amount: maint.get(m.month) ?? 0 }))} partial={partial} />
      </Card>

      {can("document.read") && (
        <div className="ds-an-span-12">
          <ComplianceCalendarPanel />
        </div>
      )}
    </div>
    </>
  );
}

function Loading() {
  return (
    <div className="ds-an-grid" aria-busy="true" aria-label="Loading analytics">
      {[8, 4, 8, 4, 6, 6].map((span, i) => (
        <div key={i} className={`ds-card ds-an-span-${span}`}>
          <span className="ds-skel" style={{ width: 140, height: 14 }} />
          <span className="ds-skel" style={{ width: 220, height: 26, marginTop: 12 }} />
          <span className="ds-skel" style={{ height: i < 2 ? 300 : 260, marginTop: 26 }} />
        </div>
      ))}
    </div>
  );
}
