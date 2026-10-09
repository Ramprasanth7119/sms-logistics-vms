"use client";

import { useQuery } from "@tanstack/react-query";
import type { AnalyticsResponse } from "@vms/contracts";
import { Clock, Gauge, Percent, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { NativeSelect } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { ComplianceCalendarPanel } from "@/components/fleet/compliance-calendar";
import { compactMoney, localDay, SignedMoney } from "@/components/finance/finance-ui";
import { api } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatMoney, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

type Period = "30" | "90" | "180" | "fy";
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const pctText = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);

function range(p: Period): { from: string; to: string } {
  const to = localDay();
  if (p === "fy") {
    const [y, m] = to.split("-").map(Number) as [number, number];
    return { from: `${m >= 4 ? y : y - 1}-04-01`, to };
  }
  return { from: new Date(Date.parse(`${to}T00:00:00Z`) - (Number(p) - 1) * 86_400_000).toISOString().slice(0, 10), to };
}

/** Horizontal bars for a ranking; negative values extend left of the axis. */
function Ranking({ rows, empty }: { rows: { id: string; label: string; sub?: string | null; value: number; href: string; note?: string }[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  const hasNeg = rows.some((r) => r.value < 0);
  return (
    <ul className="grid gap-2 text-sm">
      {rows.map((r) => (
        <li key={r.id} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3">
          <Link href={r.href} className="truncate hover:underline" title={r.sub ?? undefined}>
            {r.label}
          </Link>
          <div className={cn("relative h-2 rounded-full bg-muted", hasNeg && "grid grid-cols-2")}>
            {hasNeg ? (
              <>
                <div className="flex justify-end">{r.value < 0 && <div className="h-2 rounded-l-full bg-status-critical" style={{ width: `${(Math.abs(r.value) / max) * 100}%` }} />}</div>
                <div>{r.value >= 0 && <div className="h-2 rounded-r-full bg-[var(--series-1)]" style={{ width: `${(r.value / max) * 100}%` }} />}</div>
              </>
            ) : (
              <div className="h-2 rounded-full bg-[var(--series-1)]" style={{ width: `${(r.value / max) * 100}%` }} />
            )}
          </div>
          <span className="text-right tabular-nums">
            <SignedMoney value={r.value.toFixed(2)} />
            {r.note && <span className="ml-1 text-xs text-muted-foreground">{r.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Revenue, then each expense category stepping down, then profit. */
function Waterfall({ steps }: { steps: AnalyticsResponse["waterfall"] }) {
  const revenue = Math.max(1, Number(steps[0]?.amount ?? 0));
  const lo = Math.min(0, Number(steps.at(-1)?.amount ?? 0));
  const span = revenue - lo;
  // Each expense step starts where the previous one ended.
  const bars = steps.reduce<{ start: number; end: number; level: number }[]>((acc, s) => {
    const amount = Number(s.amount);
    const level = acc.at(-1)?.level ?? revenue;
    if (s.kind === "revenue") return [...acc, { start: 0, end: amount, level }];
    if (s.kind === "expense") return [...acc, { start: level - amount, end: level, level: level - amount }];
    return [...acc, amount >= 0 ? { start: 0, end: amount, level } : { start: amount, end: 0, level }];
  }, []);
  return (
    <ul className="grid gap-1.5 text-sm" data-testid="profit-waterfall">
      {steps.map((s, i) => {
        const amount = Number(s.amount);
        const { start, end } = bars[i]!;
        const left = ((Math.min(start, end) - lo) / span) * 100;
        const width = Math.max(0.5, (Math.abs(end - start) / span) * 100);
        const tone = s.kind === "revenue" ? "bg-[var(--series-1)]" : s.kind === "expense" ? "bg-[var(--series-2)]" : amount >= 0 ? "bg-status-good" : "bg-status-critical";
        return (
          <li key={s.label} className="grid grid-cols-[minmax(0,10rem)_1fr_6.5rem] items-center gap-3">
            <span className={cn("truncate", s.kind !== "expense" && "font-medium")}>{s.label}</span>
            <div className="relative h-4 rounded bg-muted/50">
              <div className={cn("absolute top-0 h-4 rounded", tone)} style={{ left: `${left}%`, width: `${width}%` }} />
            </div>
            <span className="text-right tabular-nums">{s.kind === "expense" ? `−${formatMoney(s.amount)}` : formatMoney(s.amount)}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Dashboard({ a }: { a: AnalyticsResponse }) {
  const can = useCan();
  const t = a.totals;
  const trend = a.trend.map((m) => ({ label: monthLabel(m.month), revenue: Number(m.revenue), expenses: Number(m.expenses), profit: Number(m.profit), costPerKm: m.costPerKm ?? 0, kmPerLitre: m.kmPerLitre ?? 0, onTime: m.onTimePct ?? 0 }));
  const util = a.utilization.map((u) => ({ label: dayLabel(u.date), pct: u.pct }));
  const anomalies = a.fuelAnomalies.map((w) => ({ label: dayLabel(w.week), drop: w.drop, refill: w.refillWithoutBill, bill: w.billWithoutRefill }));
  const maint = a.maintenance.map((m) => ({ label: monthLabel(m.month), amount: Number(m.amount) }));
  const maxRouteTrips = Math.max(1, ...a.routes.map((r) => r.trips));
  return (
    <>
      <SummaryStrip
        items={[
          { label: "Revenue", value: formatMoney(t.revenue), icon: TrendingUp, tone: "emerald" },
          { label: "Expenses", value: formatMoney(t.expenses), icon: TrendingDown, tone: "violet" },
          { label: "Profit", value: <SignedMoney value={t.profit} />, icon: Wallet, tone: "blue" },
          { label: "Margin", value: pctText(t.marginPct), icon: Percent, tone: "cyan" },
          { label: "On time", value: pctText(t.onTimePct), icon: Clock, tone: "amber" },
          { label: "Utilization", value: pctText(t.utilizationPct), icon: Gauge, tone: "orange" },
        ]}
      />
      <div className="grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Revenue, expenses and profit" description="Posted entries per month">
          {trend.length ? (
            <StackedBarChart
              rows={trend}
              grouped
              format={compactMoney}
              series={[
                { key: "revenue", label: "Revenue", slot: 1 },
                { key: "expenses", label: "Expenses", slot: 2 },
                { key: "profit", label: "Profit", slot: 3 },
              ]}
              summary="Revenue, expenses and profit per month"
              valueLabel="rupees"
            />
          ) : (
            <EmptyState icon={Wallet} title="No posted entries" text="Nothing was posted in this period." />
          )}
        </Panel>
        <Panel title="Profit waterfall" description="From revenue, through each cost, to profit">
          <Waterfall steps={a.waterfall} />
        </Panel>
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-3">
        <Panel title="Vendor profitability" description="Click for the vendor's vehicles">
          <Ranking rows={a.vendors.map((v) => ({ id: v.id, label: v.name, value: Number(v.profit), href: `/reports?report=vehicle_pnl&vendorId=${v.id}&from=${a.from}&to=${a.to}`, note: v.marginPct === null ? undefined : `${v.marginPct.toFixed(0)}%` }))} empty="No vendors." />
        </Panel>
        <Panel title="Most profitable vehicles">
          <Ranking rows={a.vehiclesTop.map((v) => ({ id: v.id, label: formatRegistration(v.name), sub: v.vendorName, value: Number(v.profit), href: `/vehicles/view?id=${v.id}&tab=finance` }))} empty="No vehicles." />
        </Panel>
        <Panel title="Least profitable vehicles">
          <Ranking rows={a.vehiclesBottom.map((v) => ({ id: v.id, label: formatRegistration(v.name), sub: v.vendorName, value: Number(v.profit), href: `/vehicles/view?id=${v.id}&tab=finance` }))} empty="No vehicles." />
        </Panel>
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-3">
        <Panel title="Cost per km" description="All posted expenses ÷ km of completed trips">
          <StackedBarChart rows={trend} format={(v) => `₹${v.toFixed(1)}`} series={[{ key: "costPerKm", label: "₹ per km", slot: 2 }]} summary="Cost per km per month" valueLabel="rupees per km" height={200} />
        </Panel>
        <Panel title="Fuel efficiency" description="km of completed trips per litre filled">
          <StackedBarChart rows={trend} format={(v) => v.toFixed(2)} series={[{ key: "kmPerLitre", label: "km / l", slot: 4 }]} summary="Fuel efficiency per month" valueLabel="km per litre" height={200} />
        </Panel>
        <Panel title="On-time performance" description="Completed trips arriving within 15 min of the expected time">
          <StackedBarChart rows={trend} format={(v) => `${v.toFixed(0)}%`} series={[{ key: "onTime", label: "On time", slot: 3 }]} summary="Share of trips on time per month" valueLabel="percent" height={200} />
        </Panel>
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Fleet utilization" description="Share of active vehicles on a trip each day">
          <StackedBarChart rows={util} format={(v) => `${v.toFixed(0)}%`} series={[{ key: "pct", label: "On a trip", slot: 1 }]} summary="Fleet utilization per day" valueLabel="percent" height={220} />
        </Panel>
        <Panel title="Driver ranking" description="Score: on-time arrivals (60 %) and few speeding or harsh events (40 %)" bodyClassName="p-0">
          <div className="max-h-[300px] overflow-auto">
            <table className="w-full text-sm" data-testid="driver-ranking">
              <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Driver</th>
                  <th className="py-2 pr-3 text-right font-medium">Trips</th>
                  <th className="py-2 pr-3 text-right font-medium">On time</th>
                  <th className="py-2 pr-3 text-right font-medium">Events / 1,000 km</th>
                  <th className="py-2 pr-5 text-right font-medium">Score</th>
                </tr>
              </thead>
              <tbody>
                {a.drivers.map((d) => (
                  <tr key={d.id} className="border-t border-border">
                    <td className="px-5 py-1.5">
                      <Link href={`/drivers/view?id=${d.id}`} className="hover:underline">
                        {d.name}
                      </Link>
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{d.trips}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{pctText(d.onTimePct)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{d.eventsPer1000Km}</td>
                    <td className="py-1.5 pr-5 text-right font-semibold tabular-nums">{d.score}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Route profitability" description="Busiest routes: trips, revenue and margin (trip costs only)" bodyClassName="p-0">
          <div className="max-h-[360px] overflow-auto">
            <table className="w-full text-sm" data-testid="route-matrix">
              <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Route</th>
                  <th className="py-2 pr-3 text-right font-medium">Trips</th>
                  <th className="py-2 pr-3 text-right font-medium">Revenue</th>
                  <th className="py-2 pr-3 text-right font-medium">Profit</th>
                  <th className="py-2 pr-5 text-right font-medium">Margin</th>
                </tr>
              </thead>
              <tbody>
                {a.routes.map((r) => {
                  const m = r.marginPct ?? 0;
                  // Margin as a sequential tint of one hue (stronger = better); losses in red.
                  const tint = m < 0 ? "bg-status-critical/15 text-status-critical" : m >= 75 ? "bg-[var(--series-1)]/30" : m >= 50 ? "bg-[var(--series-1)]/20" : m >= 25 ? "bg-[var(--series-1)]/10" : "";
                  return (
                    <tr key={`${r.from}-${r.to}`} className="border-t border-border">
                      <td className="px-5 py-1.5">
                        {r.from} → {r.to}
                      </td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">
                        <span className="inline-block h-1.5 rounded-full bg-muted-foreground/40 align-middle" style={{ width: `${(r.trips / maxRouteTrips) * 48}px` }} /> {r.trips}
                      </td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{formatMoney(r.revenue)}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">
                        <SignedMoney value={r.profit} />
                      </td>
                      <td className="py-1.5 pr-5 text-right">
                        <span className={cn("rounded px-1.5 py-0.5 tabular-nums", tint)}>{pctText(r.marginPct)}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
        <div className="grid gap-3">
          <Panel title="Fuel anomalies" description="Per week, by kind">
            {anomalies.length ? (
              <StackedBarChart
                rows={anomalies}
                series={[
                  { key: "drop", label: "Sudden drop", slot: 1 },
                  { key: "refill", label: "Refill without bill", slot: 2 },
                  { key: "bill", label: "Bill without refill", slot: 3 },
                ]}
                summary="Fuel anomalies per week"
                valueLabel="anomalies"
                height={180}
              />
            ) : (
              <p className="text-sm text-muted-foreground">No fuel anomalies in this period.</p>
            )}
          </Panel>
          <Panel title="Maintenance cost" description="Services, repairs and tyres per month">
            {maint.length ? (
              <StackedBarChart rows={maint} format={compactMoney} series={[{ key: "amount", label: "Maintenance", slot: 5 }]} summary="Maintenance cost per month" valueLabel="rupees" height={180} />
            ) : (
              <p className="text-sm text-muted-foreground">No maintenance cost in this period.</p>
            )}
          </Panel>
        </div>
      </div>
      {can("document.read") && (
        <div className="mt-3">
          <ComplianceCalendarPanel />
        </div>
      )}
    </>
  );
}

export default function AnalyticsPage() {
  const tenant = useTenantKey();
  const vendors = useVendorOptions();
  const [period, setPeriod] = useState<Period>("90");
  const [vendorId, setVendorId] = useState("");
  const r = range(period);
  const q = useQuery({ queryKey: [tenant, "analytics", r.from, r.to, vendorId], queryFn: () => api<AnalyticsResponse>("/analytics", { query: { ...r, vendorId: vendorId || undefined } }) });
  return (
    <>
      <PageHeader
        title="Fleet & financial analytics"
        description="Profitability, efficiency, utilization and performance. Every figure reconciles with posted transactions; click through to vendors, vehicles and trips."
        actions={
          <>
            {(vendors.data?.length ?? 0) > 1 && (
              <NativeSelect aria-label="Vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="w-40">
                <option value="">All vendors</option>
                {vendors.data!.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </NativeSelect>
            )}
            <NativeSelect aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as Period)} className="w-44">
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="180">Last 6 months</option>
              <option value="fy">This financial year</option>
            </NativeSelect>
          </>
        }
      />
      {q.data ? <Dashboard a={q.data} /> : <Skeleton className="h-[600px] rounded-[var(--radius)]" />}
    </>
  );
}
