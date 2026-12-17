"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { DashboardFleet, DashboardMoney, OperationsOverview } from "@vms/contracts";
import { ClipboardList, Receipt } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { NativeSelect } from "@/components/common/field";
import { PageHeader } from "@/components/common/page";
import { change, compactINR, periodLabel } from "@/components/dashboard/dash-utils";
import { FilterBar, useDashboardFilters } from "@/components/dashboard/filters";
import {
  Activity,
  Attention,
  DashCard,
  ExpenseBreakdown,
  FleetStatus,
  FuelPanel,
  HealthPanel,
  type Kpi,
  KpiStrip,
  MoneyTrend,
  Ranking,
  SectionState,
  TollPanel,
  TripOperations,
  VehiclePerformance,
} from "@/components/dashboard/panels";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { SLOW_QUERY } from "@/lib/api/query-client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";
import { usePersistentState } from "@/lib/persist";
import { QueryError } from "@/components/common/query-error";

/**
 * Detailed figures (the dashboard before the Fleet overview, kept at /dashboard/details): money, fleet use, trips, vehicles, fuel and health at a glance,
 * every figure linking to the page that holds the detail. Three independent sources, so one
 * failing section never blanks the rest:
 *   /dashboard/operations  live board status and what needs attention (the whole fleet, now)
 *   /dashboard/money       revenue, expenses, vehicles (finance access; follows every filter)
 *   /dashboard/fleet       utilization, trips, fuel, maintenance, documents, activity
 */
export default function DashboardPage() {
  return (
    <Suspense>
      <Dashboard />
    </Suspense>
  );
}

function Dashboard() {
  const tenant = useTenantKey();
  const can = useCan();
  const vendors = useVendorOptions();
  const mrfId = vendors.data?.find((v) => v.code === "MRF")?.id;
  // Shared with the daily board: the MRF fleet unless someone picks another.
  const [fleet, setFleet] = usePersistentState<string>("board.fleet", "default");
  const vendorId = fleet === "default" ? (mrfId ?? "") : fleet;
  const fleetName = vendorId ? (vendors.data?.find((v) => v.id === vendorId)?.name ?? "Fleet") : "";
  const ready = fleet !== "default" || !vendors.isLoading;
  const { filters, set, clear } = useDashboardFilters();

  const ops = can("trip.read") && can("vehicle.read");
  const finance = can("finance.read");
  const query = {
    from: filters.from,
    to: filters.to,
    ...(vendorId ? { vendorId } : {}),
    ...(filters.vehicleId ? { vehicleId: filters.vehicleId } : {}),
    ...(filters.driverId ? { driverId: filters.driverId } : {}),
    ...(filters.route ? { route: filters.route } : {}),
    ...(filters.category ? { category: filters.category } : {}),
  };
  const overview = useQuery({
    queryKey: [tenant, "board", "overview", vendorId],
    queryFn: () => api<OperationsOverview>("/dashboard/operations", { query: vendorId ? { vendorId } : {} }),
    enabled: ops && ready,
    refetchInterval: 60_000,
  });
  // Filter changes keep the previous figures on screen until the new ones arrive (no flashing).
  const money = useQuery({
    queryKey: [tenant, "dashboard", "money", query],
    queryFn: () => api<DashboardMoney>("/dashboard/money", { query }),
    enabled: finance && ready,
    placeholderData: keepPreviousData,
    ...SLOW_QUERY,
  });
  const fleetQ = useQuery({
    queryKey: [tenant, "dashboard", "fleet", query],
    queryFn: () => api<DashboardFleet>("/dashboard/fleet", { query }),
    enabled: ops && ready,
    placeholderData: keepPreviousData,
    ...SLOW_QUERY,
  });
  // A figure that failed is shown as missing, never as zero: say so once, with Try again.
  const failed = finance && money.isError && !money.data ? money : ops && fleetQ.isError && !fleetQ.data ? fleetQ : null;

  const m = money.data;
  const f = fleetQ.data;
  const o = overview.data;
  const narrowed = !!(filters.vehicleId || filters.driverId || filters.route);
  const reportQs = (extra: Record<string, string | undefined> = {}) =>
    new URLSearchParams(
      Object.entries({ from: filters.from, to: filters.to, vendorId: vendorId || undefined, vehicleId: filters.vehicleId || undefined, ...extra }).filter(([, v]) => v) as [string, string][],
    ).toString();
  const report = (key: string, extra?: Record<string, string | undefined>) => `/reports?report=${key}&${reportQs(extra)}`;

  const p = m?.previousTotals ?? null;
  const active = f ? f.trips.buckets.in_transit + f.trips.buckets.waiting_unloading + f.trips.buckets.waiting_loading : null;
  const kpis: Kpi[] = [
    ...(finance
      ? ([
          { key: "revenue", label: "Revenue", value: m?.totals.revenue ?? null, format: compactINR, delta: change(m?.totals.revenue, p?.revenue), good: "up", href: report("income_summary") },
          { key: "expenses", label: "Expenses", value: m?.totals.expenses ?? null, format: compactINR, delta: change(m?.totals.expenses, p?.expenses), good: "down", href: report("expense_summary", { category: filters.category || undefined }) },
          {
            key: "profit",
            label: "Net profit",
            value: m?.totals.profit ?? null,
            format: compactINR,
            delta: change(m?.totals.profit, p?.profit),
            good: "up",
            href: report("vehicle_pnl"),
            note: m?.totals.marginPct !== null && m?.totals.marginPct !== undefined ? `${m.totals.marginPct}% margin` : undefined,
          },
          {
            key: "cpk",
            label: "Cost / km",
            value: m?.totals.costPerKm ?? null,
            format: (n: number) => `₹${n.toFixed(2)}`,
            delta: change(m?.totals.costPerKm, p?.costPerKm),
            good: "down",
            href: report("trip_history"),
            missing: "Needs km readings",
            note: m && m.totals.costPerKm === null ? "Add trip km or odometer readings" : undefined,
          },
        ] satisfies Kpi[])
      : []),
    {
      key: "util",
      label: "Fleet utilization",
      value: f?.utilization.avgPct ?? null,
      format: (n: number) => `${Math.round(n)}%`,
      delta: change(f?.utilization.avgPct, f?.utilization.previousAvgPct),
      good: "up",
      href: "/board",
      note: "Average share of vehicles on a trip",
    },
    {
      key: "active",
      label: "Active trips",
      value: active,
      format: (n: number) => String(Math.round(n)),
      delta: null,
      good: "up",
      href: "/board?status=in_transit",
      note: f ? `${f.trips.buckets.in_transit} in transit · ${f.trips.buckets.waiting_loading + f.trips.buckets.waiting_unloading} at a plant` : undefined,
    },
  ];
  const vehicleCount = f?.vehicles ?? o?.board.total;
  const todayLabel = new Date(`${localToday()}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const fleetSelect = (vendors.data?.length ?? 0) > 1 && ops && (
    <NativeSelect aria-label="Fleet" className="h-10 w-auto min-w-40 rounded-full text-sm" value={vendorId} onChange={(e) => setFleet(e.target.value)}>
      <option value="">All fleets</option>
      {vendors.data?.map((v) => (
        <option key={v.id} value={v.id}>
          {v.name}
        </option>
      ))}
    </NativeSelect>
  );

  return (
    <>
      <PageHeader
        eyebrow={[todayLabel, vehicleCount !== undefined ? `${vehicleCount} vehicles` : null].filter(Boolean).join(" · ")}
        title={<span className="block text-[32px] leading-[1.05] font-normal tracking-[-0.015em] sm:text-[40px]">{`${fleetName ? `${fleetName} ` : ""}detailed figures`}</span>}
        description={`${periodLabel(filters.from, filters.to)} · operations and money at a glance`}
        actions={
          <Button variant="outline" nativeButton={false} render={<Link href="/dashboard" />}>
            <ClipboardList aria-hidden /> Fleet overview
          </Button>
        }
      />
      <FilterBar filters={filters} set={set} clear={clear} vendorId={vendorId} routes={m?.routes ?? []} categories={m?.categories ?? []} leading={fleetSelect || undefined} />

      {failed && (
        <div className="mb-3">
          <QueryError query={failed} what="Dashboard figures" />
        </div>
      )}

      <div className="grid grid-flow-row-dense grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2 xl:grid-cols-12">
        {finance && (
          <DashCard
            title="Revenue vs expenses"
            subtitle={m && m.previousTotals ? `Previous period ${periodLabel(m.previous.from, m.previous.to)}: ${compactINR(m.previousTotals.revenue)} revenue` : "Posted income and expenses"}
           
            className="order-2 md:col-span-2 xl:order-none xl:col-span-8"
          >
            <SectionState q={money} what="revenue and expenses" height="h-72">
              {() => m && <MoneyTrend m={m} />}
            </SectionState>
          </DashCard>
        )}
        {ops && (
          <DashCard title="Fleet status" scope={narrowed ? "Live · whole fleet, not filtered" : "Live"} className="order-1 xl:order-none xl:col-span-4">
            <SectionState q={overview} what="fleet status" height="h-72">
              {() => o && <FleetStatus o={o} fleet={f} />}
            </SectionState>
          </DashCard>
        )}
        {(finance || ops) && <KpiStrip items={kpis} loading={(finance && money.isLoading) || (ops && fleetQ.isLoading && !f)} className="order-0 md:col-span-2 xl:order-none xl:col-span-12" />}
        {finance && (
          <DashCard title="Vehicle performance" subtitle="Hover a vehicle for its scorecard; click to open Vehicle 360." className="order-4 md:col-span-2 xl:order-none xl:col-span-8">
            <SectionState q={money} what="vehicle performance" height="h-80">
              {() => m && <VehiclePerformance m={m} />}
            </SectionState>
          </DashCard>
        )}
        {ops && (
          <DashCard title="Trip operations" className="order-3 xl:order-none xl:col-span-4">
            <SectionState q={fleetQ} what="trips" height="h-80">
              {() => f && <TripOperations f={f} />}
            </SectionState>
          </DashCard>
        )}
        {finance && (
          <DashCard title="Expense breakdown" subtitle={filters.category ? "Filtered to one category" : "Where the money went"} className="order-6 xl:order-none xl:col-span-4">
            <SectionState q={money} what="expenses">
              {() => m && <ExpenseBreakdown m={m} reportHref={(category) => report("expense_summary", { category })} />}
            </SectionState>
          </DashCard>
        )}
        {ops && f?.fuel !== null && (
          <DashCard title="Fuel" subtitle="Diesel fills in the period" className="order-7 xl:order-none xl:col-span-4">
            <SectionState q={fleetQ} what="fuel">
              {() => f?.fuel && <FuelPanel fuel={f.fuel} from={f.from} to={f.to} />}
            </SectionState>
          </DashCard>
        )}
        {ops && (f?.maintenance || f?.documents || fleetQ.isLoading) && (
          <DashCard title="Maintenance & compliance" scope="Current" className="order-8 xl:order-none xl:col-span-4">
            <SectionState q={fleetQ} what="maintenance and documents">
              {() => f && <HealthPanel f={f} />}
            </SectionState>
          </DashCard>
        )}
        {ops && (
          <DashCard title="Needs attention" scope="Live" className="order-5 xl:order-none xl:col-span-5">
            <SectionState q={overview} what="attention items" height="h-40">
              {() => o && <Attention o={o} />}
            </SectionState>
          </DashCard>
        )}
        {ops && (
          <DashCard title="Recent activity" className={m?.toll ? "order-9 xl:order-none xl:col-span-4" : "order-9 xl:order-none xl:col-span-7"}>
            <SectionState q={fleetQ} what="recent activity" height="h-40">
              {() => f && <Activity f={f} />}
            </SectionState>
          </DashCard>
        )}
        {m?.toll && (
          <DashCard title="Toll" subtitle={`${m.toll.entries} toll entries in the period`} className="order-9 xl:order-none xl:col-span-3">
            <TollPanel toll={m.toll} />
          </DashCard>
        )}
        {finance && (
          <DashCard title="Vehicle ranking" subtitle="Trips, money and use per vehicle in the period" className="order-10 md:col-span-2 xl:order-none xl:col-span-12">
            <SectionState q={money} what="the vehicle ranking" height="h-64">
              {() => m && <Ranking m={m} />}
            </SectionState>
          </DashCard>
        )}
      </div>
      {!finance && !ops && (
        <div className="vms-card p-6 text-sm text-ink-3">
          <Receipt className="mb-2 size-5" aria-hidden />
          Your role does not include fleet or finance figures. Use the menu to open the pages you work with.
        </div>
      )}
    </>
  );
}
