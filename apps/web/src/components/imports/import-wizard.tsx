"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IMPORT_DATASET_DEFS,
  importDefsFor,
  type ImportDataset,
  type ImportInspectResult,
  type ImportRowOutcome,
  type ImportRunResult,
  type Page,
} from "@vms/contracts";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Download, FileSpreadsheet, FileUp, Info, Loader2, RotateCcw, ShieldCheck, XCircle } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ClientSelect } from "@/components/common/client-select";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { Panel, TABLE_HEAD } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError, downloadFile, errorMessage } from "@/lib/api/client";
import { useClientOptions, useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { cn } from "@/lib/utils";
import { localToday } from "@/lib/dates";
import { formatDate as fmtDay, formatDateTime } from "@/lib/format";
import { onTabListKeyDown } from "@/components/common/tabs";
import { isDeskRole } from "@/components/shell/nav";
import { useSession } from "@/lib/auth/session";

/**
 * Excel import in five steps: upload → sheet and data type → map columns → review (nothing saved
 * yet; download the rows to fix) → confirm and import the selected rows. The file stays in the
 * browser and is sent with each step; the server never stores it.
 */

const MAX_BYTES = 3 * 1024 * 1024;
const STEPS = ["Upload", "Sheet & data type", "Map columns", "Review", "Done"] as const;
type Step = 0 | 1 | 2 | 3 | 4;

const OUTCOME: Record<ImportRowOutcome, { label: string; cls: string }> = {
  created: { label: "New", cls: "tone-good" },
  updated: { label: "Update", cls: "tone-info" },
  unchanged: { label: "Already in VMS", cls: "tone-neutral" },
  changed: { label: "Changed in file", cls: "tone-info" },
  conflict: { label: "Conflict", cls: "tone-critical" },
  review: { label: "Needs review", cls: "tone-warning" },
  invalid: { label: "Invalid", cls: "tone-critical" },
  duplicate: { label: "Duplicate", cls: "tone-warning" },
  failed: { label: "Failed", cls: "tone-critical" },
};

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const defOf = (k: ImportDataset) => IMPORT_DATASET_DEFS.find((d) => d.key === k)!;

function Stepper({ step }: { step: Step }) {
  return (
    <ol className="mb-4 flex gap-1 overflow-x-auto pb-1 text-[0.8125rem]" aria-label="Import steps">
      {STEPS.map((label, i) => (
        <li key={label} aria-current={i === step ? "step" : undefined} className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              "grid size-7 place-items-center rounded-full border text-xs font-semibold",
              i < step ? "tone-good border-transparent" : i === step ? "border-primary bg-primary text-primary-foreground" : "border-line-strong text-ink-3",
            )}
          >
            {i < step ? <Check className="size-3.5" aria-hidden /> : i + 1}
          </span>
          <span className={cn("font-medium", i === step ? "text-foreground" : "text-muted-foreground")}>{label}</span>
          {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-border" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

export function ImportWizard() {
  // A Trip Desk login imports bookings only, without amounts and without creating new records.
  const desk = isDeskRole(useSession((s) => s.me?.membership?.roleKey));
  const defs = importDefsFor(desk);
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const vendors = useVendorOptions();
  const [step, setStep] = useState<Step>(0);
  const [file, setFile] = useState<{ name: string; content: string; size: number } | null>(null);
  const [inspect, setInspect] = useState<ImportInspectResult | null>(null);
  const [sheetName, setSheetName] = useState("");
  const [dataset, setDataset] = useState<ImportDataset | "">("");
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [review, setReview] = useState<ImportRunResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState<"all" | ImportRowOutcome>("all");
  const [confirming, setConfirming] = useState(false);
  const [checked, setChecked] = useState(false);
  /** Create records the file names but VMS lacks / apply the file's changes to rows imported before. */
  const [flags, setFlags] = useState({ allowNew: false, applyChanges: false });
  const [result, setResult] = useState<ImportRunResult | null>(null);
  /** Rows saved so far of a fuel or expenses import that is saved in parts. */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [vendorId, setVendorId] = useState("");
  // null until chosen: the rates are then for MRF. "" is any customer.
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState(() => `${localToday().slice(0, 7)}-01`);

  const sheet = inspect?.sheets.find((s) => s.name === sheetName);
  const def = dataset ? (defs.find((d) => d.key === dataset) ?? null) : null;
  const clients = useClientOptions(dataset === "rates");
  const mrfVendor = vendors.data?.find((v) => v.code === "MRF")?.id ?? "";
  const mrfCustomer = clients.data?.find((c) => c.label === "MRF")?.id ?? "";
  const body = (mode: "validate" | "commit", rows?: number[], f = flags) => ({
    fileName: file!.name,
    allowNew: f.allowNew,
    applyChanges: f.applyChanges,
    contentBase64: file!.content,
    sheetName,
    dataset,
    mapping,
    mode,
    ...(mode === "commit" ? { confirm: true } : {}),
    ...(rows ? { rows } : {}),
    ...(dataset === "expenses" && (vendorId || mrfVendor) ? { vendorId: vendorId || mrfVendor } : {}),
    ...(dataset === "rates" ? { customerId: (customerId ?? mrfCustomer) || undefined, effectiveFrom } : {}),
  });

  const reset = () => {
    setStep(0);
    setFile(null);
    setInspect(null);
    setSheetName("");
    setDataset("");
    setMapping({});
    setReview(null);
    setResult(null);
    setSelected(new Set());
    setChecked(false);
    setFlags({ allowNew: false, applyChanges: false });
    if (input.current) input.current.value = "";
  };

  const read = useMutation({
    mutationFn: async (f: File) => {
      if (!/\.(xlsx|xlsm|xls)$/i.test(f.name)) throw new Error("Choose an Excel file (.xlsx).");
      if (f.size > MAX_BYTES) throw new Error("The file is larger than 3 MB. Split it or remove unused sheets.");
      const content = await toBase64(f);
      const res = await api<ImportInspectResult>("/imports/inspect", { method: "POST", body: { fileName: f.name, contentBase64: content } });
      return { res, upload: { name: f.name, content, size: f.size } };
    },
    onSuccess: ({ res, upload }) => {
      setFile(upload);
      setInspect(res);
      const best = [...res.sheets].sort((a, b) => b.suggestion.score - a.suggestion.score || b.rowCount - a.rowCount)[0];
      if (best) pickSheet(best.name, res);
      setStep(1);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const pickSheet = (name: string, from = inspect) => {
    const s = from?.sheets.find((x) => x.name === name);
    setSheetName(name);
    setDataset(s?.suggestion.dataset ?? "");
    setMapping(s?.suggestion.mapping ?? {});
  };

  const validate = useMutation({
    mutationFn: (f?: typeof flags) => {
      if (f) setFlags(f);
      return api<ImportRunResult>("/imports/run", { method: "POST", body: body("validate", undefined, f ?? flags) });
    },
    onSuccess: (r) => {
      setReview(r);
      setSelected(new Set(r.rows.filter((x) => x.outcome === "created" || x.outcome === "updated").map((x) => x.row)));
      setFilter("all");
      setStep(3);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  /**
   * One part of a fuel or expenses import: retried while the server is busy (429), unreachable or
   * failing (5xx); the run id makes a resend continue where the import got to, never save twice.
   */
  const part = async (payload: Record<string, unknown>) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await api<ImportRunResult>("/imports/run", { method: "POST", body: payload });
      } catch (e) {
        const retry = e instanceof TypeError || (e instanceof ApiError && (e.status === 429 || e.status >= 500));
        if (!retry || attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, [5, 10, 20, 30, 60][attempt]! * 1000));
      }
    }
  };

  const commit = useMutation({
    /** Selected rows (a new import) or the run to resume; parts are sent until the import is done. */
    mutationFn: async (what: number[] | { runId: string }) => {
      setProgress(null);
      let r = await api<ImportRunResult>("/imports/run", { method: "POST", body: Array.isArray(what) ? body("commit", what) : { ...body("commit"), runId: what.runId } });
      while (r.status === "running" && r.runId) {
        setProgress(r.progress);
        r = await part({ ...body("commit"), runId: r.runId });
      }
      return r;
    },
    onSuccess: (r) => {
      setResult(r);
      setConfirming(false);
      setStep(4);
      void qc.invalidateQueries({ queryKey: [tenant] });
      if (r.status === "success") toast.success(`Imported: ${r.counts.created} new, ${r.counts.updated} updated`);
      else if (r.status === "partial") toast.warning(`Partly imported: ${r.counts.failed} row(s) failed`);
      else toast.error("Nothing was imported");
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: () => setProgress(null),
  });

  const report = useMutation({
    mutationFn: () => downloadFile("/imports/report", {}, "validation report.xlsx", body("validate")),
    onError: (e) => toast.error(errorMessage(e)),
  });

  // ── step 0: upload ──
  if (step === 0)
    return (
      <>
        <Stepper step={0} />
        <Panel title="Upload an Excel workbook" description="Today Booking, Indent sheet, truck list, diesel fills, expenses (toll, repairs…) or the freight rate card.">
          <label
            className={cn(
              "grid cursor-pointer place-items-center gap-2 rounded-xl border-2 border-dashed border-line-strong bg-surface-inset px-4 py-12 text-center transition-colors duration-[120ms] hover:border-ink-3 hover:bg-surface-sunken",
              read.isPending && "pointer-events-none opacity-70",
            )}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files[0];
              if (f) read.mutate(f);
            }}
          >
            {read.isPending ? <Loader2 className="size-8 animate-spin text-ink-3" aria-hidden /> : <FileUp className="size-8 text-ink-2" aria-hidden />}
            <span className="text-sm font-medium">{read.isPending ? "Reading the workbook…" : "Drop the file here or choose it"}</span>
            <span className="text-xs text-muted-foreground">.xlsx, up to 3 MB. Older .xls files: save them as .xlsx in Excel first.</span>
            <input
              ref={input}
              type="file"
              accept=".xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) read.mutate(f);
              }}
            />
          </label>
          <ul className="mt-4 grid gap-1.5 text-xs text-muted-foreground">
            <li className="flex gap-2">
              <ShieldCheck className="size-4 shrink-0 text-status-good" aria-hidden />
              The workbook is read on the server only to show you a preview. It is not stored, and nothing is added to VMS until you review the rows and confirm.
            </li>
            <li className="flex gap-2">
              <Info className="size-4 shrink-0" aria-hidden />
              Formulas are not run: the values Excel last calculated are used.
            </li>
          </ul>
        </Panel>
      </>
    );

  // ── step 1: sheet & data type ──
  if (step === 1 && inspect)
    return (
      <>
        <Stepper step={1} />
        <div className="grid gap-3 lg:grid-cols-[18rem_minmax(0,1fr)] [&>*]:min-w-0">
          <Panel title="Sheets" description={`${file?.name} · ${((file?.size ?? 0) / 1024).toFixed(0)} KB`}>
            <ul className="grid gap-1.5" role="radiogroup" aria-label="Sheet">
              {inspect.sheets.map((s) => (
                <li key={s.name}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={s.name === sheetName}
                    disabled={!s.rowCount}
                    onClick={() => pickSheet(s.name)}
                    className={cn("w-full rounded-xl bg-surface-inset px-4 py-3 text-left transition-colors duration-[120ms] hover:bg-surface-sunken disabled:opacity-50", s.name === sheetName && "bg-card ring-2 ring-primary hover:bg-card")}
                  >
                    <span className="flex items-center gap-1.5 text-sm font-medium">
                      <FileSpreadsheet className="size-4 text-status-good" aria-hidden /> {s.name}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {s.rowCount ? `${s.rowCount} rows · ${s.columns.length} columns` : "No header row found"}
                      {s.suggestion.dataset && ` · looks like ${defOf(s.suggestion.dataset).label.split(" (")[0]!.toLowerCase()}`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="What is in this sheet?" description="Pick the kind of data; the columns are matched to VMS fields on the next step.">
            {sheet && (
              <div className="grid min-w-0 gap-4 [&>*]:min-w-0">
                <Field label="Data type" hint={sheet.suggestion.dataset ? (sheet.suggestion.dataset === "rates" ? "Suggested from the column names." : `Suggested from the column names: ${sheet.suggestion.score} of ${sheet.columns.length} columns recognised.`) : "No type matched the column names: choose one."}>
                  {(id) => (
                    <NativeSelect
                      id={id}
                      value={dataset}
                      onChange={(e) => {
                        const k = e.target.value as ImportDataset;
                        setDataset(k);
                        setMapping(k === sheet.suggestion.dataset ? sheet.suggestion.mapping : {});
                      }}
                    >
                      <option value="">Choose…</option>
                      {defs.map((d) => (
                        <option key={d.key} value={d.key}>
                          {d.label}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </Field>
                {def && (
                  <div className="vms-tile px-4 py-3 text-[0.8125rem]">
                    <p>{def.description}</p>
                    <p className="mt-1 text-muted-foreground">After import it appears in: {def.appearsIn.join(" · ")}</p>
                  </div>
                )}
                {dataset === "rates" && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Customer">
                      {(id) => (
                        <ClientSelect external id={id} value={customerId ?? mrfCustomer} onChange={setCustomerId} emptyLabel="Any customer" />
                      )}
                    </Field>
                    <Field label="Rates apply from" hint="Used when the sheet has no month in its headings.">
                      {(id) => <TextInput id={id} type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />}
                    </Field>
                  </div>
                )}
                <div>
                  <p className="mb-2 text-[0.8125rem] font-medium text-ink-3">First rows of “{sheet.name}” (header on row {sheet.headerRow})</p>
                  <div className="max-h-72 overflow-auto rounded-xl bg-surface-inset">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-surface-sunken">
                        <tr>
                          <th scope="col" className="h-9 px-3 text-left font-medium text-ink-3">Row</th>
                          {sheet.columns.map((c) => (
                            <th key={c.index} scope="col" className="h-9 max-w-40 truncate px-3 text-left font-medium whitespace-nowrap text-ink-3">
                              {c.header}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sheet.sample.map((r) => (
                          <tr key={r.row} className="border-t border-border">
                            <td className="num px-3 py-1.5 text-ink-3">{r.row}</td>
                            {r.cells.map((c, i) => (
                              <td key={i} className="max-w-40 truncate px-3 py-1.5 whitespace-nowrap" title={c}>
                                {c || <span className="text-subtle">—</span>}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </Panel>
        </div>
        <div className="mt-3 flex flex-wrap justify-between gap-2">
          <Button variant="outline" onClick={reset}>
            <ArrowLeft aria-hidden /> Another file
          </Button>
          <Button disabled={!dataset || !sheet?.rowCount || validate.isPending} onClick={() => (def?.mappable ? setStep(2) : validate.mutate())}>
            {validate.isPending && <Loader2 className="animate-spin" aria-hidden />}
            {def?.mappable === false ? "Check the rows" : "Map columns"} <ArrowRight aria-hidden />
          </Button>
        </div>
      </>
    );

  // ── step 2: map columns ──
  if (step === 2 && sheet && def) {
    const fieldOf = new Map(Object.entries(mapping).map(([k, i]) => [i, k]));
    const missing = def.fields.filter((x) => x.required && !(x.key in mapping));
    const suggested = sheet.suggestion.dataset === dataset ? sheet.suggestion.mapping : {};
    const setColumn = (col: number, key: string) => {
      const next = Object.fromEntries(Object.entries(mapping).filter(([k, i]) => i !== col && k !== key));
      if (key) next[key] = col;
      setMapping(next);
    };
    return (
      <>
        <Stepper step={2} />
        <Panel
          title={`Map “${sheet.name}” to ${def.label.toLowerCase()}`}
          description={
            sheet.suggestion.saved && sheet.suggestion.dataset === dataset
              ? "This sheet layout was imported before: its saved column mapping is filled in. Columns left as “Ignore” are not imported."
              : "Each Excel column can feed one VMS field. Columns left as “Ignore” are not imported."
          }
          actions={
            <Button size="sm" variant="ghost" onClick={() => setMapping(suggested)}>
              <RotateCcw aria-hidden /> {sheet.suggestion.saved ? "Saved mapping" : "Suggested mapping"}
            </Button>
          }
          bodyClassName="p-0"
        >
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-5 py-3 text-xs">
            <span className="text-muted-foreground">Required:</span>
            {def.fields
              .filter((x) => x.required)
              .map((x) => (
                <span key={x.key} className={cn("inline-flex h-[1.375rem] items-center gap-1 rounded-full px-2.5 font-semibold", x.key in mapping ? "tone-good" : "tone-critical")}>
                  {x.key in mapping ? <Check className="size-3" aria-hidden /> : <XCircle className="size-3" aria-hidden />} {x.label}
                </span>
              ))}
          </div>
          <ul className="divide-y divide-border md:hidden">
            {sheet.columns.map((c) => {
              const key = fieldOf.get(c.index) ?? "";
              return (
                <li key={c.index} className="grid gap-1.5 px-4 py-3">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="font-medium">{c.header}</span>
                    <span className={cn("text-xs", key ? "font-medium text-status-good-text" : "text-muted-foreground")}>{key ? "Mapped" : "Ignored"}</span>
                  </span>
                  {c.samples.length > 0 && <span className="truncate text-xs text-muted-foreground">{c.samples.join(" · ")}</span>}
                  <NativeSelect aria-label={`VMS field for ${c.header}`} className="h-10" value={key} onChange={(e) => setColumn(c.index, e.target.value)}>
                    <option value="">— Ignore —</option>
                    {def.fields.map((x) => (
                      <option key={x.key} value={x.key}>
                        {x.label}
                        {x.required ? " *" : ""}
                        {x.key in mapping && mapping[x.key] !== c.index ? " (in use)" : ""}
                      </option>
                    ))}
                  </NativeSelect>
                </li>
              );
            })}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th scope="col" className="h-10 px-4 font-medium">Excel column</th>
                  <th scope="col" className="h-10 px-3 font-medium">Sample values</th>
                  <th scope="col" className="h-10 px-3 font-medium">VMS field</th>
                  <th scope="col" className="h-10 px-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {sheet.columns.map((c) => {
                  const key = fieldOf.get(c.index) ?? "";
                  const field = def.fields.find((x) => x.key === key);
                  const auto = key && suggested[key] === c.index;
                  return (
                    <tr key={c.index} className="border-b border-border last:border-0">
                      <td className="px-4 py-3 font-medium">{c.header}</td>
                      <td className="max-w-56 truncate px-3 py-3 text-[0.8125rem] text-ink-3" title={c.samples.join(" · ")}>
                        {c.samples.join(" · ") || "—"}
                      </td>
                      <td className="px-3 py-2">
                        <NativeSelect aria-label={`VMS field for ${c.header}`} className="h-9 min-w-48" value={key} onChange={(e) => setColumn(c.index, e.target.value)}>
                          <option value="">— Ignore —</option>
                          {def.fields.map((x) => (
                            <option key={x.key} value={x.key}>
                              {x.label}
                              {x.required ? " *" : ""}
                              {x.key in mapping && mapping[x.key] !== c.index ? " (in use)" : ""}
                            </option>
                          ))}
                        </NativeSelect>
                      </td>
                      <td className="px-3 py-3 text-[0.8125rem]">
                        {field ? (
                          <span className={cn("font-medium", auto ? "text-status-good-text" : "text-brand-text")} title={field.hint}>
                            {auto ? "Mapped" : "Mapped by you"}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Ignored</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
        {dataset === "expenses" && (
          <div className="mt-3 max-w-sm">
            <Field label="Fleet for rows without a vehicle">
              {(id) => (
                <NativeSelect id={id} value={vendorId || mrfVendor} onChange={(e) => setVendorId(e.target.value)}>
                  {vendors.data?.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Button variant="outline" onClick={() => setStep(1)}>
            <ArrowLeft aria-hidden /> Back
          </Button>
          <div className="flex items-center gap-3">
            {missing.length > 0 && <span className="text-xs text-status-critical-text">Map: {missing.map((x) => x.label).join(", ")}</span>}
            <Button disabled={missing.length > 0 || validate.isPending} onClick={() => validate.mutate()}>
              {validate.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Check the rows <ArrowRight aria-hidden />
            </Button>
          </div>
        </div>
      </>
    );
  }

  // ── step 3: review (nothing saved yet) ──
  if (step === 3 && review) {
    const c = review.counts;
    const importable = review.rows.filter((r) => r.outcome === "created" || r.outcome === "updated");
    const shown = review.rows.filter((r) => filter === "all" || r.outcome === filter);
    const chosen = importable.filter((r) => selected.has(r.row));
    const toggle = (row: number) => {
      const next = new Set(selected);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      setSelected(next);
    };
    type Tile = { key: "all" | ImportRowOutcome; label: string; value: number; tone?: string };
    const allTiles: Tile[] = [
      { key: "all", label: "Rows", value: c.total },
      { key: "created", label: "New", value: c.created, tone: "text-status-good-text" },
      { key: "updated", label: "Updates", value: c.updated, tone: "text-brand-text" },
      { key: "unchanged", label: "Already in VMS", value: c.unchanged },
      { key: "invalid", label: "Invalid", value: c.invalid, tone: c.invalid ? "text-status-critical-text" : undefined },
      { key: "duplicate", label: "Duplicates", value: c.duplicate, tone: c.duplicate ? "text-status-warning-text" : undefined },
      { key: "changed", label: "Changed in file", value: c.changed, tone: "text-brand-text" },
      { key: "conflict", label: "Conflicts", value: c.conflict, tone: "text-status-critical-text" },
      { key: "review", label: "Needs review", value: c.review, tone: "text-status-warning-text" },
    ];
    const tiles = allTiles.filter((t) => !["changed", "conflict", "review"].includes(t.key) || t.value > 0);
    const nr = review.newRecords;
    const newCount = nr.vehicles.length + nr.drivers.length + nr.customers.length + nr.vendors.length;
    return (
      <>
        <Stepper step={3} />
        <div className="tone-info mb-3 flex items-start gap-2 rounded-xl px-4 py-3 text-sm">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            Preview only — nothing has been saved. {c.valid} of {c.total} rows are valid. Choose the rows to import, then confirm.
            {review.period && (
              <span className="block text-xs text-muted-foreground">
                Rows dated {fmtDay(review.period.from)}
                {review.period.to !== review.period.from ? ` – ${fmtDay(review.period.to)}` : ""}. Dates and references are kept as in the file.
              </span>
            )}
            {review.message && <span className="block text-xs text-muted-foreground">{review.message}</span>}
          </span>
        </div>
        {review.unfinished && (
          <div className="tone-warning mb-3 flex items-start gap-2 rounded-xl px-4 py-3 text-sm" role="status">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="grid gap-2">
              <span>
                An import of this file stopped part-way on {formatDateTime(review.unfinished.at)}: {review.unfinished.done} of {review.unfinished.total} rows were saved. Resume it to save the
                rest with the same choices, or undo it under Import history.
              </span>
              <Button size="sm" className="justify-self-start" disabled={commit.isPending} onClick={() => commit.mutate({ runId: review.unfinished!.runId })}>
                {commit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCcw aria-hidden />} Resume import
              </Button>
              {commit.isPending && progress && (
                <span className="text-xs text-muted-foreground">
                  Saved {progress.done} of {progress.total} rows. Keep this page open.
                </span>
              )}
            </span>
          </div>
        )}
        {review.previousImport && (
          <div className="tone-warning mb-3 flex items-start gap-2 rounded-xl px-4 py-3 text-sm" role="status">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              This exact file was imported on {formatDateTime(review.previousImport.at)}
              {review.previousImport.by ? ` by ${review.previousImport.by}` : ""}. Its rows are recognised: nothing is added twice.
            </span>
          </div>
        )}
        {desk && (newCount > 0 || c.review > 0) && (
          <div className="tone-warning mb-3 flex items-start gap-2 rounded-xl px-4 py-3 text-sm" role="status">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>Ask the office to add new drivers or trucks first. Rows that need them are not imported.</span>
          </div>
        )}
        {!desk && (newCount > 0 || flags.allowNew) && (
          <div className="vms-card mb-3 grid gap-2 p-5 text-sm">
            <p className="font-medium">{newCount ? `The file names ${newCount} record${newCount === 1 ? "" : "s"} VMS does not have yet` : "New records will be created"}</p>
            {newCount > 0 && (
              <ul className="grid gap-0.5 text-xs text-muted-foreground">
                {nr.vehicles.length > 0 && <li>Vehicles: {nr.vehicles.join(", ")}</li>}
                {nr.drivers.length > 0 && <li>Drivers: {nr.drivers.join(", ")}</li>}
                {nr.customers.length > 0 && <li>Customers: {nr.customers.join(", ")}</li>}
                {nr.vendors.length > 0 && <li>Transporters: {nr.vendors.join(", ")}</li>}
              </ul>
            )}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--brand)]"
                checked={flags.allowNew}
                disabled={validate.isPending}
                onChange={(e) => validate.mutate({ ...flags, allowNew: e.target.checked })}
              />
              <span>
                Create them when importing
                <span className="block text-xs text-muted-foreground">Check the names first: a misspelt registration or a new phone number for a known driver would create a second record.</span>
              </span>
            </label>
          </div>
        )}
        {!desk && (c.changed > 0 || flags.applyChanges) && (
          <label className="vms-card mb-3 flex items-start gap-2 p-5 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--brand)]"
              checked={flags.applyChanges}
              disabled={validate.isPending}
              onChange={(e) => validate.mutate({ ...flags, applyChanges: e.target.checked })}
            />
            <span>
              Apply the changes this file makes to trips imported before
              <span className="block text-xs text-muted-foreground">Only values nobody changed in VMS since the last import. Conflicts are never applied from a file: correct them in VMS.</span>
            </span>
          </label>
        )}
        <div className="mb-3 grid grid-cols-3 gap-2 sm:grid-cols-5 xl:grid-cols-9" role="tablist" aria-label="Filter rows" onKeyDown={onTabListKeyDown}>
          {tiles.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={filter === t.key}
              tabIndex={filter === t.key ? 0 : -1}
              onClick={() => setFilter(t.key)}
              className={cn("rounded-xl bg-card px-4 py-3 text-left transition-colors duration-[120ms] hover:bg-[var(--row-hover)]", filter === t.key && "ring-2 ring-primary")}
            >
              <span className="block text-[0.8125rem] font-medium text-ink-3">{t.label}</span>
              <span className={cn("num text-[1.375rem] font-semibold", t.tone)}>{t.value}</span>
            </button>
          ))}
        </div>
        {review.ignoredColumns.length > 0 && (
          <p className="mb-2 text-xs text-muted-foreground">
            Not imported ({review.ignoredColumns.length} columns): {review.ignoredColumns.slice(0, 12).join(", ")}
            {review.ignoredColumns.length > 12 ? "…" : ""}
          </p>
        )}
        <div className="vms-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3 text-[0.8125rem]">
            <span>
              {chosen.length} of {importable.length} importable rows selected
            </span>
            <span className="flex gap-3">
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => setSelected(new Set(importable.map((r) => r.row)))}>
                Select all
              </button>
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => setSelected(new Set())}>
                Select none
              </button>
            </span>
          </div>
          <div className="max-h-[28rem] overflow-auto">
            <table className="w-full text-sm">
              <thead className={cn("sticky top-0 z-[1]", TABLE_HEAD)}>
                <tr>
                  <th scope="col" className="h-10 w-10 px-3">
                    <span className="sr-only">Import</span>
                  </th>
                  <th scope="col" className="h-10 w-16 px-2 font-medium">Row</th>
                  <th scope="col" className="h-10 w-36 px-2 font-medium">Result</th>
                  <th scope="col" className="h-10 px-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, 1000).map((r) => {
                  const can = r.outcome === "created" || r.outcome === "updated";
                  return (
                    <tr key={r.row} className="border-b border-border">
                      <td className="px-3 py-2.5">
                        {can && <input type="checkbox" className="size-4 accent-[var(--brand)]" aria-label={`Import row ${r.row}`} checked={selected.has(r.row)} onChange={() => toggle(r.row)} />}
                      </td>
                      <td className="num px-2 py-2.5 text-ink-3">{r.row}</td>
                      <td className="px-2 py-2.5">
                        <span className={cn("inline-flex h-[1.375rem] items-center rounded-full px-2.5 text-xs font-semibold whitespace-nowrap", OUTCOME[r.outcome].cls)}>{OUTCOME[r.outcome].label}</span>
                      </td>
                      <td className="px-2 py-2.5 text-[0.8125rem]">{r.message}</td>
                    </tr>
                  );
                })}
                {!shown.length && (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-sm text-muted-foreground">
                      No rows here.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {shown.length > 1000 && <p className="px-4 py-2 text-xs text-muted-foreground">Showing the first 1,000 of {shown.length} rows; the validation report has them all.</p>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Button variant="outline" onClick={() => setStep(def?.mappable === false ? 1 : 2)}>
            <ArrowLeft aria-hidden /> Back
          </Button>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => report.mutate()} disabled={report.isPending}>
              {report.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Validation report
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                toast.info("Preview finished. Nothing was saved.");
                reset();
              }}
            >
              Finish without importing
            </Button>
            <Button disabled={!chosen.length} onClick={() => setConfirming(true)}>
              Import {chosen.length} row{chosen.length === 1 ? "" : "s"}
            </Button>
          </div>
        </div>
        <Dialog open={confirming} onOpenChange={(o) => !commit.isPending && setConfirming(o)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Save to VMS?</DialogTitle>
              <DialogDescription>
                {def?.label} from “{sheetName}” in {file?.name}.
              </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">New records</dt>
              <dd className="num text-right font-semibold">{chosen.filter((r) => r.outcome === "created").length}</dd>
              <dt className="text-muted-foreground">Existing records updated</dt>
              <dd className="num text-right font-semibold">{chosen.filter((r) => r.outcome === "updated").length}</dd>
              <dt className="text-muted-foreground">Rows skipped</dt>
              <dd className="num text-right font-semibold">{c.total - chosen.length}</dd>
            </dl>
            <p className="text-xs text-muted-foreground">
              Rows already in VMS are never overwritten{flags.applyChanges ? " (except the changes you chose to apply)" : ""}. Conflicts and rows needing review are not saved and stay listed under Import history. The
              import is logged with your name and the time{desk ? "." : ", and can be undone while nothing has been done with its records."}
            </p>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--brand)]" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              I have checked the summary and want to save these rows.
            </label>
            {commit.isPending && progress && (
              <p className="text-xs text-muted-foreground" role="status">
                Saved {progress.done} of {progress.total} rows. Keep this page open.
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirming(false)} disabled={commit.isPending}>
                Cancel
              </Button>
              <Button disabled={!checked || commit.isPending} onClick={() => commit.mutate(chosen.map((r) => r.row))}>
                {commit.isPending && <Loader2 className="animate-spin" aria-hidden />}
                Import now
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  // ── step 4: done ──
  if (step === 4 && result) {
    const c = result.counts;
    const failedRows = result.rows.filter((r) => r.outcome === "failed").map((r) => r.row);
    const tone = result.status === "success" ? "tone-good" : result.status === "partial" ? "tone-warning" : "tone-critical";
    const Icon = result.status === "success" ? CheckCircle2 : result.status === "partial" ? AlertTriangle : XCircle;
    const links: Record<string, string> = { Trips: "/trips", "Daily board": "/board", Vehicles: "/vehicles", "Vehicle 360": "/vehicles", Drivers: "/drivers", "Fuel & toll": "/fuel", "Expenses & income": "/finance", "Advances & settlements": "/advances", Advances: "/advances", Dashboard: "/dashboard", Reports: "/reports", "Rate card": "/rates" };
    return (
      <>
        <Stepper step={4} />
        <div className={cn("mb-3 flex items-start gap-3 rounded-xl px-5 py-4", tone)} role="status">
          <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div>
            <p className="font-semibold">
              {result.status === "success" ? "Import saved" : result.status === "partial" ? "Partly saved: some rows failed" : "Nothing was saved"}
            </p>
            <p className="text-sm text-muted-foreground">
              {c.created} new · {c.updated} updated · {c.unchanged} already in VMS{c.failed ? ` · ${c.failed} failed` : ""}
              {c.conflict + c.review + c.changed > 0 ? ` · ${c.conflict + c.review + c.changed} left for review (Import history)` : ""}. Counts are what the database confirmed.
            </p>
            {result.message && <p className="mt-1 text-xs">{result.message}</p>}
          </div>
        </div>
        {def && c.created + c.updated > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            {def.appearsIn
              .map((m) => [m, links[m.split(" (")[0]!]] as const)
              .filter(([m, href]) => href && (!desk || m.startsWith("Trips")))
              .map(([m, href]) => (
                <Button key={m} variant="outline" size="sm" nativeButton={false} render={<Link href={href!} />}>
                  Open {m.split(" (")[0]} <ArrowRight aria-hidden />
                </Button>
              ))}
          </div>
        )}
        {failedRows.length > 0 && (
          <div className="vms-card mb-3 p-5">
            <p className="mb-2 text-sm font-medium">Failed rows</p>
            <ul className="grid gap-1 text-xs">
              {result.rows
                .filter((r) => r.outcome === "failed")
                .slice(0, 50)
                .map((r) => (
                  <li key={r.row}>
                    Row {r.row}: {r.message}
                  </li>
                ))}
            </ul>
            <Button size="sm" className="mt-3" disabled={commit.isPending} onClick={() => commit.mutate(failedRows)}>
              {commit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCcw aria-hidden />} Retry failed rows
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">Rows already saved are recognised and not saved twice.</p>
          </div>
        )}
        <Button onClick={reset}>
          <FileUp aria-hidden /> Import another file
        </Button>
      </>
    );
  }
  return null;
}
