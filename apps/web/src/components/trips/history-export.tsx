"use client";

import { useQuery } from "@tanstack/react-query";
import type { Page, TripListItem } from "@vms/contracts";
import { FileDown, Loader2, Printer } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { TextInput } from "@/components/common/field";
import { formatWhen } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { choiceFilter } from "@/lib/sheet/client-choice";
import { api, downloadFile, errorMessage, fetchFile } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

type Action = "pdf" | "print";
type Mode = "latest" | "all" | "pick";

/** Most trips in one report (the API's page size). */
const MAX = 200;

/**
 * Print / Download PDF for the Trip History list: the latest five, every trip matching the
 * History filters (and an optional period), or trips picked one by one. The PDF is made by the
 * server from the trips the user can see; printing opens that same PDF in the print dialog.
 */
export function TripHistoryExport({ search, customerId }: { search: string; customerId: string }) {
  const [action, setAction] = useState<Action | null>(null);
  return (
    <>
      <Button variant="outline" onClick={() => setAction("print")}>
        <Printer aria-hidden /> Print
      </Button>
      <Button variant="outline" onClick={() => setAction("pdf")}>
        <FileDown aria-hidden /> Download PDF
      </Button>
      {action && <ExportDialog action={action} search={search} customerId={customerId} onClose={() => setAction(null)} />}
    </>
  );
}

function ExportDialog({ action, search, customerId, onClose }: { action: Action; search: string; customerId: string; onClose: () => void }) {
  const tenant = useTenantKey();
  const today = localToday();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [mode, setMode] = useState<Mode>("latest");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Action | null>(null);

  // the trips matching the History filters and the period, newest first
  const query = {
    view: "history",
    search: search || undefined,
    ...choiceFilter(customerId),
    from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
    to: to ? new Date(new Date(`${to}T00:00:00`).getTime() + 86_400_000).toISOString() : undefined,
  };
  const list = useQuery({
    queryKey: [tenant, "trips", "history-export", query],
    queryFn: () => api<Page<TripListItem>>("/trips", { query: { ...query, limit: MAX } }),
  });
  const trips = useMemo(() => list.data?.items ?? [], [list.data]);
  const more = !!list.data?.nextCursor;

  const ids =
    mode === "latest" ? trips.slice(0, 5).map((t) => t.id) : mode === "all" ? trips.map((t) => t.id) : trips.filter((t) => picked.has(t.id)).map((t) => t.id);
  const count = ids.length;

  const run = async (what: Action) => {
    setBusy(what);
    try {
      const params = { ids: ids.join(","), from: from || undefined, to: to || undefined };
      const name = `VMS_MRF_Trip_History_${today}.pdf`;
      if (what === "pdf") {
        await downloadFile("/trips/history/pdf", params, name);
        toast.success(`PDF downloaded (${count} trip${count === 1 ? "" : "s"})`);
      } else {
        const { blob } = await fetchFile("/trips/history/pdf", params, name);
        printPdf(blob);
      }
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const options: { value: Mode; label: string; hint: string }[] = [
    { value: "latest", label: "Latest 5 trips", hint: "The five most recent trips in the list" },
    { value: "all", label: "All filtered trips", hint: more ? `The latest ${MAX} matching trips` : `${trips.length} trip${trips.length === 1 ? "" : "s"} matching the filters` },
    { value: "pick", label: "Choose trips", hint: "Tick the trips to include" },
  ];

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          "max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none",
          "sm:max-h-[min(92dvh,46rem)] sm:max-w-xl",
        )}
      >
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle>{action === "print" ? "Print trip history" : "Download trip history"}</DialogTitle>
          <DialogDescription>An A4 report with five trips to a page.{search || customerId ? " The search and client filter of the list apply." : ""}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto px-6 pt-1 pb-5">
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1.5 text-[0.8125rem] font-medium text-ink-2">
              From
              <TextInput type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className="h-10" />
            </label>
            <label className="grid gap-1.5 text-[0.8125rem] font-medium text-ink-2">
              To
              <TextInput type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} className="h-10" />
            </label>
          </div>

          <fieldset className="grid gap-2">
            <legend className="mb-2 text-[0.9375rem] font-semibold">Trips to include</legend>
            {options.map((o) => (
              <label
                key={o.value}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors duration-[120ms]",
                  mode === o.value ? "border-foreground bg-card" : "border-transparent bg-surface-inset hover:border-line-strong",
                )}
              >
                <input type="radio" name="trip-export-mode" value={o.value} checked={mode === o.value} onChange={() => setMode(o.value)} className="mt-1 accent-[var(--brand)]" />
                <span className="grid">
                  <span className="text-sm font-semibold">{o.label}</span>
                  <span className="text-[0.8125rem] text-ink-3">{o.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>

          {mode === "pick" && trips.length > 0 && (
            <div className="grid gap-2">
              <div className="flex items-center justify-between text-[0.8125rem] text-ink-3">
                <span>
                  {picked.size} of {trips.length} ticked
                </span>
                <span className="flex gap-3">
                  <button type="button" className="min-h-9 rounded-full font-medium text-foreground underline underline-offset-2 hover:text-ink-2" onClick={() => setPicked(new Set(trips.map((t) => t.id)))}>
                    Tick all
                  </button>
                  <button type="button" className="min-h-9 rounded-full font-medium text-foreground underline underline-offset-2 hover:text-ink-2" onClick={() => setPicked(new Set())}>
                    Clear
                  </button>
                </span>
              </div>
              <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-xl bg-surface-inset" aria-label="Trips">
                {trips.map((t) => (
                  <li key={t.id}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2 hover:bg-[var(--row-hover)]">
                      <input type="checkbox" checked={picked.has(t.id)} onChange={() => toggle(t.id)} className="accent-[var(--brand)]" />
                      <span className="grid min-w-0 flex-1">
                        <span className="truncate text-sm font-medium">
                          {t.vehicle ? formatRegistration(t.vehicle.registrationNumber) : "No vehicle"} · {t.origin.short ?? t.origin.name} → {t.destination.short ?? t.destination.name}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                          {t.code}
                          {t.lrNumber ? ` · LR ${t.lrNumber}` : ""} · {formatWhen(t.completedAt ?? t.startedAt ?? t.plannedDepartureAt)}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {list.isPending ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Finding trips…
            </p>
          ) : list.isError ? (
            <p role="alert" className="text-sm text-status-critical">
              {errorMessage(list.error)}
            </p>
          ) : trips.length === 0 ? (
            <p role="status" className="rounded-xl bg-surface-inset px-4 py-3 text-sm text-ink-3">
              No trips in the history match these filters{from || to ? " and dates" : ""}. Change the period or clear the search to export.
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-6 py-4">
          <p className="text-sm text-ink-3" aria-live="polite">
            <span className="num font-semibold text-foreground">{count}</span> trip{count === 1 ? "" : "s"} selected
            {count > 0 && ` · ${Math.ceil(count / 5)} page${Math.ceil(count / 5) === 1 ? "" : "s"}`}
          </p>
          <div className="flex gap-2">
            <Button variant={action === "pdf" ? "outline" : "default"} disabled={!count || !!busy} onClick={() => void run("print")}>
              {busy === "print" ? <Loader2 className="animate-spin" aria-hidden /> : <Printer aria-hidden />} Print
            </Button>
            <Button variant={action === "pdf" ? "default" : "outline"} disabled={!count || !!busy} onClick={() => void run("pdf")}>
              {busy === "pdf" ? <Loader2 className="animate-spin" aria-hidden /> : <FileDown aria-hidden />} Download PDF
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Opens the browser's print dialog for the PDF (the app's screen is not printed); a new tab if that is blocked. */
function printPdf(blob: Blob) {
  const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0";
  frame.src = url;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      window.open(url, "_blank", "noopener");
    }
  };
  document.body.append(frame);
  setTimeout(() => {
    frame.remove();
    URL.revokeObjectURL(url);
  }, 120_000);
}
