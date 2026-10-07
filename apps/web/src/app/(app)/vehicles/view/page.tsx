"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type AssignmentItem, OWNERSHIP_LABELS, VEHICLE_TYPE_LABELS, type VehicleDetail } from "@vms/contracts";
import {
  ArrowLeft,
  Bell,
  Fuel,
  Gauge,
  History,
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
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { DocAlertBadge, StatusPill, VEHICLE_STATUS } from "@/components/common/status";
import { DocumentsPanel } from "@/components/fleet/documents-panel";
import { AssignDriverDialog, InstallDeviceDialog, LifecycleDialog } from "@/components/fleet/vehicle-dialogs";
import { VehicleForm } from "@/components/fleet/vehicle-form";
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

type Tab = "overview" | "driver" | "documents" | "devices" | "trips" | "fuel" | "finance" | "maintenance" | "alerts";
const TABS: { key: Tab; label: string; icon: typeof Truck; phase?: number }[] = [
  { key: "overview", label: "Overview", icon: Truck },
  { key: "driver", label: "Driver", icon: UserRound },
  { key: "documents", label: "Documents", icon: History },
  { key: "devices", label: "Devices", icon: Radio },
  { key: "trips", label: "Trips", icon: Route, phase: 4 },
  { key: "fuel", label: "Fuel", icon: Fuel, phase: 5 },
  { key: "finance", label: "Finance & P&L", icon: IndianRupee, phase: 6 },
  { key: "maintenance", label: "Maintenance", icon: Wrench, phase: 8 },
  { key: "alerts", label: "Alerts", icon: Bell, phase: 7 },
];

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-border py-2.5 text-sm last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value ?? "—"}</dd>
    </div>
  );
}

function Overview({ v }: { v: VehicleDetail }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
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
    <div className="grid gap-4">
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
                <th scope="col" className="px-5 py-2.5 font-medium">Driver</th>
                <th scope="col" className="px-3 py-2.5 font-medium">From</th>
                <th scope="col" className="px-3 py-2.5 font-medium">To</th>
                <th scope="col" className="px-5 py-2.5 font-medium">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {history.data.map((a) => (
                <tr key={a.id}>
                  <td className="px-5 py-2.5 font-medium">{a.driver.name}</td>
                  <td className="px-3 py-2.5">{formatDateTime(a.startsAt)}</td>
                  <td className="px-3 py-2.5">{a.endsAt ? formatDateTime(a.endsAt) : <span className="text-status-good">Current</span>}</td>
                  <td className="px-5 py-2.5 text-muted-foreground">{a.reason ?? "—"}</td>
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

function DevicesTab({ v, canManage }: { v: VehicleDetail; canManage: boolean }) {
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
    <Panel title={kind === "gps" ? "GPS tracker" : "Fuel sensor"} description={kind === "gps" ? "Live location arrives in Phase 4" : "Fuel levels and theft detection arrive in Phase 5"}>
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
    <div className="grid gap-4 lg:grid-cols-2">
      {card("gps", v.gpsDevice)}
      {card("fuel_sensor", v.fuelSensor)}
      {installing && <InstallDeviceDialog vehicle={v} kind={installing} onClose={() => setInstalling(null)} />}
    </div>
  );
}

function Vehicle360() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const tenant = useTenantKey();
  const can = useCan();
  const tz = useSession((s) => s.me?.tenant?.timezone);
  const [tab, setTab] = useState<Tab>("overview");
  const [editing, setEditing] = useState(false);
  const [assigning, setAssigning] = useState(false);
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
              <DocAlertBadge {...v.documentAlerts} />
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
            { icon: UserRound, label: "Driver", value: v.driver?.name ?? "Unassigned" },
            { icon: Gauge, label: "Odometer", value: formatKm(v.odometerKm) },
            { icon: MapPinned, label: "Location", value: v.gpsDevice ? "Live in Phase 4" : "No GPS" },
            { icon: Fuel, label: "Fuel level", value: v.fuelSensor ? "Live in Phase 5" : "No sensor" },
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
        {TABS.map((t) => (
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
        {tab === "overview" && <Overview v={v} />}
        {tab === "driver" && <DriverTab v={v} canAssign={can("vehicle.assign")} onAssign={() => setAssigning(true)} />}
        {tab === "documents" && (
          <Panel title="Documents" description="Current documents, missing required ones and renewal history.">
            <DocumentsPanel ownerType="vehicle" ownerId={v.id} canManage={can("document.manage")} />
          </Panel>
        )}
        {tab === "devices" && <DevicesTab v={v} canManage={can("device.manage")} />}
      </div>

      {/* Print-only extras: documents are always included in the printed report. */}
      <div className="hidden print:block">
        <Panel title="Documents" className="mt-4">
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
