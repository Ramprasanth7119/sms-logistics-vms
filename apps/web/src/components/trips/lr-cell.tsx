"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TripListItem } from "@vms/contracts";
import { Loader2, Paperclip, Pencil, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { uploadFile } from "@/lib/upload";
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

/** The LR number saved but its copy did not upload (or neither saved): said apart from other errors. */
class CopyFailed extends Error {
  constructor(
    message: string,
    readonly saved: boolean,
  ) {
    super(message);
  }
}

function LrDialog({ trip, onClose }: { trip: Pick<TripListItem, "id" | "code" | "lrNumber" | "version">; onClose: () => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const [value, setValue] = useState(trip.lrNumber ?? "");
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Once the number is saved, a retry after a failed upload must not save it again (its version moved on).
  const numberSaved = useRef(false);
  const clean = value.trim().toUpperCase();
  const refresh = () => {
    for (const k of ["trips", "trip", "board", "vehicles", "vehicle"]) void qc.invalidateQueries({ queryKey: [tenant, k] });
  };
  const m = useMutation({
    mutationFn: async () => {
      if (!numberSaved.current && clean !== (trip.lrNumber ?? "")) {
        await api(`/trips/${trip.id}`, { method: "PATCH", body: { lrNumber: clean || null, version: trip.version } });
        numberSaved.current = true;
        refresh();
      }
      if (copy) {
        try {
          await uploadFile("trip", trip.id, copy);
        } catch (e) {
          throw new CopyFailed(errorMessage(e), numberSaved.current);
        }
        void qc.invalidateQueries({ queryKey: [tenant, "trip", trip.id, "lr-copies"] });
      }
    },
    onSuccess: () => {
      refresh();
      toast.success(copy ? `LR ${clean || "copy"} saved on ${trip.code}, with the copy` : clean ? `LR ${clean} saved on ${trip.code}` : `LR removed from ${trip.code}`);
      onClose();
    },
    onError: (e) => setError(e instanceof CopyFailed ? `${e.saved ? `LR ${clean} was saved, but` : "The"} copy was not uploaded: ${e.message}. Choose the file and press Save again.` : errorMessage(e)),
  });
  const unchanged = clean === (trip.lrNumber ?? "") && !copy;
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
          <div className="grid gap-1.5">
            <input
              ref={fileInput}
              type="file"
              className="sr-only"
              aria-label="LR copy file"
              accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
              onChange={(e) => {
                setCopy(e.target.files?.[0] ?? null);
                setError(null);
              }}
            />
            <Button type="button" variant="outline" onClick={() => fileInput.current?.click()}>
              <Paperclip aria-hidden /> {copy ? "Change LR copy" : "Attach LR copy"} <span className="font-normal text-muted-foreground">(optional)</span>
            </Button>
            {copy && <p className="truncate text-xs text-ink-3">{copy.name}</p>}
          </div>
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
