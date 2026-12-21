"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type AssignmentItem, OWNERSHIP_LABELS, type Page, type TripListItem, VEHICLE_TYPE_LABELS, type VehicleDetail, type VehicleLive, type EfficiencyMetrics, type FuelEventItem, type FuelTransactionItem, FUEL_EVENT_LABELS } from "@vms/contracts";
import { Fuel, Route, UserRound } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, Panel, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { CONNECTIVITY_STATUS, DocAlertBadge, EXPIRY_STATUS, StatusPill, TRIP_STATUS } from "@/components/common/status";
import { JourneyLine } from "@/components/trips/journey";
import { formatWhen, timeAgo } from "@/components/trips/trip-ui";
import { FUEL_EVENT_STATUS, FUEL_STATUS, FuelDialog } from "@/components/fuel/fuel-ui";
import { InstallDeviceDialog } from "@/components/fleet/vehicle-dialogs";
import { VehicleControlCentre, useVehicleOverview } from "@/components/operations/vehicle-control";
import { BOARD_STATUS } from "@/components/operations/board-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatKm, formatMoney } from "@/lib/format";
import { QueryError } from "@/components/common/query-error";

export function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-border py-2.5 text-sm last:border-0">
      <dt className="text-ink-3">{label}</dt>
      <dd className="text-right font-medium">{value ?? "—"}</dd>
    </div>
  );
}

export function Overview({ v, startLoad }: { v: VehicleDetail; startLoad?: boolean }) {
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
          <Detail label="Truck owner" value={<Link className="text-primary hover:underline" href={`/vendors/view?id=${v.vendor.id}`}>{v.vendor.name}</Link>} />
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

export function DriverTab({ v, canAssign, onAssign }: { v: VehicleDetail; canAssign: boolean; onAssign: () => void }) {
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
            <thead className={TABLE_HEAD}>
              <tr>
                <th scope="col" className="h-10 px-4 font-medium">Driver</th>
                <th scope="col" className="h-10 px-3 font-medium">From</th>
                <th scope="col" className="h-10 px-3 font-medium">To</th>
                <th scope="col" className="h-10 px-4 font-medium">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {history.data.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-3 font-medium">{a.driver.name}</td>
                  <td className="num px-3 py-3 text-[0.8125rem]">{formatDateTime(a.startsAt)}</td>
                  <td className="num px-3 py-3 text-[0.8125rem]">{a.endsAt ? formatDateTime(a.endsAt) : <span className="text-status-good">Current</span>}</td>
                  <td className="px-4 py-3 text-ink-3">{a.reason ?? "—"}</td>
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
export function useLivePosition(v: VehicleDetail) {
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

export function FuelTab({ v }: { v: VehicleDetail }) {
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
            <div key={m.k} className="vms-tile px-4 py-3">
              <dt className="text-[0.8125rem] text-ink-3">{m.k}</dt>
              <dd className="mt-1 text-base font-semibold tabular-nums">{m.v}</dd>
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

export function TripsTab({ v }: { v: VehicleDetail }) {
  const tenant = useTenantKey();
  const trips = useQuery({ queryKey: [tenant, "trips", "vehicle", v.id], queryFn: () => api<Page<TripListItem>>(`/vehicles/${v.id}/trips`, { query: { limit: 50 } }) });
  if (trips.isError && !trips.data) return <QueryError query={trips} what="Trips" />;
  if (trips.isLoading) return <Skeleton className="h-40 rounded-2xl" />;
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
          <thead className={TABLE_HEAD}>
            <tr>
              <th className="h-10 px-3 font-medium">Trip</th>
              <th className="h-10 px-3 font-medium">Route</th>
              <th className="h-10 px-3 font-medium">Departure</th>
              <th className="h-10 px-3 font-medium">Status</th>
              <th className="h-10 px-3 text-right font-medium">Distance</th>
              <th className="h-10 px-3 text-right font-medium">Income</th>
            </tr>
          </thead>
          <tbody>
            {items.map((t) => (
              <tr key={t.id} className="border-b border-border last:border-0">
                <td className="px-3 py-3 whitespace-nowrap">
                  <Link href={`/trips/view?id=${t.id}`} className="font-medium hover:underline">
                    {t.code}
                  </Link>
                  <span className="block text-[0.8125rem] text-ink-3">{t.driver?.name ?? "—"}</span>
                </td>
                <td className="px-3 py-3">
                  {t.origin.name} → {t.destination.name}
                </td>
                <td className="num px-3 py-3 text-[0.8125rem] whitespace-nowrap">{formatWhen(t.startedAt ?? t.plannedDepartureAt)}</td>
                <td className="px-3 py-3">
                  <span className="inline-flex flex-wrap gap-1">
                    <StatusPill styles={TRIP_STATUS} value={t.status} />
                  </span>
                  {t.status === "running" && <JourneyLine journey={t.journey} className="mt-1" />}
                </td>
                <td className="num px-3 py-3 text-right">{t.actualDistanceKm ?? t.estimatedDistanceKm ?? "—"} km</td>
                <td className="num px-3 py-3 text-right">{formatMoney(t.incomeAmount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function DevicesTab({ v, canManage }: { v: VehicleDetail; canManage: boolean }) {
  const live = useLivePosition(v);
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const [installing, setInstalling] = useState<"gps" | "fuel_sensor" | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/devices/${id}/installation`, { method: "DELETE", body: { reason: "Removed from Vehicle 360" } }),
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
            <p className="num font-medium">{device.identifier}</p>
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
export function VehicleDocsBadge({ v }: { v: VehicleDetail }) {
  const o = useVehicleOverview(v.id);
  const missing = o.data?.attention.find((a) => a.key === "docs_missing")?.count ?? 0;
  if (!v.documentAlerts.expired && !v.documentAlerts.expiringSoon && missing) {
    return <StatusPill styles={EXPIRY_STATUS} value="expiring_soon" label={`${missing} doc${missing === 1 ? "" : "s"} missing`} />;
  }
  return <DocAlertBadge {...v.documentAlerts} />;
}

/** Without a GPS tracker: the place last reported on the board. */
export function ReportedPlace({ v }: { v: VehicleDetail }) {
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
export function TodayStatus({ v }: { v: VehicleDetail }) {
  const o = useVehicleOverview(v.id);
  const r = o.data?.board;
  if (!r) return <>—</>;
  return <StatusPill styles={BOARD_STATUS} value={r.status} />;
}

export function FuelLevelValue({ v }: { v: VehicleDetail }) {
  const live = useLivePosition(v);
  if (!v.fuelSensor) return <>No sensor</>;
  const pct = live.data?.fuelLevelPct;
  if (pct == null) return <>Waiting for sensor</>;
  const litres = v.fuelSensor && v.tankCapacityLitres ? ` · ${Math.round((pct * Number(v.tankCapacityLitres)) / 100)} L` : "";
  return <>{Math.round(pct)}%{litres}</>;
}

export function LocationValue({ v }: { v: VehicleDetail }) {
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
