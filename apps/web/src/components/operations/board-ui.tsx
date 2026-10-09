"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BOARD_STATUS_LABELS, type BoardRow, type TripDetail, type VehicleDetail } from "@vms/contracts";
import { CircleDot, Loader2, MapPinCheck, Navigation, PackageCheck, PackageOpen, Play, UserX, Wrench, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { AssignDriverDialog } from "@/components/fleet/vehicle-dialogs";
import { CreateTripDialog } from "@/components/trips/create-trip-dialog";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatInt, formatMoney } from "@/lib/format";
import { useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";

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

/** Give a free truck a load: the Create trip form with this truck chosen (its driver comes with it). */
export function LoadDialog({ row, onClose }: { row: BoardRow; onClose: () => void }) {
  return <CreateTripDialog open vehicle={row} onClose={onClose} />;
}

/**
 * This month's advances for the truck's driver (requested or paid; rejected and cancelled left out),
 * with one payment status under the amount: Pending while any of them is not paid yet, otherwise Paid
 * (hover for the paid / pending split). "Pending" means waiting for payment, not a settlement balance.
 */
export function AdvancesMonth({ row, align = "end" }: { row: BoardRow; align?: "start" | "end" }) {
  const paid = Number(row.advancesThisMonth);
  const pending = Number(row.advancesPending ?? 0);
  const pendingCount = row.advancesPendingCount ?? 0;
  const paidCount = row.advancesPaidCount ?? 0;
  if (!paid && !pending) return <span className="text-muted-foreground">—</span>;
  const title = [
    `Advances this month${row.driver ? ` for ${row.driver.name}` : ""}`,
    paid ? `paid ${formatMoney(String(paid))} (${paidCount})` : null,
    pending ? `pending ${formatMoney(String(pending))} (${pendingCount})` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span className={cn("inline-flex flex-col gap-0.5", align === "end" ? "items-end" : "items-start")} title={title}>
      <span className="font-medium tabular-nums">{formatMoney(String(paid + pending))}</span>
      {/* one label: Pending while anything this month is unpaid, otherwise Paid (the split is in the tooltip) */}
      {pending ? (
        <span className="rounded bg-status-warning/15 px-1.5 text-[0.7rem] font-semibold text-status-warning">Pending</span>
      ) : (
        <span className="rounded bg-status-good/12 px-1.5 text-[0.7rem] font-semibold text-status-good">Paid</span>
      )}
    </span>
  );
}
