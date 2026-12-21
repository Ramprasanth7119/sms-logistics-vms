"use client";

import { useQuery } from "@tanstack/react-query";
import { VEHICLE_TYPE_LABELS, type VehicleDetail } from "@vms/contracts";
import { ArrowLeft, BarChart3, Bell, FileText, Fuel, Gauge, IndianRupee, MapPinned, MoreHorizontal, Pencil, Printer, Radio, Route, Truck, UserRound, Wrench } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { StatusPill, VEHICLE_STATUS } from "@/components/common/status";
import { VehicleFinancePanel } from "@/components/finance/finance-ui";
import { VehicleAlertsPanel } from "@/components/alerts/vehicle-alerts";
import { VehicleMaintenancePanel } from "@/components/maintenance/maintenance-views";
import { DocumentsPanel } from "@/components/fleet/documents-panel";
import { VehiclePerformanceTab } from "@/components/dashboard/vehicle-performance";
import { AssignDriverDialog, LifecycleDialog } from "@/components/fleet/vehicle-dialogs";
import { VehicleForm } from "@/components/fleet/vehicle-form";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, ApiError } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDateTime, formatKm, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { UnderlineTabs } from "@/components/common/tabs";
import { DevicesTab, DriverTab, FuelLevelValue, FuelTab, LocationValue, Overview, TodayStatus, TripsTab, VehicleDocsBadge } from "@/components/fleet/vehicle-360-tabs";

type Tab = "overview" | "driver" | "documents" | "devices" | "trips" | "fuel" | "finance" | "maintenance" | "performance" | "alerts";

// Overview carries "right now", this month and the recent history; the rest go one level deeper.
const TABS: { key: Tab; label: string; icon: typeof Truck; phase?: number; permission?: string }[] = [
  { key: "overview", label: "Overview", icon: Truck },
  { key: "driver", label: "Drivers & assignments", icon: UserRound },
  { key: "trips", label: "Trips", icon: Route },
  { key: "fuel", label: "Fuel", icon: Fuel },
  { key: "finance", label: "Expenses & revenue", icon: IndianRupee },
  { key: "maintenance", label: "Maintenance", icon: Wrench },
  { key: "documents", label: "Documents & compliance", icon: FileText },
  { key: "performance", label: "Performance", icon: BarChart3, permission: "finance.read" },
  { key: "devices", label: "GPS & devices", icon: Radio },
  { key: "alerts", label: "Alerts", icon: Bell },
];

function Vehicle360() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const tenant = useTenantKey();
  const can = useCan();
  const tz = useSession((s) => s.me?.tenant?.timezone);
  const [tab, setTabState] = useState<Tab>(() => (TABS.some((t) => t.key === params.get("tab") && !t.phase) ? (params.get("tab") as Tab) : "overview"));
  // The tab goes in the URL (replacing the entry), so a reload or a shared link opens the same tab.
  const setTab = (next: Tab) => {
    setTabState(next);
    const url = new URL(window.location.href);
    if (next === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", url);
  };
  // Quick actions from the fleet list arrive as ?action=edit|assign|load; read once, then drop it from the URL.
  const [action] = useState(() => params.get("action"));
  const [editing, setEditing] = useState(action === "edit");
  const [assigning, setAssigning] = useState(action === "assign");
  useEffect(() => {
    if (!action) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("action");
    window.history.replaceState(window.history.state, "", url);
  }, [action]);
  const [lifecycle, setLifecycle] = useState<"active" | "inactive" | "archived" | null>(null);
  const q = useQuery({ queryKey: [tenant, "vehicle", id], queryFn: () => api<VehicleDetail>(`/vehicles/${id}`), enabled: !!id });

  if (!id || (q.error instanceof ApiError && q.error.status === 404)) {
    return (
      <div className="vms-card">
        <EmptyState icon={Truck} title="Vehicle not found" text="It may have been removed, or it belongs to a vendor you cannot see." action={<Button nativeButton={false} render={<Link href="/vehicles" />}>Back to fleet</Button>} />
      </div>
    );
  }
  if (q.isLoading || !q.data) return <Skeleton className="h-96" />;
  const v = q.data;
  const status = VEHICLE_STATUS[v.displayStatus]!;

  return (
    <>
      <div className="no-print mb-4">
        <Link href="/vehicles" className="inline-flex items-center gap-1 text-sm text-ink-3 hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Fleet
        </Link>
      </div>

      <section className="vms-card mb-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-start gap-4">
          <span className={cn("grid size-14 place-items-center rounded-full", status.cls)}>
            <Truck className="size-6" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl leading-[1.15] font-medium tracking-[-0.01em] sm:text-[1.75rem]">{formatRegistration(v.registrationNumber)}</h1>
            <p className="mt-1 text-sm text-ink-3">
              {[v.make, v.model].filter(Boolean).join(" ") || VEHICLE_TYPE_LABELS[v.vehicleType]} · {v.vendor.name}
              {v.branch ? ` · ${v.branch.name}` : ""}
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <StatusPill styles={VEHICLE_STATUS} value={v.displayStatus} />
              <VehicleDocsBadge v={v} />
            </div>
          </div>
          <div className="no-print flex gap-2">
            {can("vehicle.update") && (
              <Button variant="outline" onClick={() => setEditing(true)}>
                <Pencil aria-hidden /> Edit
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label="More actions" />}>
                <MoreHorizontal aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {can("vehicle.assign") && v.lifecycleStatus === "active" && (
                  <DropdownMenuItem onClick={() => setAssigning(true)}>
                    <UserRound aria-hidden /> {v.driver ? "Change driver" : "Assign driver"}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => window.print()}>
                  <Printer aria-hidden /> Print vehicle report
                </DropdownMenuItem>
                {can("vehicle.delete") && (
                  <>
                    <DropdownMenuSeparator />
                    {v.lifecycleStatus === "active" ? (
                      <>
                        <DropdownMenuItem onClick={() => setLifecycle("inactive")}>Deactivate</DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => setLifecycle("archived")}>
                          Archive
                        </DropdownMenuItem>
                      </>
                    ) : (
                      <DropdownMenuItem onClick={() => setLifecycle("active")}>Reactivate</DropdownMenuItem>
                    )}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { icon: UserRound, label: "Default driver", value: v.driver?.name ?? "Unassigned" },
            { icon: Gauge, label: "Odometer", value: formatKm(v.odometerKm) },
            { icon: MapPinned, label: v.gpsDevice ? "Location" : "Last place", value: <LocationValue v={v} /> },
            v.fuelSensor ? { icon: Fuel, label: "Fuel level", value: <FuelLevelValue v={v} /> } : { icon: Route, label: "Today", value: <TodayStatus v={v} /> },
          ].map((m) => (
            <div key={m.label} className="vms-tile px-4 py-3.5">
              <dt className="flex items-center gap-1.5 text-[0.8125rem] text-ink-3">
                <m.icon className="size-3.5" aria-hidden /> {m.label}
              </dt>
              <dd className="mt-1.5 truncate text-base font-semibold">{m.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <UnderlineTabs
        label="Vehicle sections"
        panelId="vehicle-panel"
        scroll
        className="no-print"
        tabs={TABS.filter((t) => !t.permission || can(t.permission as never)).map((t) => ({
          key: t.key,
          label: t.label,
          icon: t.icon,
          disabled: !!t.phase,
          title: t.phase ? `Arrives in Phase ${t.phase}` : undefined,
          extra: t.phase && <span className="rounded-full bg-surface-sunken px-2 text-xs">P{t.phase}</span>,
        }))}
        value={tab}
        onChange={setTab}
      />

      <div role="tabpanel" id="vehicle-panel" aria-labelledby={`vehicle-panel-tab-${tab}`}>
        {tab === "overview" && <Overview v={v} startLoad={action === "load"} />}
        {tab === "driver" && <DriverTab v={v} canAssign={can("vehicle.assign")} onAssign={() => setAssigning(true)} />}
        {tab === "documents" && (
          <Panel title="Documents & compliance" description="Upload, replace or download RC, insurance, PUC, fitness and permits. Missing required documents and renewal history are listed here.">
            <DocumentsPanel ownerType="vehicle" ownerId={v.id} canManage={can("document.manage")} />
          </Panel>
        )}
        {tab === "devices" && <DevicesTab v={v} canManage={can("device.manage")} />}
        {tab === "trips" && <TripsTab v={v} />}
        {tab === "fuel" && <FuelTab v={v} />}
        {tab === "finance" && <VehicleFinancePanel vehicle={{ id: v.id, vendorId: v.vendor.id }} />}
        {tab === "maintenance" && <VehicleMaintenancePanel vehicleId={v.id} />}
        {tab === "performance" && can("finance.read") && <VehiclePerformanceTab vehicleId={v.id} />}
        {tab === "alerts" && <VehicleAlertsPanel vehicle={{ id: v.id, vendorId: v.vendor.id, registrationNumber: v.registrationNumber }} />}
      </div>

      {/* Print-only extras: documents are always included in the printed report. */}
      <div className="hidden print:block">
        <Panel title="Documents" className="mt-3">
          <DocumentsPanel ownerType="vehicle" ownerId={v.id} canManage={false} />
        </Panel>
        <p className="mt-4 text-xs">Printed {formatDateTime(new Date().toISOString(), tz)} · VMS</p>
      </div>

      {editing && <VehicleForm key={v.version} open={editing} onOpenChange={setEditing} vehicle={v} />}
      {assigning && <AssignDriverDialog vehicle={v} onClose={() => setAssigning(false)} />}
      {lifecycle && <LifecycleDialog vehicle={v} target={lifecycle} onClose={() => setLifecycle(null)} />}
    </>
  );
}

export default function VehicleViewPage() {
  return (
    <Suspense>
      <Vehicle360 />
    </Suspense>
  );
}
