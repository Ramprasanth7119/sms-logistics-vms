"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type AssignmentItem, OWNERSHIP_LABELS, type Page, type TripListItem, VEHICLE_TYPE_LABELS, type VehicleDetail, type VehicleLive, type EfficiencyMetrics, type FuelEventItem, type FuelTransactionItem, FUEL_EVENT_LABELS } from "@vms/contracts";
import {
  ArrowLeft,
  BarChart3,
  Bell,
  FileText,
  Fuel,
  Gauge,
  IndianRupee,
  MapPinned,
  MoreHorizontal,
  Pencil,
  Printer,
  Radio,
  Route,
  Truck,
  UserRound,
  Wrench,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { CONNECTIVITY_STATUS, DocAlertBadge, EXPIRY_STATUS, StatusPill, TRIP_STATUS, VEHICLE_STATUS } from "@/components/common/status";
import { JourneyLine } from "@/components/trips/journey";
import { formatWhen, timeAgo } from "@/components/trips/trip-ui";
import { FUEL_EVENT_STATUS, FUEL_STATUS, FuelDialog } from "@/components/fuel/fuel-ui";
import { VehicleFinancePanel } from "@/components/finance/finance-ui";
import { VehicleAlertsPanel } from "@/components/alerts/vehicle-alerts";
import { VehicleMaintenancePanel } from "@/components/maintenance/maintenance-views";
import { DocumentsPanel } from "@/components/fleet/documents-panel";
import { VehiclePerformanceTab } from "@/components/dashboard/vehicle-performance";
import { AssignDriverDialog, InstallDeviceDialog, LifecycleDialog } from "@/components/fleet/vehicle-dialogs";
import { VehicleForm } from "@/components/fleet/vehicle-form";
import { VehicleControlCentre, useVehicleOverview } from "@/components/operations/vehicle-control";
import { BOARD_STATUS } from "@/components/operations/board-ui";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, ApiError, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatKm, formatMoney, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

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

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-border py-2.5 text-sm last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value ?? "—"}</dd>
    </div>
  );
}

function Overview({ v, startLoad }: { v: VehicleDetail; startLoad?: boolean }) {
  return (
    <div className="grid gap-3">
      <VehicleControlCentre v={v} startLoad={startLoad} />
      <div className="grid gap-3 lg:grid-cols-2">
      <Panel title="Specifications">
        <dl>
          <Detail label="Type" value={VEHICLE_TYPE_LABELS[v.vehicleType]} />
          <Detail label="Make / model" value={[v.make, v.model].filter(Boolean).join(" ") || "—"} />
          <Detail label="Year" value={v.year} />
          <Detail label="Payload" value={v.capacityTonnes ? `${Number(v.capacityTonnes)} t` : "—"} />
          <Detail label="Fuel" value={`${v.fuelType.toUpperCase()}${v.tankCapacityLitres ? ` · ${Number(v.tankCapacityLitres)} L tank` : ""}`} />
          <Detail label="Chassis no." value={v.chassisNumber} />
          <Detail label="Engine no." value={v.engineNumber} />
          <Detail label="Odometer" value={`${formatKm(v.odometerKm)}${v.odometerUpdatedAt ? ` (as of ${formatDate(v.odometerUpdatedAt)})` : ""}`} />
        </dl>
      </Panel>
      <Panel title="Ownership & assignment">
        <dl>
          <Detail label="Vendor" value={<Link className="text-primary hover:underline" href={`/vendors/view?id=${v.vendor.id}`}>{v.vendor.name}</Link>} />
          <Detail label="Home branch" value={v.branch?.name} />
          <Detail label="Ownership" value={OWNERSHIP_LABELS[v.ownership]} />
          <Detail label="Purchased" value={v.purchaseDate ? `${formatDate(v.purchaseDate)} · ${formatMoney(v.purchasePrice)}` : "—"} />
          {v.ownership === "leased" && (
            <>
              <Detail label="Lessor" value={v.lessorName} />
              <Detail label="Lease" value={`${formatDate(v.leaseStart)} → ${formatDate(v.leaseEnd)} · ${formatMoney(v.leaseMonthlyAmount)}/month`} />
            </>
          )}
          <Detail label="Driver" value={v.driver ? <Link className="text-primary hover:underline" href={`/drivers?id=${v.driver.id}`}>{v.driver.name}</Link> : "Unassigned"} />
          <Detail label="GPS" value={v.gpsDevice ? `${v.gpsDevice.identifier} (${v.gpsDevice.provider})` : "Not installed"} />
          <Detail label="Fuel sensor" value={v.fuelSensor ? v.fuelSensor.identifier : "Not installed"} />
        </dl>
      </Panel>
      {v.notes && (
        <Panel title="Notes" className="lg:col-span-2">
          <p className="whitespace-pre-wrap text-sm">{v.notes}</p>
        </Panel>
      )}
      </div>
    </div>
  );
}

function DriverTab({ v, canAssign, onAssign }: { v: VehicleDetail; canAssign: boolean; onAssign: () => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const history = useQuery({ queryKey: [tenant, "vehicle", v.id, "assignments"], queryFn: () => api<AssignmentItem[]>(`/vehicles/${v.id}/assignments`) });
  const end = useMutation({
    mutationFn: () => api<VehicleDetail>(`/vehicles/${v.id}/driver/end`, { method: "POST", body: {} }),
    onSuccess: (saved) => {
      qc.setQueryData([tenant, "vehicle", v.id], saved);
      void qc.invalidateQueries({ queryKey: [tenant, "vehicle", v.id, "assignments"] });
      void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
      toast.success("Assignment ended");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <div className="grid gap-3">
      <Panel
        title="Current driver"
        actions={
          canAssign && v.lifecycleStatus === "active" ? (
            <div className="flex gap-2">
              {v.driver && (
                <Button size="sm" variant="outline" onClick={() => end.mutate()} disabled={end.isPending}>
                  End assignment
                </Button>
              )}
              <Button size="sm" onClick={onAssign}>
                {v.driver ? "Change driver" : "Assign driver"}
              </Button>
            </div>
          ) : null
        }
      >
        {v.driver ? (
          <Link href={`/drivers?id=${v.driver.id}`} className="font-medium text-primary hover:underline">
            {v.driver.name}
          </Link>
        ) : (
          <p className="text-sm text-muted-foreground">No driver assigned.</p>
        )}
      </Panel>
      <Panel title="Assignment history" bodyClassName="p-0">
        {history.data?.length ? (
          <table className="w-full text-sm">
            <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">Driver</th>
                <th scope="col" className="px-3 py-2.5 font-medium">From</th>
                <th scope="col" className="px-3 py-2.5 font-medium">To</th>
                <th scope="col" className="px-4 py-2 font-medium">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {history.data.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-2 font-medium">{a.driver.name}</td>
                  <td className="px-3 py-2.5">{formatDateTime(a.startsAt)}</td>
                  <td className="px-3 py-2.5">{a.endsAt ? formatDateTime(a.endsAt) : <span className="text-status-good">Current</span>}</td>
                  <td className="px-4 py-2 text-muted-foreground">{a.reason ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState icon={UserRound} title="No assignments yet" text="Driver assignments appear here with their dates." />
        )}
      </Panel>
    </div>
  );
}

/** Last GPS position of the vehicle (null without GPS or permission). */
function useLivePosition(v: VehicleDetail) {
  const tenant = useTenantKey();
  const can = useCan();
  return useQuery({
    queryKey: ["live", tenant, "vehicle", v.id],
    queryFn: () => api<VehicleLive>(`/gps/vehicles/${v.id}/current`),
    enabled: !!v.gpsDevice && can("tracking.read"),
    refetchInterval: 30_000,
    retry: false,
  });
}

function FuelTab({ v }: { v: VehicleDetail }) {
  const tenant = useTenantKey();
  const can = useCan();
  const [adding, setAdding] = useState(false);
  const live = useLivePosition(v);
  const q = useQuery({
    queryKey: [tenant, "fuel", "vehicle", v.id],
    queryFn: () => api<{ efficiency: EfficiencyMetrics; transactions: FuelTransactionItem[]; events: FuelEventItem[] }>(`/fuel/vehicles/${v.id}`),
  });
  const e = q.data?.efficiency;
  return (
    <div className="grid gap-3">
      <Panel
        title="Last 30 days"
        actions={
          can("fuel.create") && (
            <Button size="sm" onClick={() => setAdding(true)}>
              Record fuel
            </Button>
          )
        }
      >
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
          {[
            { k: "Mileage", v: e?.kmPerLitre != null ? `${e.kmPerLitre.toFixed(2)} km/l` : "—" },
            { k: "Cost per km", v: e?.costPerKm != null ? `₹${e.costPerKm.toFixed(2)}` : "—" },
            { k: "Fuel", v: e ? `${Math.round(e.litres)} L` : "—" },
            { k: "Distance", v: e ? `${Math.round(e.distanceKm)} km` : "—" },
            { k: "Tank now", v: live.data?.fuelLevelPct != null ? `${Math.round(live.data.fuelLevelPct)}%` : v.fuelSensor ? "—" : "No sensor" },
          ].map((m) => (
            <div key={m.k} className="rounded-lg bg-muted/60 px-3 py-2">
              <dt className="text-xs text-muted-foreground">{m.k}</dt>
              <dd className="font-semibold tabular-nums">{m.v}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Recent fills" bodyClassName="p-0">
          {q.data?.transactions.length ? (
            <ul className="divide-y divide-border text-sm">
              {q.data.transactions.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-2">
                  <span>
                    {t.litres} L · {formatMoney(t.totalCost)}
                    <span className="block text-xs text-muted-foreground">
                      {formatWhen(t.filledAt)} · {t.stationName ?? "—"}
                      {t.sensorVerified ? " · sensor confirmed" : ""}
                    </span>
                  </span>
                  <StatusPill styles={FUEL_STATUS} value={t.status} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={Fuel} title="No fuel recorded" text="Fills recorded for this vehicle appear here." />
          )}
        </Panel>
        <Panel title="Tank sensor events" bodyClassName="p-0">
          {q.data?.events.length ? (
            <ul className="divide-y divide-border text-sm">
              {q.data.events.map((ev) => (
                <li key={ev.id} className="flex items-center justify-between gap-3 px-4 py-2">
                  <span>
                    {FUEL_EVENT_LABELS[ev.type]} {ev.deltaLitres && `· ${Math.abs(Number(ev.deltaLitres)).toFixed(0)} L`}
                    <span className="block text-xs text-muted-foreground">{formatWhen(ev.detectedAt)}</span>
                  </span>
                  <StatusPill styles={FUEL_EVENT_STATUS} value={ev.status} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={Fuel} title="No sensor events" text={v.fuelSensor ? "Refills and sudden drops detected by the tank sensor appear here." : "Install a fuel sensor to detect refills and theft."} />
          )}
        </Panel>
      </div>
      {adding && <FuelDialog vehicleId={v.id} onClose={() => setAdding(false)} />}
    </div>
  );
}

function TripsTab({ v }: { v: VehicleDetail }) {
  const tenant = useTenantKey();
  const trips = useQuery({ queryKey: [tenant, "trips", "vehicle", v.id], queryFn: () => api<Page<TripListItem>>(`/vehicles/${v.id}/trips`, { query: { limit: 50 } }) });
  if (trips.isLoading) return <Skeleton className="h-40 rounded-[var(--radius)]" />;
  const items = trips.data?.items ?? [];
  if (!items.length)
    return (
      <Panel title="Trips">
        <EmptyState icon={Route} title="No trips yet" text="Trips run with this vehicle appear here." />
      </Panel>
    );
  return (
    <Panel title="Trips" description="Latest first, including trips where this vehicle was swapped in or out.">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th className="py-2 pr-3 font-medium">Trip</th>
              <th className="py-2 pr-3 font-medium">Route</th>
              <th className="py-2 pr-3 font-medium">Departure</th>
              <th className="py-2 pr-3 font-medium">Status</th>
              <th className="py-2 pr-3 text-right font-medium">Distance</th>
              <th className="py-2 text-right font-medium">Income</th>
            </tr>
          </thead>
          <tbody>
            {items.map((t) => (
              <tr key={t.id} className="border-t border-border">
                <td className="py-2 pr-3 whitespace-nowrap">
                  <Link href={`/trips/view?id=${t.id}`} className="font-medium hover:underline">
                    {t.code}
                  </Link>
                  <span className="block text-xs text-muted-foreground">{t.driver?.name ?? "—"}</span>
                </td>
                <td className="py-2 pr-3">
                  {t.origin.name} → {t.destination.name}
                </td>
                <td className="py-2 pr-3 whitespace-nowrap tabular-nums">{formatWhen(t.startedAt ?? t.plannedDepartureAt)}</td>
                <td className="py-2 pr-3">
                  <span className="inline-flex flex-wrap gap-1">
                    <StatusPill styles={TRIP_STATUS} value={t.status} />
                  </span>
                  {t.status === "running" && <JourneyLine journey={t.journey} className="mt-1" />}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">{t.actualDistanceKm ?? t.estimatedDistanceKm ?? "—"} km</td>
                <td className="py-2 text-right tabular-nums">{formatMoney(t.incomeAmount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function DevicesTab({ v, canManage }: { v: VehicleDetail; canManage: boolean }) {
  const live = useLivePosition(v);
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const [installing, setInstalling] = useState<"gps" | "fuel_sensor" | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/devices/${id}/remove`, { method: "POST", body: { reason: "Removed from Vehicle 360" } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "vehicle", v.id] });
      void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
      toast.success("Device removed and returned to stock");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const card = (kind: "gps" | "fuel_sensor", device: VehicleDetail["gpsDevice"]) => (
    <Panel
      title={kind === "gps" ? "GPS tracker" : "Fuel sensor"}
      description={kind === "gps" ? (live.data ? `Last position ${timeAgo(live.data.lastAt)}` : device ? "Waiting for the first position" : undefined) : "Fuel levels and theft detection arrive in Phase 5"}
      actions={kind === "gps" && live.data ? <StatusPill styles={CONNECTIVITY_STATUS} value={live.data.connectivity} /> : undefined}
    >
      {device ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm">
            <p className="font-mono font-medium">{device.identifier}</p>
            <p className="text-xs text-muted-foreground">
              {device.provider} · installed {formatDate(device.since)}
            </p>
          </div>
          {canManage && (
            <Button size="sm" variant="outline" onClick={() => remove.mutate(device.id)} disabled={remove.isPending}>
              Remove
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">Not installed.</p>
          {canManage && v.lifecycleStatus !== "archived" && (
            <Button size="sm" onClick={() => setInstalling(kind)}>
              Install
            </Button>
          )}
        </div>
      )}
    </Panel>
  );
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {card("gps", v.gpsDevice)}
      {card("fuel_sensor", v.fuelSensor)}
      {installing && <InstallDeviceDialog vehicle={v} kind={installing} onClose={() => setInstalling(null)} />}
    </div>
  );
}

/** Documents badge: expired / expiring as before, and required documents not on file count too. */
function VehicleDocsBadge({ v }: { v: VehicleDetail }) {
  const o = useVehicleOverview(v.id);
  const missing = o.data?.attention.find((a) => a.key === "docs_missing")?.count ?? 0;
  if (!v.documentAlerts.expired && !v.documentAlerts.expiringSoon && missing) {
    return <StatusPill styles={EXPIRY_STATUS} value="expiring_soon" label={`${missing} doc${missing === 1 ? "" : "s"} missing`} />;
  }
  return <DocAlertBadge {...v.documentAlerts} />;
}

/** Without a GPS tracker: the place last reported on the board. */
function ReportedPlace({ v }: { v: VehicleDetail }) {
  const o = useVehicleOverview(v.id);
  const r = o.data?.board;
  if (!r?.location) return <>Not reported</>;
  return (
    <span title={formatWhen(r.locationAt)}>
      {r.location} · {timeAgo(r.locationAt)}
    </span>
  );
}

/** Where the vehicle is in the day (the daily board's status). */
function TodayStatus({ v }: { v: VehicleDetail }) {
  const o = useVehicleOverview(v.id);
  const r = o.data?.board;
  if (!r) return <>—</>;
  return <StatusPill styles={BOARD_STATUS} value={r.status} />;
}

function FuelLevelValue({ v }: { v: VehicleDetail }) {
  const live = useLivePosition(v);
  if (!v.fuelSensor) return <>No sensor</>;
  const pct = live.data?.fuelLevelPct;
  if (pct == null) return <>Waiting for sensor</>;
  const litres = v.fuelSensor && v.tankCapacityLitres ? ` · ${Math.round((pct * Number(v.tankCapacityLitres)) / 100)} L` : "";
  return <>{Math.round(pct)}%{litres}</>;
}

function LocationValue({ v }: { v: VehicleDetail }) {
  const live = useLivePosition(v);
  if (!v.gpsDevice) return <ReportedPlace v={v} />;
  if (!live.data) return <>Waiting for GPS</>;
  const d = live.data;
  return (
    <Link href={`/tracking?vehicle=${v.id}`} className="hover:underline" title={formatWhen(d.lastAt)}>
      {d.connectivity === "offline" ? "Offline" : d.motion === "moving" ? `Moving ${Math.round(d.speedKph ?? 0)} km/h` : d.motion === "idle" ? "Idling" : "Parked"} · {timeAgo(d.lastAt)}
    </Link>
  );
}

function Vehicle360() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const tenant = useTenantKey();
  const can = useCan();
  const tz = useSession((s) => s.me?.tenant?.timezone);
  const [tab, setTab] = useState<Tab>(() => (TABS.some((t) => t.key === params.get("tab") && !t.phase) ? (params.get("tab") as Tab) : "overview"));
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
        <Link href="/vehicles" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Fleet
        </Link>
      </div>

      <section className="vms-card vms-shine mb-4 p-5">
        <div className="flex flex-wrap items-start gap-4">
          <span className={cn("grid size-14 place-items-center rounded-2xl", status.cls)}>
            <Truck className="size-7" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold tracking-wide">{formatRegistration(v.registrationNumber)}</h1>
            <p className="text-sm text-muted-foreground">
              {[v.make, v.model].filter(Boolean).join(" ") || VEHICLE_TYPE_LABELS[v.vehicleType]} · {v.vendor.name}
              {v.branch ? ` · ${v.branch.name}` : ""}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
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
              <DropdownMenuTrigger render={<Button variant="outline" size="icon" className="size-9" aria-label="More actions" />}>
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
            <div key={m.label} className="rounded-xl bg-muted/60 px-4 py-3">
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <m.icon className="size-3.5" aria-hidden /> {m.label}
              </dt>
              <dd className="mt-1 truncate font-semibold">{m.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div role="tablist" aria-label="Vehicle sections" className="no-print mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {TABS.filter((t) => !t.permission || can(t.permission as never)).map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            aria-disabled={!!t.phase}
            title={t.phase ? `Arrives in Phase ${t.phase}` : undefined}
            onClick={() => !t.phase && setTab(t.key)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground",
              tab === t.key && "border-primary text-foreground",
              t.phase ? "cursor-not-allowed opacity-55" : "hover:text-foreground",
            )}
          >
            <t.icon className="size-4" aria-hidden />
            {t.label}
            {t.phase && <span className="rounded bg-muted px-1 text-[0.65rem]">P{t.phase}</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel">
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
