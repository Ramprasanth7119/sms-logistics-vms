"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BOARD_STATUS_LABELS, type BoardRow, type TripDetail, type VehicleDetail } from "@vms/contracts";
import { CircleDot, Loader2, MapPinCheck, Navigation, PackageCheck, PackageOpen, Play, UserX, Wrench, XCircle } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Field, FormError, TextInput } from "@/components/common/field";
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
import { tenantTimeZone } from "@/lib/dates";

/**
 * Board pieces shared by the daily board and Vehicle 360: the status styles, the next lifecycle
 * step of a truck, and the quick dialogs (start / reached / unloaded / cancel, place & KM, load,
 * change driver). Every dialog refreshes the board, trips, vehicles and advances afterwards.
 */

export const BOARD_STATUS = {
  waiting_loading: { label: BOARD_STATUS_LABELS.waiting_loading, icon: PackageOpen, cls: "tone-info" },
  in_transit: { label: BOARD_STATUS_LABELS.in_transit, icon: Navigation, cls: "tone-moving" },
  waiting_unloading: { label: BOARD_STATUS_LABELS.waiting_unloading, icon: MapPinCheck, cls: "tone-warning" },
  available: { label: BOARD_STATUS_LABELS.available, icon: CircleDot, cls: "tone-good" },
  no_driver: { label: BOARD_STATUS_LABELS.no_driver, icon: UserX, cls: "tone-critical" },
  maintenance: { label: BOARD_STATUS_LABELS.maintenance, icon: Wrench, cls: "tone-neutral" },
};

export type TripMove = "dispatch" | "start" | "arrive" | "complete" | "cancel";
/** The trip steps a row can take, named for what happened, with what follows (shown before confirming). */
export const MOVE: Record<TripMove, { label: string; confirm?: string; title: string; done: string; icon: typeof Play; next: string; km?: "start" | "end"; reason?: boolean }> = {
  dispatch: { label: "Dispatch", title: "Dispatch", done: "dispatched", icon: Play, next: "The truck is sent for loading; start the trip once it is loaded." },
  start: { label: "Start", title: "Start the trip", done: "trip started", icon: Play, km: "start", next: "The truck is loaded and leaves: it moves to In transit." },
  arrive: { label: "Moving", confirm: "Arrived", title: "Record arrival at the destination", done: "arrived", icon: MapPinCheck, next: "The truck has reached the destination: it moves to Waiting for unloading." },
  complete: { label: "Arrived", confirm: "Unloaded", title: "Unloaded — complete the trip", done: "unloaded, trip completed", icon: PackageCheck, km: "end", next: "The trip is closed and moves to Trip History; the truck shows as No load, ready for the next trip." },
  cancel: { label: "Cancel trip", title: "Cancel this trip", done: "trip cancelled", icon: XCircle, reason: true, next: "The trip is cancelled and the truck is free again. This cannot be undone." },
};

/** The permission each step needs (the server checks it again). */
export const MOVE_PERMISSION: Record<TripMove, "trip.start" | "trip.assign" | "trip.complete" | "trip.cancel"> = {
  dispatch: "trip.assign",
  start: "trip.start",
  arrive: "trip.complete",
  complete: "trip.complete",
  cancel: "trip.cancel",
};

/** The one next step of the truck's trip, from the actions its status allows (loading is not a separate step: a trip starts from assigned). */
export function primaryMove(r: BoardRow): TripMove | null {
  const next = r.trip?.nextActions ?? [];
  for (const m of ["start", "arrive", "complete", "dispatch"] as const) if (next.includes(m)) return m;
  return null;
}

/** Completing needs the LR copy: true when the truck's next step is Complete and no copy is on file. */
export const lrCopyMissing = (r: BoardRow, move: TripMove | null) => move === "complete" && !!r.trip && !r.trip.hasLrCopy;
/** The trip page, at the LR copy upload. */
export const lrCopyHref = (r: BoardRow) => `/trips/view?id=${r.trip!.id}#lr-copy`;

/** Trip stages the application records, in order. */
const STAGES = [
  { label: "Assigned", at: (r: BoardRow) => r.trip?.loadingAt ?? null },
  { label: "In transit", at: (r: BoardRow) => r.trip?.startedAt ?? null },
  { label: "Arrived", at: (r: BoardRow) => r.trip?.reachedAt ?? null },
  { label: "Completed", at: () => null },
] as const;
const STAGE_OF: Partial<Record<BoardRow["status"], number>> = { waiting_loading: 0, in_transit: 1, waiting_unloading: 2 };

/** The truck is on a trip that is assigned, under way or arrived (so it has a progress to show). */
export const onTrip = (r: BoardRow) => !!r.trip && STAGE_OF[r.status] !== undefined;

/**
 * Where the truck's trip is: Assigned → In transit → Arrived → Completed, as four short segments, with
 * the board status in the client's words and since when. A trip on hold says so (it keeps its stage).
 */
export function TripProgress({ row }: { row: BoardRow }) {
  const i = STAGE_OF[row.status];
  if (!row.trip || i === undefined) return <span className="text-xs text-muted-foreground">—</span>;
  const held = row.trip.status === "on_hold";
  const since = shortDate(STAGES[i]!.at(row));
  return (
    <div className="grid min-w-36 gap-1" role="img" aria-label={`Trip progress: ${STAGES[i]!.label}${held ? ", on hold" : ""}, step ${i + 1} of ${STAGES.length}`} title={STAGES.map((s) => s.label).join(" → ")}>
      <div className="flex gap-[3px]" aria-hidden>
        {STAGES.map((s, k) => (
          <span key={s.label} className={cn("h-2 flex-1 rounded-full", k <= i ? (k === i && held ? "bg-status-warning" : "bg-brand") : "vms-hatch")} />
        ))}
      </div>
      <p className="text-xs">
        <span className="font-medium">{held ? "On hold" : BOARD_STATUS_LABELS[row.status]}</span>
        {since && <span className="text-ink-3"> · {since}</span>}
      </p>
    </div>
  );
}

export const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: tenantTimeZone() }) : null);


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
  // a second click before the first re-render must not send the step twice (the server would refuse it: 409)
  const sent = useRef(false);
  const m = useMutation({
    mutationFn: () =>
      api<TripDetail>(`/trips/${row.trip!.id}/${move}`, {
        method: "POST",
        body: { version: row.trip!.version, ...(km.trim() ? { odometerKm: km.trim() } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) },
      }),
    onSuccess: () => {
      invalidate();
      toast.success(`${row.registrationNumber}: ${spec.done}`);
      onClose();
    },
    onError: (e) => {
      sent.current = false;
      toast.error(errorMessage(e));
    },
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
            if (sent.current) return;
            sent.current = true;
            m.mutate();
          }}
        >
          {lrCopyMissing(row, move) ? (
            <p className="tone-warning rounded-2xl px-4 py-3 text-sm">
              Add the LR copy first. <Link href={lrCopyHref(row)} className="font-medium underline">Open the trip to upload it</Link>
            </p>
          ) : (
            <p className={cn("rounded-2xl px-4 py-3 text-sm", move === "cancel" ? "tone-critical" : "bg-surface-inset text-ink-2")}>{spec.next}</p>
          )}
          {spec.km && (
            <Field
              label={`${spec.km === "start" ? "Opening" : "Closing"} KM (optional)`}
              error={kmInvalid ? (lastKm !== null && Number(km) < lastKm ? `Last reading was ${formatInt(lastKm)} km` : "Enter kilometres, like 120450 or 120450.5") : undefined}
              hint={lastKm !== null ? `Last reading ${formatInt(lastKm)} km` : "Odometer reading, if the driver gave it"}
            >
              {(id, describedBy) => <TextInput id={id} aria-describedby={describedBy} inputMode="decimal" value={km} onChange={(e) => setKm(e.target.value)} autoFocus />}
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
            <Button type="submit" variant={move === "cancel" ? "destructive" : "default"} disabled={m.isPending || kmInvalid || lrCopyMissing(row, move) || (spec.reason && reason.trim().length < 3)}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {spec.confirm ?? spec.label}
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
          {f.formError && <FormError>{f.formError}</FormError>}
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
      <span className="num font-medium">{formatMoney(String(paid + pending))}</span>
      {/* one label: Pending while anything this month is unpaid, otherwise Paid (the split is in the tooltip) */}
      {pending ? (
        <span className="tone-warning inline-flex h-[1.375rem] items-center rounded-full px-2.5 text-xs font-semibold">Pending</span>
      ) : (
        <span className="tone-good inline-flex h-[1.375rem] items-center rounded-full px-2.5 text-xs font-semibold">Paid</span>
      )}
    </span>
  );
}
