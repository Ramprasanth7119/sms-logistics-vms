"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IMPORT_SHEET_LABELS, IMPORT_SHEETS, type ImportResult, type ImportSheet, type Page } from "@vms/contracts";
import { CheckCircle2, FileSpreadsheet, FileUp, Loader2, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { cn } from "@/lib/utils";

/**
 * Daily Excel feed: choose the sheet type, pick the file, read the preview (every row and what will
 * happen to it), then confirm. Rows already imported are recognised, so the same day's file can be
 * uploaded again after more rows are added — only the new ones are saved.
 */

const HELP: Record<ImportSheet, string> = {
  bookings: "Today Booking: trips with LR, consignor, origin → destination, vehicle, freight and charges. The trip advance becomes a paid advance.",
  indents: "Indent sheet: MRF loads. PLACED rows become loads assigned to the vehicle (waiting for loading); PENDING rows wait for a vehicle.",
  trucks: "Truck list: vehicle number, driver name and mobile. A different driver for a truck ends the old assignment.",
  rates: "Freight rate card (the FG Freight sheet): Source, Destination, Total Freight, Loading, Unloading, Market Freight, Transit Time. A month in the headings (e.g. Jun'26) sets the date the rates apply from.",
};

const OUTCOME = {
  created: { label: "New", cls: "bg-status-good/12 text-status-good" },
  updated: { label: "Updated", cls: "bg-[var(--series-1)]/15 text-[var(--series-1)]" },
  unchanged: { label: "Already in", cls: "bg-muted text-muted-foreground" },
  skipped: { label: "Skipped", cls: "bg-status-critical/12 text-status-critical" },
};

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export default function ImportsPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState<ImportSheet>("bookings");
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [rateCustomer, setRateCustomer] = useState("");
  const [rateFrom, setRateFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
  });
  const customers = useQuery({
    queryKey: [tenant, "customers", "options"],
    queryFn: async () => (await api<Page<{ id: string; name: string; code: string }>>("/customers", { query: { limit: 200 } })).items,
    enabled: sheet === "rates",
    staleTime: 5 * 60_000,
  });
  const customerId = rateCustomer || customers.data?.find((c) => c.name.toUpperCase() === "MRF")?.id || "";

  const history = useQuery({
    queryKey: [tenant, "imports"],
    queryFn: () => api<{ items: { id: string; sheet: ImportSheet; fileName: string; counts: ImportResult["counts"]; importedBy: string | null; importedAt: string }[] }>("/imports"),
    enabled: can("data.import"),
  });

  const run = useMutation({
    mutationFn: ({ dryRun, upload }: { dryRun: boolean; upload: { name: string; content: string } }) =>
      api<ImportResult>("/imports", {
        method: "POST",
        body: { sheet, fileName: upload.name, contentBase64: upload.content, dryRun, ...(sheet === "rates" ? { customerId: customerId || undefined, effectiveFrom: rateFrom } : {}) },
      }),
    onSuccess: (r) => {
      if (r.dryRun) {
        setPreview(r);
        return;
      }
      toast.success(`${r.fileName}: ${r.counts.created} new, ${r.counts.updated} updated`);
      for (const k of ["board", "trips", "vehicles", "drivers", "advances", "finance", "imports", "customers", "vendors", "rates"]) void qc.invalidateQueries({ queryKey: [tenant, k] });
      setPreview(null);
      setFile(null);
      if (input.current) input.current.value = "";
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const pick = async (f: File | undefined) => {
    setPreview(null);
    if (!f) return setFile(null);
    if (!/\.xlsx$/i.test(f.name)) {
      toast.error("Choose the .xlsx file (save older .xls files as .xlsx first).");
      return;
    }
    if (f.size > 5 * 1024 * 1024) {
      toast.error("The file is larger than 5 MB.");
      return;
    }
    const next = { name: f.name, content: await toBase64(f) };
    setFile(next);
    // Preview straight away: one less click.
    run.mutate({ dryRun: true, upload: next });
  };

  if (!can("data.import")) {
    return (
      <>
        <PageHeader title="Import data" />
        <div className="vms-card">
          <EmptyState icon={FileSpreadsheet} title="No access" text="Ask an administrator for the data import permission." />
        </div>
      </>
    );
  }

  const changes = preview ? preview.counts.created + preview.counts.updated : 0;
  const rows = preview ? (onlyIssues ? preview.rows.filter((r) => r.outcome !== "unchanged") : preview.rows) : [];

  return (
    <>
      <PageHeader title="Import data" description="Upload today's Excel sheets. You see exactly what will change before anything is saved." />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Panel title="1 · Choose the sheet and file">
          <FilterChips
            label="Sheet"
            value={sheet}
            onChange={(v) => {
              setSheet(v);
              setPreview(null);
              setFile(null);
              if (input.current) input.current.value = "";
            }}
            options={IMPORT_SHEETS.filter((s) => s !== "rates" || can("rate.manage")).map((s) => ({ value: s, label: IMPORT_SHEET_LABELS[s] }))}
          />
          <p className="mt-3 text-sm text-muted-foreground">{HELP[sheet]}</p>
          {sheet === "rates" && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Rates agreed with">
                {(id) => (
                  <NativeSelect id={id} value={customerId} onChange={(e) => setRateCustomer(e.target.value)}>
                    <option value="">Any customer</option>
                    {customers.data?.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
              <Field label="Apply from" hint="Used when the sheet's headings have no month">
                {(id, describedBy) => <TextInput id={id} aria-describedby={describedBy} type="date" value={rateFrom} onChange={(e) => setRateFrom(e.target.value)} />}
              </Field>
            </div>
          )}
          <label
            className={cn(
              "mt-4 flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-border px-4 py-8 text-center transition-colors hover:border-primary hover:bg-brand-soft/40",
              file && "border-primary/50",
            )}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void pick(e.dataTransfer.files[0]);
            }}
          >
            <FileUp className="size-7 text-primary" aria-hidden />
            <span className="font-medium">{file ? file.name : "Choose or drop the .xlsx file"}</span>
            <span className="text-xs text-muted-foreground">Up to 5 MB · the first sheet with the right headings is read</span>
            <input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" onChange={(e) => void pick(e.target.files?.[0])} />
          </label>

          {run.isPending && (
            <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> {run.variables?.dryRun === false ? "Saving…" : "Reading the file…"}
            </p>
          )}

          {preview && (
            <div className="mt-5">
              <h2 className="text-[0.95rem] font-semibold">2 · Check the preview</h2>
              <div className="mt-2 flex flex-wrap gap-2 text-sm">
                {(Object.keys(OUTCOME) as (keyof typeof OUTCOME)[]).map((k) => (
                  <span key={k} className={cn("rounded-full px-2.5 py-0.5 font-medium", OUTCOME[k].cls)}>
                    {preview.counts[k]} {OUTCOME[k].label.toLowerCase()}
                  </span>
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />
                Hide rows that are already in
              </label>
              <div className="mt-2 max-h-[50dvh] overflow-y-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Row</th>
                      <th scope="col" className="px-3 py-2 font-medium">Result</th>
                      <th scope="col" className="px-3 py-2 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((r) => (
                      <tr key={`${r.sheet}-${r.row}-${r.message}`}>
                        <td className="px-3 py-1.5 tabular-nums text-muted-foreground">{r.row}</td>
                        <td className="px-3 py-1.5">
                          <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap", OUTCOME[r.outcome].cls)}>{OUTCOME[r.outcome].label}</span>
                        </td>
                        <td className="px-3 py-1.5">{r.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button onClick={() => file && run.mutate({ dryRun: false, upload: file })} disabled={run.isPending || changes === 0 || !file}>
                  {run.isPending && <Loader2 className="animate-spin" aria-hidden />}
                  {changes ? `3 · Save ${changes} change${changes === 1 ? "" : "s"}` : "Nothing new to save"}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setPreview(null);
                    setFile(null);
                    if (input.current) input.current.value = "";
                  }}
                >
                  <RotateCcw aria-hidden /> Start over
                </Button>
              </div>
            </div>
          )}
        </Panel>

        <Panel title="Recent imports" bodyClassName="p-0">
          {!history.data?.items.length ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">No imports yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {history.data.items.map((h) => (
                <li key={h.id} className="px-4 py-2.5 text-sm">
                  <p className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="size-4 text-status-good" aria-hidden />
                    <span className="truncate">{h.fileName}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {IMPORT_SHEET_LABELS[h.sheet]} · {h.counts.created} new, {h.counts.updated} updated · {h.importedBy ?? "—"} · {timeAgo(h.importedAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
