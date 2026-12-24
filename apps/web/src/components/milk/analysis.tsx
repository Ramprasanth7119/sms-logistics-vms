"use client";

import { Clock, Fuel, IndianRupee, Percent, Route as RouteIcon, Snowflake, TrendingDown, TrendingUp, UsersRound, Wallet } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { TrendLineChart } from "@/components/charts/line-chart";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import type { FleetView } from "@/lib/milk/engine";
import { DAY_MS } from "@/lib/milk/generate";
import { type ProfitLine, routeProfit, sumLines, vehicleProfit } from "@/lib/milk/profit";
import { demoStatement, reconcile, reconSummary } from "@/lib/milk/reconciliation";
import { DEFAULT_RATES } from "@/lib/milk/settings";
import type { Vehicle } from "@/lib/milk/types";
import { CLIENT_NAME, inr, nf, Pill, TD, TDR, TH, THR } from "./milk-ui";

const HIGH_EMPTY = 45;
/** Rupees in crore or lakh for the figure tiles, so the large totals fit on a phone. */
export const inrShort = (n: number) => {
  const a = Math.abs(n);
  if (a < 100_000) return inr(n);
  const [v, unit] = a >= 10_000_000 ? [a / 10_000_000, "Cr"] : [a / 100_000, "L"];
  return `${n < 0 ? "−" : ""}₹${v.toFixed(2)} ${unit}`;
};
const link = "text-[0.8125rem] font-medium whitespace-nowrap underline underline-offset-2";

function MarginTable({ first, lines }: { first: string; lines: ProfitLine[] }) {
  return (
    <DataTable
      head={
        <>
          <th className={TH}>{first}</th>
          <th className={THR}>Trips</th>
          <th className={THR}>Income</th>
          <th className={THR}>Cost</th>
          <th className={THR}>Margin</th>
          <th className={THR}>Margin %</th>
        </>
      }
    >
      {lines.map((l) => (
        <tr key={l.id}>
          <td className={`${TD} font-medium`}>{l.label}</td>
          <td className={TDR}>{l.trips}</td>
          <td className={TDR}>{inr(l.revenue)}</td>
          <td className={TDR}>{inr(l.totalCost)}</td>
          <td className={TDR}>
            <Pill tone={l.margin < 0 ? "tone-critical" : "tone-good"}>{inr(l.margin)}</Pill>
          </td>
          <td className={TDR}>{l.marginPct}%</td>
        </tr>
      ))}
    </DataTable>
  );
}

/**
 * The admin's one Milk page (owner, 2026-12-24): the Milk desk runs Milk day to day, and the admin
 * only looks at how it is doing, as with the operations team. Income, cost and margin, the margin
 * by client, route and vehicle, a few running figures and the bill check result. Read only.
 */
export function MilkAnalysis({ view }: { view: FleetView }) {
  const [days, setDays] = useState<"30" | "7">("30");
  const rates = DEFAULT_RATES;

  const money = useMemo(() => {
    const n = Number(days);
    const w = { fromMs: view.nowMs - n * DAY_MS, toMs: view.nowMs };
    const lines = new Map(view.vehicles.map((v) => [v.id, vehicleProfit(v, view.trips, view.ds.fuel, view.ds.maintenance, w, rates, {})]));
    const byRoute = new Map<string, Vehicle[]>();
    for (const v of view.vehicles) {
      const counts = new Map<string, number>();
      for (const t of view.ds.trips) if (t.vehicleId === v.id) counts.set(t.routeId, (counts.get(t.routeId) ?? 0) + 1);
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (top) byRoute.set(top, [...(byRoute.get(top) ?? []), v]);
    }
    const byMargin = (a: ProfitLine, b: ProfitLine) => a.margin - b.margin;
    // Margin per day: the same figures, one day at a time.
    const trend = Array.from({ length: n }, (_, i) => {
      const from = view.today0 - (n - 1 - i) * DAY_MS;
      const day = { fromMs: from, toMs: Math.min(from + DAY_MS - 1, view.nowMs) };
      const t = sumLines("d", "", view.vehicles.map((v) => vehicleProfit(v, view.trips, view.ds.fuel, view.ds.maintenance, day, rates, {})));
      const label = new Date(from).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
      return { label, income: Math.round(t.revenue), cost: Math.round(t.totalCost), margin: Math.round(t.margin) };
    });
    const vehicles = [...lines.values()].sort(byMargin);
    return {
      total: sumLines("all", "All Milk", [...lines.values()]),
      clients: view.ds.clients.map((c) => sumLines(c.id, CLIENT_NAME[c.id] ?? c.id, view.vehicles.filter((v) => v.clientId === c.id).map((v) => lines.get(v.id)!))).sort(byMargin),
      routes: routeProfit(view.ds.routes, lines, byRoute).filter((l) => l.trips > 0).sort(byMargin).slice(0, 5),
      vehicles: vehicles.slice(0, 5),
      losses: vehicles.filter((l) => l.margin < 0).length,
      trend,
    };
  }, [view, days, rates]);

  const running = useMemo(() => {
    const from = view.nowMs - Number(days) * DAY_MS;
    const arrived = view.trips.filter((t) => t.actualArrival && Date.parse(t.actualArrival) >= from);
    const onTime = arrived.length ? Math.round((arrived.filter((t) => t.delayMinutes < view.settings.delayThresholdMin).length / arrived.length) * 100) : 0;
    const incidents = view.tempIncidents.filter((i) => i.isIncident && Date.parse(i.start) >= from).length;
    const stats = [...view.fuelStats30.values()].filter((s) => s.kmpl != null);
    const kmpl = stats.length ? stats.reduce((s, x) => s + (x.kmpl ?? 0), 0) / stats.length : null;
    const scores = view.driverScores;
    const score = scores.length ? Math.round(scores.reduce((s, d) => s + d.score, 0) / scores.length) : null;
    return { trips: arrived.length, onTime, incidents, kmpl, score, docs: view.docs.filter((d) => d.status !== "valid").length };
  }, [view, days]);

  const bill = useMemo(() => {
    const tankers = view.vehicles.filter((v) => v.clientId === "shreeja");
    const trips = view.trips.filter((t) => t.clientId === "shreeja" && t.actualReturn && Date.parse(t.actualReturn) >= view.windows.last30.fromMs);
    const lines = reconcile(demoStatement(trips, tankers), trips, tankers, { tolerancePct: rates.reconTolerancePct, toleranceKm: rates.reconToleranceKm, dateWindowDays: rates.reconDateWindowDays });
    return reconSummary(lines);
  }, [view, rates]);

  const t = money.total;
  const billIssues = bill.total - bill.matched;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <FilterChips
          label="Days"
          value={days}
          onChange={setDays}
          options={[
            { value: "30", label: "Last 30 days" },
            { value: "7", label: "Last 7 days" },
          ]}
        />
        <span className="ml-auto flex flex-wrap gap-x-4 gap-y-1">
          <Link href="/milk/profitability" className={link}>
            Full profit details
          </Link>
          <Link href="/milk/reconciliation" className={link}>
            Bill check
          </Link>
        </span>
      </div>
      <p className="rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem] text-ink-2">
        <b className="font-semibold">For viewing only.</b> The Milk desk runs the Milk work; this page shows how it is doing. Income uses ₹{rates.assumedRateAcPerKm} per loaded km for A/C containers and ₹{rates.assumedRateTankerPerKm} for tankers until real freight figures are loaded. Driver and toll costs are assumed.
      </p>
      <SummaryStrip
        items={[
          { label: "Income", value: inrShort(t.revenue), icon: IndianRupee, tone: "brand" },
          { label: "Operating cost", value: inrShort(t.totalCost), icon: Wallet, tone: "info" },
          { label: "Margin", value: inrShort(t.margin), icon: t.margin < 0 ? TrendingDown : TrendingUp, tone: t.margin < 0 ? "bad" : "good" },
          { label: "Margin %", value: `${t.marginPct}%`, icon: Percent, tone: t.marginPct < 10 ? "warn" : "good" },
          { label: "Cost per km", value: `₹${t.costPerKm.toFixed(2)}`, icon: RouteIcon, tone: "info" },
          { label: "Vehicles at a loss", value: money.losses, icon: TrendingDown, tone: money.losses ? "bad" : "good" },
        ]}
      />
      <Panel title="Income, cost and margin per day" description={`Last ${days} days.`}>
        <TrendLineChart
          rows={money.trend}
          series={[
            { key: "income", label: "Income", slot: 1 },
            { key: "cost", label: "Cost", slot: 2 },
            { key: "margin", label: "Margin", slot: 3 },
          ]}
          summary={`Milk income, operating cost and margin per day over the last ${days} days`}
          height={240}
          format={inr}
        />
      </Panel>
      <Panel title="Margin by client" description="Lowest margin first." bodyClassName="p-0">
        <MarginTable first="Client" lines={money.clients} />
      </Panel>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-2">
        <Panel title="Lowest margin routes" description="Five routes. Each vehicle is counted on its most frequent route." bodyClassName="p-0">
          <MarginTable first="Route" lines={money.routes} />
        </Panel>
        <Panel title="Lowest margin vehicles" description="Five vehicles. Tankers come back empty, so they can show a loss." bodyClassName="p-0">
          <MarginTable first="Vehicle" lines={money.vehicles} />
        </Panel>
      </div>
      <Panel title="How the Milk work is running" description={`Last ${days} days, from the Milk desk's pages.`}>
        <SummaryStrip
          items={[
            { label: "Trips completed", value: nf(running.trips), icon: RouteIcon, tone: "brand" },
            { label: "On time", value: `${running.onTime}%`, icon: Clock, tone: running.onTime < 85 ? "warn" : "good" },
            { label: "Cold chain incidents", value: running.incidents, icon: Snowflake, tone: running.incidents ? "bad" : "good" },
            { label: "Average mileage", value: running.kmpl == null ? "–" : `${running.kmpl.toFixed(1)} km/l`, icon: Fuel, tone: "info" },
            { label: "Average driver score", value: running.score ?? "–", icon: UsersRound, tone: running.score != null && running.score < 62 ? "warn" : "info" },
            { label: "Empty running", value: `${t.emptyPct}%`, icon: RouteIcon, tone: t.emptyPct > HIGH_EMPTY ? "warn" : "info" },
          ]}
        />
        {running.docs > 0 && <p className="mt-3 text-[0.8125rem] text-ink-2">{running.docs} vehicle documents are expired or due soon. The Milk desk follows them up.</p>}
      </Panel>
      <Panel
        title="Shreeja bill check"
        description="Last 30 days, on the sample statement: Shreeja's billed km against GPS km."
        actions={
          <Link href="/milk/reconciliation" className={link}>
            Open bill check
          </Link>
        }
      >
        <p className="text-sm">
          <b className="num font-semibold">{bill.matched}</b> of <b className="num font-semibold">{bill.total}</b> lines match.{" "}
          {billIssues > 0 ? (
            <>
              <b className="num font-semibold">{billIssues}</b> need a look: {bill.over} over-billed ({nf(bill.overKm)} km), {bill.under} under-billed, {bill.duplicate} billed twice, {bill.missing} not billed, {bill.noGps} without a GPS trip.
            </>
          ) : (
            "Nothing needs a look."
          )}
        </p>
      </Panel>
      <p className="text-[0.8125rem] text-ink-3">
        Also for the admin:{" "}
        <Link href="/milk/roles" className={link}>
          Role preview
        </Link>{" "}
        ·{" "}
        <Link href="/milk/roadmap" className={link}>
          Roadmap
        </Link>
      </p>
    </div>
  );
}
