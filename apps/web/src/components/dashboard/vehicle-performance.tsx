"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { DashboardFleet, DashboardMoney } from "@vms/contracts";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { NativeSelect } from "@/components/common/field";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { compactINR, type PresetKey, periodLabel, presetRange } from "./dash-utils";
import { DashCard, ExpenseBreakdown, MoneyTrend, SectionState } from "./panels";

const PERIODS: { key: PresetKey; label: string }[] = [
  { key: "30d", label: "Last 30 days" },
  { key: "this_month", label: "This month" },
  { key: "prev_month", label: "Previous month" },
  { key: "this_quarter", label: "This quarter" },
  { key: "fy", label: "Financial year" },
];

/**
 * Vehicle 360 → Performance: the dashboard's figures for one vehicle (same endpoints, so the
 * numbers always agree with the dashboard and the reports).
 */
export function VehiclePerformanceTab({ vehicleId }: { vehicleId: string }) {
  const tenant = useTenantKey();
  const [preset, setPreset] = useState<PresetKey>("30d");
  const range = presetRange(preset, localToday());
  const query = { ...range, vehicleId };
  const money = useQuery({ queryKey: [tenant, "dashboard", "money", query], queryFn: () => api<DashboardMoney>("/dashboard/money", { query }), placeholderData: keepPreviousData });
  const fleet = useQuery({ queryKey: [tenant, "dashboard", "fleet", query], queryFn: () => api<DashboardFleet>("/dashboard/fleet", { query }), placeholderData: keepPreviousData });
  const m = money.data;
  const v = m?.vehicles[0];
  const fuel = fleet.data?.fuel;
  const facts = [
    { label: "Revenue", value: compactINR(m?.totals.revenue) },
    { label: "Expenses", value: compactINR(m?.totals.expenses) },
    { label: "Profit", value: compactINR(m?.totals.profit), note: m?.totals.marginPct !== null && m?.totals.marginPct !== undefined ? `${m.totals.marginPct}% margin` : null },
    { label: "Trips completed", value: v ? String(v.trips) : "—" },
    { label: "Utilization", value: v?.utilizationPct !== null && v?.utilizationPct !== undefined ? `${Math.round(v.utilizationPct)}%` : "—", note: "Days on a trip" },
    { label: "Cost / km", value: v?.costPerKm !== null && v?.costPerKm !== undefined ? `₹${v.costPerKm.toFixed(2)}` : "—", note: v?.costPerKm == null ? "Needs km readings" : null },
    { label: "Diesel", value: fuel ? `${Math.round(fuel.litres).toLocaleString("en-IN")} L` : "—", note: fuel ? `${fuel.fills} fills` : null },
    { label: "Fuel efficiency", value: fuel?.kmPerLitre != null ? `${fuel.kmPerLitre} km/L` : "—", note: fuel?.kmPerLitre == null ? "Needs KM on fills" : null },
  ];
  const dashHref = `/dashboard?range=custom&from=${range.from}&to=${range.to}&vehicle=${vehicleId}`;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Period" className="h-9 w-auto" value={preset} onChange={(e) => setPreset(e.target.value as PresetKey)}>
          {PERIODS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </NativeSelect>
        <span className="text-xs text-muted-foreground">{periodLabel(range.from, range.to)}</span>
        <Link href={dashHref} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          Compare on the dashboard <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>
      <SectionState q={money} what="vehicle performance" height="h-24">
        {() => (
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {facts.map((f) => (
              <div key={f.label} className="rounded-xl border border-border bg-card px-3 py-2">
                <dt className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{f.label}</dt>
                <dd className="text-lg font-semibold tabular-nums">{f.value}</dd>
                {f.note && <dd className="text-xs text-muted-foreground">{f.note}</dd>}
              </div>
            ))}
          </dl>
        )}
      </SectionState>
      <div className="grid gap-3 xl:grid-cols-12">
        <DashCard title="Revenue vs expenses" tier="hero" className="xl:col-span-8">
          <SectionState q={money} what="revenue and expenses" height="h-72">
            {() => m && <MoneyTrend m={m} />}
          </SectionState>
        </DashCard>
        <DashCard title="Where the money went" className="xl:col-span-4">
          <SectionState q={money} what="expenses">
            {() => m && <ExpenseBreakdown m={m} reportHref={(category) => `/reports?report=expense_summary&from=${range.from}&to=${range.to}&vehicleId=${vehicleId}${category ? `&category=${category}` : ""}`} />}
          </SectionState>
        </DashCard>
      </div>
    </div>
  );
}
