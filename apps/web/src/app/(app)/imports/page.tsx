"use client";

import { useQuery } from "@tanstack/react-query";
import { type ComplianceSummary, IMPORT_DATASET_DEFS, type ImportRunListItem } from "@vms/contracts";
import { AlertTriangle, ArrowRight, CheckCircle2, FileText, FileUp, History, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { ImportWizard } from "@/components/imports/import-wizard";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { cn } from "@/lib/utils";

/**
 * Data import & documents. Two different jobs kept apart: importing Excel rows into VMS (the
 * wizard: preview, map, confirm) and keeping the vehicle and driver documents (RC, insurance,
 * licence…) that are uploaded on each vehicle and driver.
 */

const TABS = [
  { key: "import", label: "Import Excel", icon: FileUp },
  { key: "history", label: "Import history", icon: History },
  { key: "documents", label: "Vehicle & driver documents", icon: FileText },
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
  const raw = params.get("tab") as Tab | null;
  const tab: Tab = raw && TABS.some((t) => t.key === raw) ? raw : "import";
  const allowed = TABS.filter((t) => (t.key === "documents" ? can("document.read") : can("data.import")));
  return (
    <>
      <PageHeader title="Data import & documents" description="Bring rows from your Excel sheets into VMS after checking them, and keep vehicle and driver documents up to date." />
      <div role="tablist" aria-label="Data import & documents" className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {allowed.map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            onClick={() => router.replace(t.key === "import" ? "/imports" : `/imports?tab=${t.key}`, { scroll: false })}
            className={cn("inline-flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground", tab === t.key && "border-primary text-foreground")}
          >
            <t.icon className="size-4" aria-hidden /> {t.label}
          </button>
        ))}
      </div>
      {tab === "import" && (can("data.import") ? <ImportWizard /> : <NoAccess what="import data" />)}
      {tab === "history" && (can("data.import") ? <ImportHistory /> : <NoAccess what="see imports" />)}
      {tab === "documents" && (can("document.read") ? <DocumentsOverview /> : <NoAccess what="see documents" />)}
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
};

function ImportHistory() {
  const tenant = useTenantKey();
  const q = useQuery({ queryKey: [tenant, "imports"], queryFn: () => api<{ items: ImportRunListItem[] }>("/imports") });
  const label = (k: string) => IMPORT_DATASET_DEFS.find((d) => d.key === k)?.label ?? k;
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (!q.data?.items.length)
    return (
      <div className="vms-card">
        <EmptyState icon={History} title="No imports yet" text="Every confirmed import is listed here with who ran it, when, and what was saved." />
      </div>
    );
  return (
    <div className="vms-card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">File</th>
              <th scope="col" className="px-3 py-2 font-medium">Data</th>
              <th scope="col" className="px-3 py-2 font-medium">Result</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">New</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Updated</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Already in</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Not saved</th>
              <th scope="col" className="px-4 py-2 font-medium">By</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {q.data.items.map((r) => {
              const s = STATUS[r.status] ?? STATUS.success;
              const c = r.counts;
              return (
                <tr key={r.id}>
                  <td className="max-w-64 px-4 py-2">
                    <span className="block truncate font-medium" title={r.fileName}>
                      {r.fileName}
                    </span>
                    {r.sheetName && <span className="block text-xs text-muted-foreground">Sheet {r.sheetName}</span>}
                  </td>
                  <td className="px-3 py-2 text-xs">{label(r.dataset)}</td>
                  <td className="px-3 py-2">
                    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", s.cls)} title={r.message ?? undefined}>
                      <s.icon className="size-3.5" aria-hidden /> {s.label}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.created ?? 0}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.updated ?? 0}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.unchanged ?? 0}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{(c.invalid ?? c.skipped ?? 0) + (c.duplicate ?? 0) + (c.failed ?? 0)}</td>
                  <td className="px-4 py-2 text-xs">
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
  );
}

function DocumentsOverview() {
  const tenant = useTenantKey();
  const q = useQuery({ queryKey: [tenant, "compliance", "summary"], queryFn: () => api<ComplianceSummary>("/compliance/summary") });
  const s = q.data;
  const block = (title: string, x: ComplianceSummary["vehicles"] | undefined, href: string, cta: string) => (
    <Panel title={title} actions={<Button size="sm" variant="outline" nativeButton={false} render={<Link href={href} />}>{cta} <ArrowRight aria-hidden /></Button>}>
      {!x ? (
        <Skeleton className="h-20" />
      ) : (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { label: "Complete", value: x.valid, cls: "text-status-good-text" },
            { label: "Expiring soon", value: x.expiringSoon, cls: x.expiringSoon ? "text-status-warning-text" : "" },
            { label: "Expired", value: x.expired, cls: x.expired ? "text-status-critical-text" : "" },
            { label: "Missing a document", value: x.missing, cls: x.missing ? "text-status-warning-text" : "" },
          ].map((m) => (
            <div key={m.label} className="rounded-lg bg-muted/40 px-3 py-2">
              <dt className="text-xs text-muted-foreground">{m.label}</dt>
              <dd className={cn("text-xl font-semibold tabular-nums", m.cls)}>{m.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </Panel>
  );
  return (
    <div className="grid gap-3">
      <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
        <FileText className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <span>
          Documents are files (RC, insurance, PUC, fitness, permits, driving licence), uploaded on each vehicle or driver with their expiry date. An Excel import adds data rows only; it does not attach documents.
        </span>
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        {block("Vehicle documents", s?.vehicles, "/vehicles?docs=attention", "Vehicles needing documents")}
        {block("Driver documents", s?.drivers, "/drivers", "Drivers")}
      </div>
      <Panel title="How to upload">
        <ol className="grid gap-1.5 text-sm">
          <li>1. Open a vehicle (Vehicles → the truck) and go to <strong>Documents & compliance</strong>, or open a driver.</li>
          <li>2. Choose <strong>Add document</strong>, pick the type and expiry date, and attach the PDF or photo.</li>
          <li>3. To renew, upload the new copy on the same type; the old one moves to history and can still be downloaded.</li>
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/documents" />}>
            Documents register
          </Button>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/vehicles?docs=missing" />}>
            Vehicles missing a document
          </Button>
        </div>
      </Panel>
    </div>
  );
}
