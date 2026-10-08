"use client";

import { useQuery } from "@tanstack/react-query";
import type { MaintenanceSummary } from "@vms/contracts";
import { AlertTriangle, CalendarClock, CheckCircle2, CircleDot, Wrench } from "lucide-react";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { SummaryStrip } from "@/components/common/kpi";
import { PageHeader, Panel, Skeleton } from "@/components/common/page";
import { compactMoney } from "@/components/finance/finance-ui";
import { ComponentsPanel, PlansPanel, WorkOrdersPanel } from "@/components/maintenance/maintenance-views";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";

export default function MaintenancePage() {
  const tenant = useTenantKey();
  const summary = useQuery({ queryKey: [tenant, "maintenance", "summary"], queryFn: () => api<MaintenanceSummary>("/maintenance/summary") });
  const s = summary.data;
  const trend = (s?.costTrend ?? []).map((m) => ({ label: new Date(`${m.month}-01T00:00:00`).toLocaleDateString(undefined, { month: "short", year: "2-digit" }), preventive: Number(m.preventive), corrective: Number(m.corrective) }));
  return (
    <>
      <PageHeader title="Maintenance" description="Preventive service by date and distance, repairs, work orders, tyres and batteries." />
      <SummaryStrip
        items={[
          { label: "Overdue", value: s?.plans.overdue ?? "—", icon: AlertTriangle, tone: "red" },
          { label: "Due soon", value: s?.plans.dueSoon ?? "—", icon: CalendarClock, tone: "amber" },
          { label: "Open work orders", value: s ? s.workOrders.open + s.workOrders.inProgress : "—", icon: Wrench, tone: "blue" },
          { label: "Completed this month", value: s?.workOrders.completedThisMonth ?? "—", icon: CheckCircle2, tone: "emerald" },
          { label: "Tyres / batteries to replace", value: s?.componentsToReplace ?? "—", icon: CircleDot, tone: "slate" },
        ]}
      />
      <div className="mb-3 grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <PlansPanel dueOnly title="Service schedule" />
        <Panel title="Maintenance cost" description="Posted per month: services against repairs and tyres">
          {s ? (
            <StackedBarChart
              rows={trend}
              format={compactMoney}
              series={[
                { key: "preventive", label: "Services", slot: 1 },
                { key: "corrective", label: "Repairs & tyres", slot: 2 },
              ]}
              summary="Maintenance spend per month"
              valueLabel="rupees"
            />
          ) : (
            <Skeleton className="h-64" />
          )}
        </Panel>
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        <WorkOrdersPanel />
        <ComponentsPanel />
      </div>
    </>
  );
}
