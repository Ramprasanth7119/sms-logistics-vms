"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TripDetail } from "@vms/contracts";
import { destinationSummary } from "@vms/domain";
import { FileDown, FileSpreadsheet, Loader2, MapPinCheck, PackageCheck, PackageOpen } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Panel } from "@/components/common/page";
import { formatDuration, formatWhen, useInvalidateTrips } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api, downloadFile, errorMessage } from "@/lib/api/client";
import { useIsDesk, useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";

/** One line for a list row or card: "Reached 14:05 · unloading 14:20 to 15:40". */
export function reachedLine(t: { arrivedAt: string | null; unloadStartedAt?: string | null; unloadFinishedAt?: string | null }): string | null {
  if (!t.arrivedAt) return null;
  const parts = [`Reached destination at ${formatWhen(t.arrivedAt)}`];
  if (t.unloadStartedAt) parts.push(t.unloadFinishedAt ? `unloaded ${formatWhen(t.unloadStartedAt)} to ${formatWhen(t.unloadFinishedAt)}` : `unloading since ${formatWhen(t.unloadStartedAt)}`);
  return parts.join(" · ");
}

/** Where the truck reached its destination, with the two unloading times and the buttons to record them. */
export function DestinationPanel({ trip }: { trip: TripDetail }) {
  const can = useCan();
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const invalidate = useInvalidateTrips();
  const d = destinationSummary(trip.stops, trip.arrivedAt);
  const drop = [...trip.stops].reverse().find((s) => s.kind === "drop");
  const m = useMutation({
    mutationFn: (action: "unload_start" | "unload_end") => api<TripDetail>(`/trips/${trip.id}/stops/${drop!.id}`, { method: "POST", body: { action } }),
    onSuccess: (saved, action) => {
      qc.setQueryData([tenant, "trip", saved.id], saved);
      invalidate();
      toast.success(action === "unload_start" ? "Unloading start recorded" : "Unloading finish recorded");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!d || !d.reachedAt) return null;
  const open = trip.status === "arrived" || trip.status === "running";
  const allowed = can("trip.complete") || can("trip.start");
  return (
    <Panel title="Destination" description={d.name}>
      <div className="grid gap-3 text-sm">
        <p className="flex items-center gap-2 font-medium">
          <MapPinCheck className="size-4 text-status-good" aria-hidden />
          Reached destination at {formatWhen(d.reachedAt)}
          {d.reachedBy === "gps" && <span className="text-xs font-normal text-muted-foreground">(from GPS)</span>}
        </p>
        <dl className="grid grid-cols-2 gap-3">
          <div>
            <dt className="text-[0.8125rem] text-ink-3">Unloading started</dt>
            <dd className="num">{formatWhen(d.unloadStartedAt)}</dd>
          </div>
          <div>
            <dt className="text-[0.8125rem] text-ink-3">Unloading finished</dt>
            <dd className="num">{formatWhen(d.unloadFinishedAt)}</dd>
          </div>
        </dl>
        {d.unloadingMinutes !== null && <p className="text-muted-foreground">Unloading took {formatDuration(d.unloadingMinutes)}.</p>}
        {open && allowed && drop && (
          <div className="flex flex-wrap gap-2 print:hidden">
            {!d.unloadStartedAt && (
              <Button size="sm" variant="outline" disabled={m.isPending} onClick={() => m.mutate("unload_start")}>
                {m.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <PackageOpen aria-hidden />} Unloading started
              </Button>
            )}
            {d.unloadStartedAt && !d.unloadFinishedAt && (
              <Button size="sm" disabled={m.isPending} onClick={() => m.mutate("unload_end")}>
                {m.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <PackageCheck aria-hidden />} Unloading finished
              </Button>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

/** Download this one trip's report as PDF or Excel. */
export function ReportButtons({ trip }: { trip: Pick<TripDetail, "id" | "code"> }) {
  const can = useCan();
  const desk = useIsDesk();
  const [busy, setBusy] = useState<"pdf" | "xlsx" | null>(null);
  const run = async (format: "pdf" | "xlsx") => {
    setBusy(format);
    try {
      await downloadFile(`/trips/${trip.id}/report`, { format }, `VMS_Trip_${trip.code}.${format}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  // GET /trips/:id/report needs trip.read, and is not open to a Trip Desk.
  if (!can("trip.read") || desk) return null;
  return (
    <>
      <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => run("pdf")}>
        {busy === "pdf" ? <Loader2 className="animate-spin" aria-hidden /> : <FileDown aria-hidden />} Download report
      </Button>
      <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => run("xlsx")}>
        {busy === "xlsx" ? <Loader2 className="animate-spin" aria-hidden /> : <FileSpreadsheet aria-hidden />} Excel
      </Button>
    </>
  );
}
