"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ComplianceSummary, DOCUMENT_TYPE_LABELS, type DocumentItem, type Page } from "@vms/contracts";
import { AlertTriangle, CheckCircle2, FileQuestion, FileText, Loader2, Truck, Users, XCircle } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { KpiCard } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { ComplianceCalendarPanel } from "@/components/fleet/compliance-calendar";
import { EXPIRY_STATUS, FilterChips, StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatDate, formatRegistration } from "@/lib/format";

type Expiry = "expired" | "expiring_soon" | "valid";

function ComplianceBar({ label, icon: Icon, c }: { label: string; icon: typeof Truck; c: ComplianceSummary["vehicles"] }) {
  const total = c.valid + c.expiringSoon + c.expired + c.missing || 1;
  const parts = [
    { key: "valid", n: c.valid, cls: "bg-status-good", label: "Valid" },
    { key: "expiring", n: c.expiringSoon, cls: "bg-status-warning", label: "Expiring in 30 days" },
    { key: "missing", n: c.missing, cls: "bg-status-serious", label: "Missing documents" },
    { key: "expired", n: c.expired, cls: "bg-status-critical", label: "Expired" },
  ];
  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-sm font-medium">
        <Icon className="size-4 text-muted-foreground" aria-hidden /> {label}
        <span className="text-muted-foreground">· {total} total</span>
      </p>
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={parts.map((p) => `${p.label}: ${p.n}`).join(", ")}>
        {parts.map((p) => p.n > 0 && <span key={p.key} className={p.cls} style={{ width: `${(p.n / total) * 100}%` }} />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span className={`size-2.5 rounded-[3px] ${p.cls}`} aria-hidden />
            {p.label} <span className="font-medium text-foreground tabular-nums">{p.n}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function CompliancePage() {
  const tenant = useTenantKey();
  const [expiry, setExpiry] = useState<Expiry>("expired");
  const [ownerType, setOwnerType] = useState<"all" | "vehicle" | "driver" | "vendor">("all");
  const summary = useQuery({ queryKey: [tenant, "documents", "compliance"], queryFn: () => api<ComplianceSummary>("/compliance/summary") });
  const list = useInfiniteQuery({
    queryKey: [tenant, "documents", "list", expiry, ownerType],
    queryFn: ({ pageParam }) =>
      api<Page<DocumentItem>>("/documents", { query: { expiry, ownerType: ownerType === "all" ? undefined : ownerType, limit: 100, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const s = summary.data;
  const ownerHref = (d: DocumentItem) => (d.ownerType === "vehicle" ? `/vehicles/view?id=${d.ownerId}` : d.ownerType === "driver" ? `/drivers?id=${d.ownerId}` : `/vendors/view?id=${d.ownerId}`);

  return (
    <>
      <PageHeader title="Documents & compliance" description="RC, insurance, PUC, fitness, permits and driving licences across the fleet, with reminders before they expire." />
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Vehicles with expired documents" value={s?.vehicles.expired ?? "—"} icon={XCircle} tone="red" onClick={() => setExpiry("expired")} active={expiry === "expired"} />
        <KpiCard label="Expiring in 30 days" value={s ? s.vehicles.expiringSoon + s.drivers.expiringSoon : "—"} sub="vehicles + driver licences" icon={AlertTriangle} tone="amber" onClick={() => setExpiry("expiring_soon")} active={expiry === "expiring_soon"} />
        <KpiCard label="Vehicles missing a required document" value={s?.vehicles.missing ?? "—"} sub="RC, insurance, PUC or fitness" icon={FileQuestion} tone="orange" />
        <KpiCard label="Fully compliant vehicles" value={s?.vehicles.valid ?? "—"} icon={CheckCircle2} tone="emerald" onClick={() => setExpiry("valid")} active={expiry === "valid"} />
      </div>
      <ComplianceCalendarPanel />
      {s && (
        <Panel className="mb-4" title="Compliance overview" description="Each vehicle and driver is counted once, in its worst state.">
          <div className="grid gap-6 lg:grid-cols-2">
            <ComplianceBar label="Vehicles" icon={Truck} c={s.vehicles} />
            <ComplianceBar label="Driver licences" icon={Users} c={s.drivers} />
          </div>
        </Panel>
      )}
      <Panel
        bodyClassName="p-0"
        title={expiry === "expired" ? "Expired documents" : expiry === "expiring_soon" ? "Expiring within 30 days" : "Valid documents"}
        actions={
          <FilterChips
            label="Record type"
            value={ownerType}
            onChange={setOwnerType}
            options={[
              { value: "all", label: "All" },
              { value: "vehicle", label: "Vehicles" },
              { value: "driver", label: "Drivers" },
              { value: "vendor", label: "Vendors" },
            ]}
          />
        }
      >
        {list.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : items.length === 0 ? (
          <EmptyState icon={FileText} title="Nothing here" text="No documents match this filter." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-5 py-2.5 font-medium">Record</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Document</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Number</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Expires</th>
                  <th scope="col" className="px-5 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((d) => (
                  <tr key={d.id} className="hover:bg-muted/40">
                    <td className="px-5 py-2.5">
                      <Link href={ownerHref(d)} className="font-medium text-primary hover:underline">
                        {d.ownerType === "vehicle" ? formatRegistration(d.ownerLabel) : d.ownerLabel}
                      </Link>
                      <span className="block text-xs capitalize text-muted-foreground">{d.ownerType}</span>
                    </td>
                    <td className="px-3 py-2.5">{DOCUMENT_TYPE_LABELS[d.docType] ?? d.docType}</td>
                    <td className="px-3 py-2.5 font-mono text-xs">{d.number ?? "—"}</td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {formatDate(d.expiresOn)}
                      {d.daysToExpiry !== null && (
                        <span className="block text-xs text-muted-foreground">{d.daysToExpiry < 0 ? `${-d.daysToExpiry} days ago` : `in ${d.daysToExpiry} days`}</span>
                      )}
                    </td>
                    <td className="px-5 py-2.5">
                      <StatusPill styles={EXPIRY_STATUS} value={d.expiryStatus} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {list.hasNextPage && (
              <div className="border-t border-border p-3 text-center">
                <Button variant="ghost" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
                  {list.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />}
                  Load more
                </Button>
              </div>
            )}
          </div>
        )}
      </Panel>
    </>
  );
}
