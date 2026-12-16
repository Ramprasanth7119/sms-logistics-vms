"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TripListItem } from "@vms/contracts";
import { Loader2, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { cn } from "@/lib/utils";

/**
 * LR number on the trips list: shows it, or an "Add LR" chip, and edits it in a small dialog
 * without opening the trip. Works inside a clickable row (it stops the row from navigating).
 */
export function LrCell({ trip, className }: { trip: Pick<TripListItem, "id" | "code" | "lrNumber" | "version" | "status">; className?: string }) {
  const can = useCan();
  const [open, setOpen] = useState(false);
  const editable = can("trip.update") && trip.status !== "cancelled";
  const stop = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  if (!editable) return <span className={className}>{trip.lrNumber ? `LR ${trip.lrNumber}` : "No LR yet"}</span>;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          stop(e);
          setOpen(true);
        }}
        className={cn(
          "inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 text-xs font-medium",
          trip.lrNumber ? "-ml-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" : "border border-dashed border-primary/60 text-primary hover:bg-primary/10",
          className,
        )}
        aria-label={trip.lrNumber ? `Edit LR number ${trip.lrNumber}` : `Add LR number to ${trip.code}`}
      >
        {trip.lrNumber ? (
          <>
            LR {trip.lrNumber} <Pencil className="size-3" aria-hidden />
          </>
        ) : (
          <>
            <Plus className="size-3" aria-hidden /> Add LR
          </>
        )}
      </button>
      {open && (
        // The dialog is portalled, but React events still bubble to the row, so stop them there too.
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <LrDialog trip={trip} onClose={() => setOpen(false)} />
        </span>
      )}
    </>
  );
}

function LrDialog({ trip, onClose }: { trip: Pick<TripListItem, "id" | "code" | "lrNumber" | "version">; onClose: () => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const [value, setValue] = useState(trip.lrNumber ?? "");
  const [error, setError] = useState<string | null>(null);
  const clean = value.trim().toUpperCase();
  const m = useMutation({
    mutationFn: () => api(`/trips/${trip.id}`, { method: "PATCH", body: { lrNumber: clean || null, version: trip.version } }),
    onSuccess: () => {
      for (const k of ["trips", "trip", "board", "vehicles", "vehicle"]) void qc.invalidateQueries({ queryKey: [tenant, k] });
      toast.success(clean ? `LR ${clean} saved on ${trip.code}` : `LR removed from ${trip.code}`);
      onClose();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const unchanged = clean === (trip.lrNumber ?? "");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{trip.lrNumber ? "Change LR number" : "Add LR number"}</DialogTitle>
          <DialogDescription>Trip {trip.code}. The LR (lorry receipt) number printed on the consignment note.</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            if (clean.length > 0 && clean.length < 2) return setError("Enter the full LR number");
            m.mutate();
          }}
          className="grid gap-3"
        >
          <Field label="LR number" error={error ?? undefined} hint={!error ? "Letters and numbers, e.g. 24170" : undefined}>
            {(id, d) => (
              <TextInput
                id={id}
                aria-describedby={d}
                autoFocus
                autoComplete="off"
                autoCapitalize="characters"
                enterKeyHint="done"
                maxLength={40}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value.replace(/[^\w\-/ ]/g, ""));
                  setError(null);
                }}
                placeholder="24170"
              />
            )}
          </Field>
          <DialogFooter className="gap-2 max-sm:flex-col-reverse">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={m.isPending || unchanged}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />} Save LR
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
