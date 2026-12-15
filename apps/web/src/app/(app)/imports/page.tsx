"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IMPORT_DATASET_DEFS, type ImportRunListItem, type ImportRunRow } from "@vms/contracts";
import { AlertTriangle, CheckCircle2, FileUp, History, Loader2, RotateCcw, Undo2, XCircle } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { ImportWizard } from "@/components/imports/import-wizard";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { cn } from "@/lib/utils";
import { QueryError } from "@/components/common/query-error";
import { TabPanel, UnderlineTabs } from "@/components/common/tabs";

/**
 * Excel imports: bring rows from the client's workbooks into VMS after checking them (the wizard:
 * preview, map, confirm), see the state of each kind of data (last import, what is left to review)
 * and every import batch, with its review list and undo. An upload is a copy of the file: the
 * status shows when it was imported, never "synced". Vehicle and driver documents live in Fleet →
 * Documents & compliance (the old ?tab=documents address goes there).
 */

const TABS = [
  { key: "import", label: "Import Excel", icon: FileUp },
  { key: "history", label: "Status & history", icon: History },
] as const;
type Tab = (typeof TABS)[number]["key"];

export default function ImportsPage() {
  return (
    <Suspense>
      <ImportsScreen />
    </Suspense>
  );
}

function ImportsScreen() {
  const params = useSearchParams();
  const router = useRouter();
  const can = useCan();
  const raw = params.get("tab");
  const tab: Tab = raw === "history" ? "history" : "import";
  useEffect(() => {
    if (raw === "documents") router.replace("/documents");
  }, [raw, router]);
  if (!can("data.import")) return <NoAccess what="import data" />;
  return (
    <>
      <PageHeader
        title="Excel imports"
        description="Bring rows from your Excel workbooks into VMS after checking them. Each upload is a copy: VMS sees later changes to the file only when it is uploaded again."
      />
      <UnderlineTabs label="Excel imports" panelId="imports-panel" scroll tabs={TABS} value={tab} onChange={(key) => router.replace(key === "import" ? "/imports" : `/imports?tab=${key}`, { scroll: false })} />
      <TabPanel id="imports-panel" value={tab}>
        {tab === "import" ? <ImportWizard /> : <ImportHistory />}
      </TabPanel>
    </>
  );
}

function NoAccess({ what }: { what: string }) {
  return (
    <div className="vms-card">
      <EmptyState icon={AlertTriangle} title="Not available for your role" text={`Ask an administrator if you need to ${what}.`} />
    </div>
  );
}

const STATUS = {
  success: { label: "Saved", icon: CheckCircle2, cls: "text-status-good-text" },
  partial: { label: "Partly saved", icon: AlertTriangle, cls: "text-status-warning-text" },
  failed: { label: "Failed", icon: XCircle, cls: "text-status-critical-text" },
  reversed: { label: "Undone", icon: Undo2, cls: "text-muted-foreground" },
  running: { label: "Stopped part-way", icon: AlertTriangle, cls: "text-status-warning-text" },
};
const label = (k: string) => IMPORT_DATASET_DEFS.find((d) => d.key === k)?.label ?? k;
const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const periodText = (p: { from: string; to: string } | null) => (p ? (p.from === p.to ? fmtDay(p.from) : `${fmtDay(p.from)} – ${fmtDay(p.to)}`) : null);

function ImportHistory() {
  const tenant = useTenantKey();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: [tenant, "imports"], queryFn: () => api<{ items: ImportRunListItem[] }>("/imports") });
  if (q.isError && !q.data) return <QueryError query={q} what="Imports" />;
  if (q.isLoading) return <Skeleton className="h-64" />;
  const items = q.data?.items ?? [];
  if (!items.length)
    return (
      <div className="vms-card">
        <EmptyState icon={History} title="No imports yet" text="Every confirmed import is listed here with who ran it, when, and what was saved." />
      </div>
    );
  // Status per kind of data: the latest import that saved something.
  const latest = new Map<string, ImportRunListItem>();
  for (const r of items) if (!latest.has(r.dataset) && r.status !== "failed" && r.status !== "reversed") latest.set(r.dataset, r);
  const issues = items.filter((r) => r.status !== "reversed").reduce((t, r) => t + r.openIssues, 0);
  return (
    <div className="grid gap-4">
      <section aria-labelledby="status-h" className="grid gap-2">
        <h2 id="status-h" className="text-[15px] font-semibold">
          Data in VMS from Excel
        </h2>
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {[...latest.values()].map((r) => (
            <li key={r.dataset} className="vms-card grid gap-1 p-5 text-sm">
              <p className="font-medium">{label(r.dataset)}</p>
              <p className="text-xs text-muted-foreground">
                Last imported {new Date(r.importedAt).toLocaleString("en-IN")} from <span className="font-medium text-foreground">{r.fileName}</span>
                {r.importedBy ? ` by ${r.importedBy}` : ""}
              </p>
              {periodText(r.period) && <p className="text-xs text-muted-foreground">Rows dated {periodText(r.period)}</p>}
              <p className="text-xs">
                {r.counts.created ?? 0} new · {r.counts.updated ?? 0} updated · {r.counts.unchanged ?? 0} already in VMS
                {r.openIssues ? <span className="font-medium text-status-warning-text"> · {r.openIssues} to review</span> : null}
              </p>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          These are uploads, not a live connection: changes made to a workbook after it was uploaded reach VMS only when the new copy is imported.
          {issues ? ` ${issues} row${issues === 1 ? "" : "s"} from earlier imports were not applied and wait for review — open the import below.` : ""}
        </p>
      </section>

      <div className="vms-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[48rem] text-sm">
            <thead className={TABLE_HEAD}>
              <tr>
                <th scope="col" className="h-10 px-4 font-medium">File</th>
                <th scope="col" className="h-10 px-3 font-medium">Data</th>
                <th scope="col" className="h-10 px-3 font-medium">Result</th>
                <th scope="col" className="h-10 px-3 text-right font-medium">New</th>
                <th scope="col" className="h-10 px-3 text-right font-medium">Updated</th>
                <th scope="col" className="h-10 px-3 text-right font-medium">Already in</th>
                <th scope="col" className="h-10 px-3 text-right font-medium">To review</th>
                <th scope="col" className="h-10 px-3 text-right font-medium">Not saved</th>
                <th scope="col" className="h-10 px-4 font-medium">By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((r) => {
                const s = STATUS[r.status] ?? STATUS.success;
                const c = r.counts;
                return (
                  <tr key={r.id} className="hover:bg-[var(--row-hover)]">
                    <td className="max-w-64 px-4 py-3">
                      <button type="button" className="block max-w-full truncate text-left font-medium hover:underline" title={r.fileName} onClick={() => setOpen(r.id)}>
                        {r.fileName}
                      </button>
                      <span className="block text-[13px] text-ink-3">{[r.sheetName && `Sheet ${r.sheetName}`, periodText(r.period)].filter(Boolean).join(" · ")}</span>
                    </td>
                    <td className="px-3 py-3 text-[13px]">{label(r.dataset)}</td>
                    <td className="px-3 py-3">
                      <span className={cn("inline-flex items-center gap-1 text-xs font-medium", s.cls)} title={r.message ?? undefined}>
                        <s.icon className="size-3.5" aria-hidden /> {s.label}
                      </span>
                    </td>
                    <td className="num px-3 py-3 text-right">{c.created ?? 0}</td>
                    <td className="num px-3 py-3 text-right">{c.updated ?? 0}</td>
                    <td className="num px-3 py-3 text-right">{c.unchanged ?? 0}</td>
                    <td className={cn("num px-3 py-3 text-right", r.openIssues > 0 && r.status !== "reversed" && "font-medium text-status-warning-text")}>{r.openIssues}</td>
                    <td className="num px-3 py-3 text-right">{(c.invalid ?? c.skipped ?? 0) + (c.duplicate ?? 0) + (c.failed ?? 0)}</td>
                    <td className="px-4 py-3 text-xs">
                      {r.importedBy ?? "—"}
                      <span className="block text-muted-foreground">{timeAgo(r.importedAt)}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {open && <BatchSheet id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface BatchDetail {
  id: string;
  dataset: string;
  fileName: string;
  sheetName: string | null;
  status: keyof typeof STATUS;
  importedAt: string;
  importedBy: string | null;
  fileHash: string | null;
  period: { from: string; to: string } | null;
  counts: Record<string, number>;
  issues: ImportRunRow[];
  newRecords: { vehicles: string[]; drivers: string[]; customers: string[]; vendors: string[] } | null;
  reversedAt: string | null;
  reversedBy: string | null;
  reverseReason: string | null;
  undo: { reversible: boolean; reason: string | null; trips: number; advances: number; entries: number; fills: number; blockers: string[]; keptChanges: number };
}

const ISSUE = {
  conflict: { label: "Conflict", cls: "tone-critical" },
  review: { label: "Needs review", cls: "tone-warning" },
  changed: { label: "Change not applied", cls: "tone-info" },
} as const;

function BatchSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const [undoing, setUndoing] = useState(false);
  const [reason, setReason] = useState("");
  const q = useQuery({ queryKey: [tenant, "imports", id], queryFn: () => api<BatchDetail>(`/imports/${id}`) });
  const undo = useMutation({
    mutationFn: () => api<BatchDetail>(`/imports/${id}/reverse`, { method: "POST", body: { reason: reason.trim(), confirm: true } }),
    onSuccess: (d) => {
      qc.setQueryData([tenant, "imports", id], d);
      void qc.invalidateQueries({ queryKey: [tenant] });
      setUndoing(false);
      toast.success("Import undone");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const b = q.data;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="px-6 pt-6 pb-2">
          <SheetTitle className="truncate">{b?.fileName ?? "Import"}</SheetTitle>
          <SheetDescription>
            {b ? `${label(b.dataset)}${b.sheetName ? ` · sheet ${b.sheetName}` : ""} · ${new Date(b.importedAt).toLocaleString("en-IN")}${b.importedBy ? ` · ${b.importedBy}` : ""}` : ""}
          </SheetDescription>
        </SheetHeader>
        <div className="grid flex-1 content-start gap-5 overflow-y-auto px-6 py-5 text-sm">
          {q.isError && !q.data ? (
            <QueryError query={q} what="Imports" card={false} />
          ) : q.isLoading || !b ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" aria-label="Loading" />
          ) : (
            <>
              <dl className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {(
                  [
                    ["New", b.counts.created],
                    ["Updated", b.counts.updated],
                    ["Already in", b.counts.unchanged],
                    ["Conflicts", b.counts.conflict],
                    ["Review", b.counts.review],
                    ["Not saved", (b.counts.invalid ?? 0) + (b.counts.duplicate ?? 0) + (b.counts.failed ?? 0)],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="vms-tile px-3 py-2.5">
                    <dt className="text-xs text-ink-3">{k}</dt>
                    <dd className="num mt-0.5 text-base font-semibold">{v ?? 0}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">
                {periodText(b.period) ? `Rows dated ${periodText(b.period)}. ` : ""}
                {b.fileHash ? `File fingerprint ${b.fileHash.slice(0, 12)}…` : ""}
              </p>
              {b.reversedAt && (
                <p className="vms-tile px-4 py-3">
                  Undone {new Date(b.reversedAt).toLocaleString("en-IN")}
                  {b.reversedBy ? ` by ${b.reversedBy}` : ""}: {b.reverseReason}
                </p>
              )}

              <section className="grid gap-2">
                <h3 className="font-semibold">Not applied — to review ({b.issues.length})</h3>
                {b.issues.length ? (
                  <>
                    <ul className="divide-y divide-border overflow-hidden rounded-[20px] bg-surface-inset">
                      {b.issues.map((x) => {
                        const st = ISSUE[x.outcome as keyof typeof ISSUE] ?? ISSUE.review;
                        return (
                          <li key={`${x.row}-${x.outcome}`} className="grid gap-1 px-4 py-3">
                            <span className="flex items-center gap-2">
                              <span className={cn("inline-flex h-[22px] items-center rounded-full px-2.5 text-xs font-semibold", st.cls)}>{st.label}</span>
                              <span className="text-xs text-muted-foreground">Row {x.row}</span>
                            </span>
                            <span className="text-[13px]">{x.message}</span>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="text-xs text-muted-foreground">
                      Conflicts: VMS was changed after the earlier import, so the file is not applied — correct the record in VMS if the file is right. Needs review: upload the file again and tick
                      “Create them” after checking the names. Changes not applied: upload again and tick “Apply the changes”.
                    </p>
                  </>
                ) : (
                  <p className="text-muted-foreground">Everything in this import was applied or was already in VMS.</p>
                )}
              </section>

              {!b.reversedAt && (
                <section className="grid gap-2">
                  <h3 className="font-semibold">Undo this import</h3>
                  {b.undo.reversible ? (
                    <>
                      <p className="text-muted-foreground">
                        Withdraws the{" "}
                        {b.undo.fills
                          ? `${b.undo.fills} fuel fill${b.undo.fills === 1 ? "" : "s"}`
                          : `${b.undo.trips} trip${b.undo.trips === 1 ? "" : "s"} and ${b.undo.advances} advance${b.undo.advances === 1 ? "" : "s"}`}{" "}
                        it created and reverses its {b.undo.entries} finance posting
                        {b.undo.entries === 1 ? "" : "s"} (as reversal entries). Nothing is deleted from the record.
                        {b.undo.keptChanges ? ` ${b.undo.keptChanges} change${b.undo.keptChanges === 1 ? "" : "s"} it made to earlier records stay.` : ""}
                      </p>
                      <Button variant="outline" className="justify-self-start" onClick={() => setUndoing(true)}>
                        <RotateCcw aria-hidden /> Undo import
                      </Button>
                    </>
                  ) : (
                    <>
                      <p className="text-muted-foreground">{b.undo.reason}</p>
                      {b.undo.blockers.length > 0 && (
                        <ul className="list-disc pl-5 text-xs text-muted-foreground">
                          {b.undo.blockers.slice(0, 10).map((x) => (
                            <li key={x}>{x}</li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </SheetContent>
      <Dialog open={undoing} onOpenChange={(o) => !undo.isPending && setUndoing(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Undo this import?</DialogTitle>
            <DialogDescription>Its trips and advances leave the lists and its postings are reversed. This is logged with your name.</DialogDescription>
          </DialogHeader>
          <Field label="Reason">{(fid) => <TextInput id={fid} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong month's sheet uploaded" />}</Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUndoing(false)} disabled={undo.isPending}>
              Keep it
            </Button>
            <Button variant="destructive" disabled={reason.trim().length < 3 || undo.isPending} onClick={() => undo.mutate()}>
              {undo.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Undo import
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Sheet>
  );
}
