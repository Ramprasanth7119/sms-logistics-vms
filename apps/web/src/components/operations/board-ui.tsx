"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BOARD_STATUS_LABELS, type BoardRow, type LaneRate, type Page, type TripDetail, type VehicleDetail } from "@vms/contracts";
import { CircleDot, Loader2, MapPinCheck, Navigation, PackageCheck, PackageOpen, Play, UserX, Wrench, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { SearchSelect } from "@/components/common/search-select";
import { FormRow } from "@/components/common/sheet-form";
import { AssignDriverDialog } from "@/components/fleet/vehicle-dialogs";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { formatInt, formatMoney, formatPhone } from "@/lib/format";
import { useFormState } from "@/lib/forms";

/**
 * Board pieces shared by the daily board and Vehicle 360: the status styles, the next lifecycle
 * step of a truck, and the quick dialogs (start / reached / unloaded / cancel, place & KM, load,
 * change driver). Every dialog refreshes the board, trips, vehicles and advances afterwards.
 */

export const BOARD_STATUS = {
  waiting_loading: { label: BOARD_STATUS_LABELS.waiting_loading, icon: PackageOpen, cls: "bg-[var(--series-7)]/14 text-[var(--series-7)]" },
  in_transit: { label: BOARD_STATUS_LABELS.in_transit, icon: Navigation, cls: "bg-[var(--series-1)]/15 text-[var(--series-1)]" },
  waiting_unloading: { label: BOARD_STATUS_LABELS.waiting_unloading, icon: MapPinCheck, cls: "bg-status-warning/15 text-status-warning" },
  available: { label: BOARD_STATUS_LABELS.available, icon: CircleDot, cls: "bg-status-good/12 text-status-good" },
  no_driver: { label: BOARD_STATUS_LABELS.no_driver, icon: UserX, cls: "bg-status-critical/12 text-status-critical" },
  maintenance: { label: BOARD_STATUS_LABELS.maintenance, icon: Wrench, cls: "bg-muted text-muted-foreground" },
};

export type TripMove = "dispatch" | "start" | "arrive" | "complete" | "cancel";
export const MOVE: Record<TripMove, { label: string; title: string; icon: typeof Play; km?: "start" | "end"; reason?: boolean }> = {
  dispatch: { label: "Dispatch", title: "Dispatch", icon: Play },
  start: { label: "Start trip", title: "Start the trip", icon: Play, km: "start" },
  arrive: { label: "Mark reached", title: "Reached the destination", icon: MapPinCheck },
  complete: { label: "Unloaded", title: "Unloaded — complete the trip", icon: PackageCheck, km: "end" },
  cancel: { label: "Cancel load", title: "Cancel this load", icon: XCircle, reason: true },
};

export function primaryMove(r: BoardRow): TripMove | null {
  const next = r.trip?.nextActions ?? [];
  for (const m of ["start", "arrive", "complete", "dispatch"] as const) if (next.includes(m)) return m;
  return null;
}

export const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : null);


export function useInvalidateBoard() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    for (const k of ["board", "trips", "trip", "vehicles", "vehicle", "advances"]) void qc.invalidateQueries({ queryKey: [tenant, k] });
  };
}

export function BoardDriverDialog({ vehicle, onClose }: { vehicle: VehicleDetail; onClose: () => void }) {
  const invalidate = useInvalidateBoard();
  return (
    <AssignDriverDialog
      vehicle={vehicle}
      onClose={() => {
        invalidate();
        onClose();
      }}
    />
  );
}

/** Start / reached / unloaded / cancel: one confirmation, with the KM reading where it helps. */
export function MoveDialog({ row, move, onClose }: { row: BoardRow; move: TripMove; onClose: () => void }) {
  const invalidate = useInvalidateBoard();
  const spec = MOVE[move];
  const [km, setKm] = useState("");
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () =>
      api<TripDetail>(`/trips/${row.trip!.id}/${move}`, {
        method: "POST",
        body: { version: row.trip!.version, ...(km.trim() ? { odometerKm: km.trim() } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) },
      }),
    onSuccess: () => {
      invalidate();
      toast.success(`${row.registrationNumber}: ${spec.label.toLowerCase()}`);
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const lastKm = row.odometerKm;
  const kmInvalid = !!km.trim() && (!/^\d{1,7}(\.\d)?$/.test(km.trim()) || (lastKm !== null && Number(km) < lastKm));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {spec.title} · {row.registrationNumber}
          </DialogTitle>
          <DialogDescription>
            {row.trip?.origin} → {row.trip?.destination}
            {row.driver ? ` · ${row.driver.name}` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate();
          }}
        >
          {spec.km && (
            <Field
              label={`${spec.km === "start" ? "Opening" : "Closing"} KM (optional)`}
              error={kmInvalid ? (lastKm !== null && Number(km) < lastKm ? `Last reading was ${formatInt(lastKm)} km` : "Enter whole kilometres") : undefined}
              hint={lastKm !== null ? `Last reading ${formatInt(lastKm)} km` : "Odometer reading, if the driver gave it"}
            >
              {(id, describedBy) => <TextInput id={id} aria-describedby={describedBy} inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value)} autoFocus />}
            </Field>
          )}
          {spec.reason && (
            <Field label="Reason">
              {(id) => <TextInput id={id} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Load cancelled by plant" autoFocus />}
            </Field>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Back
            </Button>
            <Button type="submit" variant={move === "cancel" ? "destructive" : "default"} disabled={m.isPending || kmInvalid || (spec.reason && reason.trim().length < 3)}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {spec.label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Where the truck is now and its KM reading (until GPS reports them). */
export function PositionDialog({ row, onClose }: { row: BoardRow; onClose: () => void }) {
  const invalidate = useInvalidateBoard();
  const f = useFormState({ location: row.location ?? "", odometerKm: "" });
  const m = useMutation({
    mutationFn: () =>
      api(`/board/vehicles/${row.vehicleId}/position`, {
        method: "PATCH",
        body: {
          version: row.vehicleVersion,
          ...(f.values.location.trim() && f.values.location.trim() !== row.location ? { location: f.values.location.trim() } : {}),
          ...(f.values.odometerKm.trim() ? { odometerKm: Number(f.values.odometerKm) } : {}),
        },
      }),
    onSuccess: () => {
      invalidate();
      toast.success(`${row.registrationNumber} updated`);
      onClose();
    },
    onError: f.fail,
  });
  const nothing = (!f.values.location.trim() || f.values.location.trim() === row.location) && !f.values.odometerKm.trim();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Update {row.registrationNumber}</DialogTitle>
          <DialogDescription>{row.location ? `Last place: ${row.location}, ${timeAgo(row.locationAt)}.` : "Where is the truck now?"}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate();
          }}
        >
          {f.formError && <p className="rounded-lg bg-destructive/8 px-3 py-2 text-sm text-status-critical">{f.formError}</p>}
          <Field label="Current place" error={f.errors.location}>
            {(id) => <TextInput id={id} list="board-places" value={f.values.location} onChange={f.set("location")} placeholder="e.g. Krishnagiri toll" autoFocus />}
          </Field>
          <Field label="KM reading" error={f.errors.odometerKm} hint={row.odometerKm !== null ? `Last reading ${formatInt(row.odometerKm)} km` : undefined}>
            {(id, describedBy) => <TextInput id={id} aria-describedby={describedBy} inputMode="numeric" value={f.values.odometerKm} onChange={f.set("odometerKm")} />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={m.isPending || nothing}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Give a free truck a load: its current driver goes with it (change the driver from the menu). */
export function LoadDialog({ row, onClose }: { row: BoardRow; onClose: () => void }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateBoard();
  const customers = useQuery({
    queryKey: [tenant, "customers", "options"],
    queryFn: async () => (await api<Page<{ id: string; name: string; code: string }>>("/customers", { query: { limit: 200 } })).items,
    staleTime: 5 * 60_000,
  });
  const f = useFormState({ customerId: "", origin: "", destination: "", lrNumber: "", freightAmount: "", loadingDate: localToday(), start: "", driverId: row.driver?.id ?? "" });
  // Active drivers of the fleet, for a replacement when the default driver is away.
  const drivers = useQuery({
    queryKey: [tenant, "drivers", "options", "fleet", row.vendorId],
    queryFn: async () => (await api<Page<{ id: string; name: string; code: string; phone: string; vehicle: { registrationNumber: string } | null }>>("/drivers", { query: { limit: 200, vendorId: row.vendorId, status: "active" } })).items,
    staleTime: 5 * 60_000,
  });
  const replacement = !!f.values.driverId && f.values.driverId !== row.driver?.id;
  const mrf = customers.data?.find((c) => c.name.toUpperCase() === "MRF");
  // Rate card for the lane being typed (debounced): shown under Freight and used when it is left blank.
  const [lane, setLane] = useState({ origin: "", destination: "" });
  useEffect(() => {
    const t = setTimeout(() => setLane({ origin: f.values.origin.trim(), destination: f.values.destination.trim() }), 350);
    return () => clearTimeout(t);
  }, [f.values.origin, f.values.destination]);
  const laneCustomer = f.values.customerId || mrf?.id || "";
  const rate = useQuery({
    queryKey: [tenant, "rates", "lookup", lane.origin, lane.destination, laneCustomer, f.values.loadingDate],
    queryFn: () => api<LaneRate | null>("/rates/lookup", { query: { origin: lane.origin, destination: lane.destination, on: f.values.loadingDate, ...(laneCustomer ? { customerId: laneCustomer } : {}) } }),
    enabled: lane.origin.length >= 2 && lane.destination.length >= 2,
    staleTime: 60_000,
  });
  const m = useMutation({
    mutationFn: () =>
      api<TripDetail>("/board/load", {
        method: "POST",
        body: {
          vehicleId: row.vehicleId,
          customerId: f.values.customerId || mrf?.id || undefined,
          origin: f.values.origin.trim(),
          destination: f.values.destination.trim(),
          lrNumber: f.values.lrNumber.trim() || undefined,
          freightAmount: f.values.freightAmount.trim() ? Number(f.values.freightAmount) : undefined,
          loadingDate: f.values.loadingDate,
          driverId: replacement ? f.values.driverId : undefined,
          start: f.values.start === "yes",
        },
      }),
    onSuccess: (t) => {
      invalidate();
      toast.success(`${t.code} · ${row.registrationNumber} loaded`);
      onClose();
    },
    onError: f.fail,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Load {row.registrationNumber}</DialogTitle>
          <DialogDescription>{row.driver ? `Driver: ${row.driver.name} (${formatPhone(row.driver.phone)})` : "No driver assigned yet."}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate();
          }}
        >
          {f.formError && <p className="rounded-lg bg-destructive/8 px-3 py-2 text-sm text-status-critical">{f.formError}</p>}
          <Field
            label="Driver for this trip"
            error={f.errors.driverId}
            hint={replacement ? `Replacement for this trip only. ${row.driver ? `${row.driver.name} stays the vehicle's default driver.` : ""}` : "The vehicle's default driver. Pick another if they are away."}
          >
            {(id) => (
              <SearchSelect
                id={id}
                value={f.values.driverId}
                loading={drivers.isLoading}
                placeholder="Choose a driver"
                options={(drivers.data ?? []).map((d) => ({
                  value: d.id,
                  label: d.id === row.driver?.id ? `${d.name} (default)` : d.name,
                  hint: [d.code, d.vehicle && d.id !== row.driver?.id ? `drives ${d.vehicle.registrationNumber}` : null].filter(Boolean).join(" · "),
                }))}
                onChange={(v) => f.setValue("driverId", v)}
              />
            )}
          </Field>
          <Field label="Customer" error={f.errors.customerId}>
            {(id) => (
              <SearchSelect
                id={id}
                value={f.values.customerId || mrf?.id || ""}
                loading={customers.isLoading}
                options={(customers.data ?? []).map((c) => ({ value: c.id, label: c.name, hint: c.code }))}
                onChange={(v) => f.setValue("customerId", v)}
              />
            )}
          </Field>
          <FormRow>
            <Field label="From" error={f.errors.origin ?? f.errors["stops.0.name"]}>
              {(id) => <TextInput id={id} list="board-places" value={f.values.origin} onChange={f.set("origin")} placeholder="Plant, e.g. MRF TCR" autoFocus />}
            </Field>
            <Field label="To" error={f.errors.destination ?? f.errors["stops.1.name"]}>
              {(id) => <TextInput id={id} list="board-places" value={f.values.destination} onChange={f.set("destination")} placeholder="e.g. SALEM FDC" />}
            </Field>
            <Field label="LR number (optional)" error={f.errors.lrNumber}>
              {(id) => <TextInput id={id} value={f.values.lrNumber} onChange={f.set("lrNumber")} />}
            </Field>
            <Field
              label="Freight ₹"
              error={f.errors.freightAmount}
              hint={
                rate.data
                  ? `Rate card ${formatMoney(rate.data.freight)} (net ${formatMoney(rate.data.netFreight)}) — used if left blank`
                  : lane.origin && lane.destination && !rate.isFetching
                    ? "No rate card for this lane"
                    : "Optional"
              }
            >
              {(id, d) => (
                <TextInput
                  id={id}
                  aria-describedby={d}
                  inputMode="decimal"
                  value={f.values.freightAmount}
                  onChange={f.set("freightAmount")}
                  placeholder={rate.data ? String(Number(rate.data.freight)) : undefined}
                />
              )}
            </Field>
            <Field label="Loading date" error={f.errors.loadingDate}>
              {(id) => <TextInput id={id} type="date" value={f.values.loadingDate} onChange={f.set("loadingDate")} />}
            </Field>
          </FormRow>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={f.values.start === "yes"} onChange={(e) => f.setValue("start", e.target.checked ? "yes" : "")} />
            <span>
              Truck has already left
              <span className="block text-xs text-muted-foreground">Starts the trip now (shows as in transit).</span>
            </span>
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={m.isPending || f.values.origin.trim().length < 2 || f.values.destination.trim().length < 2}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Create load
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
