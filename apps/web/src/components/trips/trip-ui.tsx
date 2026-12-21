"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TripActionName, TripDetail } from "@vms/contracts";
import { Clock, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { SearchSelect } from "@/components/common/search-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useBusyTrips, useDeskVehicles, useDriverOptions, useIsDesk, useTenantKey, useVehicleOptions } from "@/lib/api/queries";
import { localDay, tenantTimeZone } from "@/lib/dates";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

/** "14:05" (today) or "8 Oct, 14:05". */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const timeZone = tenantTimeZone();
  const today = localDay() === localDay(d);
  return d.toLocaleString("en-IN", today ? { hour: "2-digit", minute: "2-digit", hour12: false, timeZone } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
}

/** "2 h 05 min" */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** "3 min ago", "2 h ago", or the date. */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return formatWhen(iso);
}

export function DelayBadge({ minutes, className }: { minutes: number; className?: string }) {
  if (minutes <= 0) return null;
  const serious = minutes >= 60;
  return (
    <span
      className={cn(
        "inline-flex h-[1.375rem] items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-semibold",
        serious ? "tone-critical" : "tone-warning",
        className,
      )}
    >
      <Clock className="size-3.5" aria-hidden />
      {formatDuration(minutes)} late
    </span>
  );
}

/**
 * Route covered as a segmented capsule (DESIGN-SYSTEM.md 3.14): `segments` equal capsules, the filled
 * ones in `fill` (brand orange by default), the rest hatched. The exact figure is in aria-valuenow;
 * callers print it as text beside the bar, because the segments are approximate.
 */
export function ProgressBar({
  value,
  className,
  segments = 10,
  fill = "bg-brand",
  label = "Route covered",
}: {
  value: number | null;
  className?: string;
  segments?: number;
  fill?: string;
  label?: string;
}) {
  const filled = value === null ? 0 : Math.round((Math.min(100, Math.max(0, value)) / 100) * segments);
  return (
    <div
      className={cn("flex h-2.5 w-full gap-[3px]", className)}
      role="progressbar"
      aria-valuenow={value ?? undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={value === null ? `${label}: no GPS` : `${label}: ${value}%`}
    >
      {Array.from({ length: segments }, (_, i) => (
        <span key={i} className={cn("min-w-0 flex-1 rounded-full", i < filled ? fill : "vms-hatch")} aria-hidden />
      ))}
    </div>
  );
}

/** Refresh every trip-related view after a change. */
export function useInvalidateTrips() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    void qc.invalidateQueries({ queryKey: [tenant, "trips"] });
    void qc.invalidateQueries({ queryKey: [tenant, "trip"] });
    void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
    void qc.invalidateQueries({ queryKey: [tenant, "vehicle"] });
    void qc.invalidateQueries({ queryKey: [tenant, "board"] });
    void qc.invalidateQueries({ queryKey: ["live"] });
  };
}

const DONE: Record<TripActionName, string> = {
  schedule: "Trip scheduled",
  unassign: "Vehicle unassigned",
  dispatch: "Trip dispatched",
  start: "Trip started",
  arrive: "Arrival recorded",
  complete: "Trip completed",
  cancel: "Trip cancelled",
  abort: "Trip aborted",
  hold: "Trip put on hold",
  resume: "Trip resumed",
};

/** POST a lifecycle action with the trip's current version. */
export function useTripAction(trip: Pick<TripDetail, "id" | "version">) {
  const invalidate = useInvalidateTrips();
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return useMutation({
    mutationFn: ({ action, reason, odometerKm }: { action: TripActionName; reason?: string; odometerKm?: string }) =>
      api<TripDetail>(`/trips/${trip.id}/${action}`, { method: "POST", body: { version: trip.version, ...(reason ? { reason } : {}), ...(odometerKm ? { odometerKm } : {}) } }),
    onSuccess: (saved, { action }) => {
      qc.setQueryData([tenant, "trip", saved.id], saved);
      invalidate();
      toast.success(DONE[action]);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}

/** Cancel, abort or hold: needs a reason. */
export function ReasonDialog({ trip, action, onClose }: { trip: TripDetail; action: "cancel" | "abort" | "hold"; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const m = useTripAction(trip);
  const title = { cancel: "Cancel trip", abort: "Abort trip", hold: "Put trip on hold" }[action];
  const help = {
    cancel: "The trip has not started. It is closed and kept in the history.",
    abort: "The trip started but will not be completed (breakdown, accident, refused load). Distance driven so far is recorded.",
    hold: "Pause the trip (waiting, road closure). Resume it later from where it was.",
  }[action];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {title} {trip.code}
          </DialogTitle>
          <DialogDescription>{help}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate({ action, reason }, { onSuccess: onClose });
          }}
        >
          <Field label="Reason">
            {(id, d) => (
              <TextInput
                id={id}
                aria-describedby={d}
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={300}
                required
                placeholder={action === "hold" ? "Waiting at the weighbridge" : "Customer postponed the load"}
              />
            )}
          </Field>
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={onClose}>
              Back
            </Button>
            <Button type="submit" variant={action === "hold" ? "default" : "destructive"} disabled={m.isPending || reason.trim().length < 3}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Start or complete with an optional odometer reading (when the vehicle has no GPS odometer). */
export function OdometerDialog({ trip, action, onClose }: { trip: TripDetail; action: "start" | "complete"; onClose: () => void }) {
  const [odometer, setOdometer] = useState("");
  const m = useTripAction(trip);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {action === "start" ? "Start" : "Complete"} {trip.code}
          </DialogTitle>
          <DialogDescription>
            {action === "start" ? "The trip starts now; the pickup is marked as done." : "The trip is closed and its distance and income are finalised."} Enter the odometer reading if GPS does not
            report it.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate({ action, odometerKm: odometer.trim() || undefined }, { onSuccess: onClose });
          }}
        >
          <Field label="Odometer (km)" hint="Optional">
            {(id, d) => (
              <TextInput id={id} aria-describedby={d} inputMode="decimal" value={odometer} onChange={(e) => setOdometer(e.target.value)} placeholder={trip.startOdometerKm ?? "e.g. 125430.5"} />
            )}
          </Field>
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={onClose}>
              Back
            </Button>
            <Button type="submit" disabled={m.isPending}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {action === "start" ? "Start trip" : "Complete trip"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Choose the vehicle (and driver) for a trip, or the replacement in a vehicle swap. */
export function VehicleDialog({ trip, mode, onClose }: { trip: TripDetail; mode: "assign" | "swap"; onClose: () => void }) {
  const invalidate = useInvalidateTrips();
  const [vehicleId, setVehicleId] = useState("");
  const [driverId, setDriverId] = useState("");
  const [reason, setReason] = useState("");
  const [maintenance, setMaintenance] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const desk = useIsDesk();
  const deskVehicles = useDeskVehicles(trip.id, desk);
  const vehicles = useVehicleOptions({ vendorId: trip.vendor.id, lifecycle: "active" }, { enabled: !desk });
  const drivers = useDriverOptions({ vendorId: trip.vendor.id, status: "active" }, { selectedId: driverId || null, enabled: !desk });
  const busy = useBusyTrips(trip.id, !desk);
  const options = vehicles.items.filter((v) => v.id !== trip.vehicle?.id && v.operationalStatus !== "maintenance" && (mode === "assign" || v.operationalStatus !== "on_trip"));
  const chosen = options.find((v) => v.id === vehicleId);
  const m = useMutation({
    mutationFn: () =>
      mode === "assign"
        ? api<TripDetail>(`/trips/${trip.id}/assign`, { method: "POST", body: { vehicleId, driverId: driverId || null, version: trip.version } })
        : api<TripDetail>(`/trips/${trip.id}/swap-vehicle`, { method: "POST", body: { vehicleId, driverId: driverId || null, reason, sendToMaintenance: maintenance, version: trip.version } }),
    onSuccess: () => {
      invalidate();
      toast.success(mode === "assign" ? "Vehicle assigned" : "Vehicle swapped");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{mode === "assign" ? `Assign a vehicle to ${trip.code}` : `Swap the vehicle on ${trip.code}`}</DialogTitle>
          <DialogDescription>
            {mode === "assign"
              ? desk
                ? "Free trucks that have a driver. Busy trucks, and trucks without a driver, cannot be chosen."
                : `Vehicles of ${trip.vendor.name}. The driver defaults to the vehicle's driver.`
              : "The current vehicle's part of the trip ends now; the replacement continues. The history keeps both."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!vehicleId) return setError("Choose a vehicle.");
            setError(null);
            m.mutate();
          }}
        >
          {desk ? (
            <Field label="Vehicle" hint="The truck's usual driver goes with it. If a truck has no driver, ask the Operations Head.">
              {(id, d) => (
                <SearchSelect
                  id={id}
                  aria-describedby={d}
                  value={vehicleId}
                  onChange={setVehicleId}
                  loading={deskVehicles.isLoading}
                  placeholder="Choose…"
                  searchPlaceholder="Vehicle number"
                  options={(deskVehicles.data ?? []).map((v) => ({
                    value: v.id,
                    label: formatRegistration(v.registrationNumber),
                    hint: [v.busy ? "Busy" : "Free", v.defaultDriverName ?? "no driver"].join(" · "),
                    disabled: v.busy || !v.defaultDriverId,
                  }))}
                />
              )}
            </Field>
          ) : (
          <Field label={mode === "assign" ? "Vehicle" : "Replacement vehicle"}>
            {(id, d) => (
              <SearchSelect
                id={id}
                aria-describedby={d}
                value={vehicleId}
                onChange={setVehicleId}
                loading={vehicles.isLoading}
                placeholder="Choose…"
                searchPlaceholder="Vehicle number, e.g. 2165"
                onSearch={vehicles.setSearch}
                footnote={vehicles.footnote}
                options={options.map((v) => ({
                  value: v.id,
                  label: formatRegistration(v.registrationNumber),
                  hint: [v.driver?.name ?? "no driver", busy.vehicles.has(v.id) ? `on ${busy.vehicles.get(v.id)}` : v.operationalStatus === "on_trip" ? "on a trip" : null].filter(Boolean).join(" · "),
                  disabled: busy.vehicles.has(v.id),
                }))}
              />
            )}
          </Field>
          )}
          {!desk && <Field
            label="Driver"
            hint={chosen?.driver ? `Default: ${chosen.driver.name}` : mode === "swap" ? `Default: keep ${trip.driver?.name ?? "the current driver"}` : "Required: the vehicle has no driver"}
          >
            {(id, d) => (
              <SearchSelect
                id={id}
                aria-describedby={d}
                value={driverId}
                onChange={setDriverId}
                loading={drivers.isLoading}
                clearable
                placeholder={mode === "swap" ? "Keep the current driver" : "Vehicle's driver"}
                searchPlaceholder="Name, ID or phone"
                onSearch={drivers.setSearch}
                footnote={drivers.footnote}
                options={drivers.items.map((dr) => ({
                  value: dr.id,
                  label: `${dr.name} (${dr.code})`,
                  hint: [dr.vehicle ? formatRegistration(dr.vehicle.registrationNumber) : null, busy.drivers.has(dr.id) ? `on ${busy.drivers.get(dr.id)}` : null].filter(Boolean).join(" · ") || undefined,
                  disabled: busy.drivers.has(dr.id),
                }))}
              />
            )}
          </Field>}
          {mode === "swap" && (
            <>
              <Field label="Reason">
                {(id, d) => (
                  <TextInput id={id} aria-describedby={d} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} placeholder="Breakdown: clutch failure near Talegaon" />
                )}
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={maintenance} onChange={(e) => setMaintenance(e.target.checked)} className="size-4 accent-[var(--brand)]" />
                Send the replaced vehicle to maintenance
              </label>
            </>
          )}
          {error && (
            <p className="text-sm text-status-critical" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="mt-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={m.isPending || !vehicleId}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {mode === "assign" ? "Assign" : "Swap vehicle"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
