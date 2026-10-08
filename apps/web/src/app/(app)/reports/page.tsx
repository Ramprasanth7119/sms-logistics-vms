"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ALERT_TYPE_LABELS, ALERT_TYPES, type CategoryItem, type Page, type ReportColumn, type ReportResult, REPORTS, type ReportKey } from "@vms/contracts";
import { Download, FileBarChart, Loader2, Printer } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { type PrintFact, PrintFooter, PrintHeader, usePrintTitle } from "@/components/common/print";
import { SheetExports } from "@/components/operations/sheet-exports";
import { localDay } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { api, downloadFile, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatMoney, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

type Catalog = (typeof REPORTS)[number];
type Filters = Partial<Record<"from" | "to" | "vendorId" | "vehicleId" | "driverId" | "customerId" | "status" | "category", string>>;

const STATUSES: Partial<Record<ReportKey, { value: string; label: string }[]>> = {
  trip_history: ["scheduled", "assigned", "dispatched", "running", "arrived", "completed", "cancelled"].map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) })),
  fuel_cost: [
    { value: "pending", label: "Pending" },
    { value: "approved", label: "Approved" },
    { value: "rejected", label: "Rejected" },
  ],
  invoices: [
    { value: "draft", label: "Draft" },
    { value: "issued", label: "Issued" },
    { value: "partially_paid", label: "Part paid" },
    { value: "paid", label: "Paid" },
    { value: "cancelled", label: "Cancelled" },
  ],
  bills: [
    { value: "draft", label: "To approve" },
    { value: "approved", label: "Approved" },
    { value: "partially_paid", label: "Part paid" },
    { value: "paid", label: "Paid" },
    { value: "cancelled", label: "Cancelled" },
  ],
  payments: [
    { value: "received", label: "Received" },
    { value: "paid", label: "Paid" },
  ],
  alert_history: [
    { value: "open", label: "Open" },
    { value: "acknowledged", label: "Acknowledged" },
    { value: "resolved", label: "Resolved" },
  ],
  compliance: [
    { value: "valid", label: "Valid" },
    { value: "expiring_soon", label: "Expiring soon" },
    { value: "expired", label: "Expired" },
    { value: "no_expiry", label: "No expiry" },
  ],
  maintenance: [
    { value: "open", label: "Open" },
    { value: "in_progress", label: "In progress" },
    { value: "completed", label: "Completed" },
    { value: "cancelled", label: "Cancelled" },
  ],
};

const PRESETS = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
];

function cell(v: string | number | null | undefined, c: ReportColumn, tz?: string): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (c.type) {
    case "money":
      return formatMoney(String(v));
    case "km":
    case "number":
      return typeof v === "number" ? v.toLocaleString("en-IN") : String(v);
    case "percent":
      return `${v}%`;
    case "date":
      return formatDate(String(v));
    case "datetime":
      return formatDateTime(String(v), tz);
    default:
      return c.key === "vehicle" || (c.key === "name" && /^[A-Z]{2}\d/.test(String(v))) ? formatRegistration(String(v)) : String(v);
  }
}

/** Status words across all reports, by meaning: done, under way, waiting, stopped. */
const STATUS_TONE: Record<string, string> = {
  ...Object.fromEntries(["completed", "paid", "resolved", "valid", "received", "approved", "active"].map((k) => [k, "bg-status-good"])),
  ...Object.fromEntries(["running", "dispatched", "arrived", "issued", "in_progress", "acknowledged", "in_transit"].map((k) => [k, "bg-[var(--series-1)]"])),
  ...Object.fromEntries(["scheduled", "assigned", "draft", "open", "pending", "requested", "expiring_soon", "partially_paid"].map((k) => [k, "bg-status-warning"])),
  ...Object.fromEntries(["cancelled", "rejected", "expired", "overdue", "critical"].map((k) => [k, "bg-status-critical"])),
};

function StatusCell({ value }: { value: string }) {
  const label = value.replace(/_/g, " ");
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("size-2 shrink-0 rounded-full", STATUS_TONE[value] ?? "bg-subtle")} aria-hidden />
      {label[0]!.toUpperCase() + label.slice(1)}
    </span>
  );
}

function Options({ kind }: { kind: "customers" | "drivers" }) {
  const tenant = useTenantKey();
  const q = useQuery({ queryKey: [tenant, kind, "options"], queryFn: async () => (await api<Page<{ id: string; name: string }>>(`/${kind}`, { query: { limit: 200 } })).items, staleTime: 5 * 60_000 });
  return (
    <>
      {(q.data ?? []).map((x) => (
        <option key={x.id} value={x.id}>
          {x.name}
        </option>
      ))}
    </>
  );
}

function VehicleOptions({ vendorId }: { vendorId?: string }) {
  const tenant = useTenantKey();
  const q = useQuery({
    queryKey: [tenant, "vehicles", "list", { vendorId, picker: "reports" }],
    queryFn: () => api<Page<{ id: string; registrationNumber: string }>>("/vehicles", { query: { vendorId, limit: 200 } }),
  });
  return (
    <>
      {(q.data?.items ?? []).map((v) => (
        <option key={v.id} value={v.id}>
          {formatRegistration(v.registrationNumber)}
        </option>
      ))}
    </>
  );
}

function ReportRunner({ report, filters, setFilters }: { report: Catalog; filters: Filters; setFilters: (f: Filters) => void }) {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const tz = useSession((s) => s.me?.tenant?.timezone);
  const me = useSession((s) => s.me);
  const qc = useQueryClient();
  const vendors = useVendorOptions();
  const cats = useQuery({ queryKey: [tenant, "finance", "categories"], queryFn: () => api<CategoryItem[]>("/finance/categories"), enabled: report.key === "expense_summary" || report.key === "income_summary" });
  const [exporting, setExporting] = useState(false);
  const has = (f: string) => (report.filters as readonly string[]).includes(f);
  const needsVehicle = report.key === "gps_history" && !filters.vehicleId;
  const result = useQuery({
    queryKey: [tenant, "reports", report.key, filters],
    queryFn: () => api<ReportResult>(`/reports/${report.key}`, { query: filters }),
    enabled: !needsVehicle,
    retry: false,
  });
  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setFilters({ ...filters, [k]: e.target.value || undefined, ...(k === "vendorId" ? { vehicleId: undefined } : {}) });
  const r = result.data;
  const statuses = STATUSES[report.key];
  const categories = report.key === "alert_history" ? ALERT_TYPES.map((t) => ({ value: t, label: ALERT_TYPE_LABELS[t] })) : (cats.data ?? []).filter((c) => c.kind === (report.key === "income_summary" ? "income" : "expense")).map((c) => ({ value: c.code, label: c.name }));
  // More than seven columns do not fit a portrait A4 page.
  const wide = (r?.columns.length ?? 0) > 7;
  useEffect(() => {
    document.documentElement.classList.toggle("vms-print-wide", wide);
    return () => document.documentElement.classList.remove("vms-print-wide");
  }, [wide]);
  const period = r?.from && r.to ? `${formatDate(r.from)} – ${formatDate(r.to)}` : null;
  usePrintTitle(r ? `${report.title}${r.from && r.to ? ` ${r.from} to ${r.to}` : ""} - SMS Logistics` : null);
  // What the printed copy was filtered on, by name, so it explains itself on paper.
  const optionName = (key: unknown[], id: string | undefined) => {
    if (!id) return null;
    const data = qc.getQueryData<{ id: string; name?: string; registrationNumber?: string }[] | Page<{ id: string; registrationNumber: string }>>(key);
    const list = Array.isArray(data) ? data : (data?.items ?? []);
    const hit = list.find((x) => x.id === id) as { name?: string; registrationNumber?: string } | undefined;
    return hit ? (hit.name ?? formatRegistration(hit.registrationNumber ?? "")) : "Selected";
  };
  const facts: PrintFact[] = [
    ...(period ? [{ label: "Period", value: period }] : []),
    { label: "Vendor", value: vendors.data?.find((v) => v.id === filters.vendorId)?.name ?? "All vendors" },
    ...(filters.vehicleId ? [{ label: "Vehicle", value: optionName([tenant, "vehicles", "list", { vendorId: filters.vendorId, picker: "reports" }], filters.vehicleId)! }] : []),
    ...(filters.driverId ? [{ label: "Driver", value: optionName([tenant, "drivers", "options"], filters.driverId)! }] : []),
    ...(filters.customerId ? [{ label: "Customer", value: optionName([tenant, "customers", "options"], filters.customerId)! }] : []),
    ...(filters.status ? [{ label: report.key === "payments" ? "Direction" : "Status", value: statuses?.find((x) => x.value === filters.status)?.label ?? filters.status }] : []),
    ...(filters.category ? [{ label: report.key === "alert_history" ? "Type" : "Category", value: categories.find((c) => c.value === filters.category)?.label ?? filters.category }] : []),
    { label: "Rows", value: `${(r?.rows.length ?? 0).toLocaleString("en-IN")}${r?.truncated ? " (first 5,000)" : ""}` },
    { label: "Printed", value: formatDateTime(new Date().toISOString(), tz) },
    ...(me ? [{ label: "Printed by", value: me.user.name }] : []),
  ];
  // Totals worth a glance at the top: money first, then counts; at most four.
  const highlights: PrintFact[] = r?.totals
    ? r.columns
        .filter((c) => r.totals![c.key] !== undefined && r.totals![c.key] !== null && ["money", "number", "km"].includes(c.type))
        .sort((a, b) => Number(b.type === "money") - Number(a.type === "money"))
        .slice(0, 4)
        .map((c) => ({ label: c.label, value: cell(r.totals![c.key], c, tz) }))
    : [];
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadFile(`/reports/${report.key}/export`, filters, `${report.key}.csv`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };
  return (
    <div className="min-w-0">
      <Panel
        title={report.title}
        description={report.description}
        className="mb-3 print:hidden"
        actions={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => window.print()} disabled={!r}>
              <Printer aria-hidden /> Print / PDF
            </Button>
            {can("report.export") && (
              <Button size="sm" onClick={() => void exportCsv()} disabled={!r || exporting}>
                {exporting ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Excel / CSV
              </Button>
            )}
          </div>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="report-filters">
          {has("period") && (
            <>
              <Field label="From">{(id) => <TextInput id={id} type="date" value={filters.from ?? r?.from ?? ""} max={filters.to ?? r?.to ?? undefined} onChange={set("from")} />}</Field>
              <Field label="To">{(id) => <TextInput id={id} type="date" value={filters.to ?? r?.to ?? ""} min={filters.from ?? r?.from ?? undefined} onChange={set("to")} />}</Field>
            </>
          )}
          {has("vendor") && (vendors.data?.length ?? 0) > 1 && (
            <Field label="Vendor">
              {(id) => (
                <NativeSelect id={id} value={filters.vendorId ?? ""} onChange={set("vendorId")}>
                  <option value="">All vendors</option>
                  {vendors.data!.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
          {has("vehicle") && (
            <Field label="Vehicle">
              {(id) => (
                <NativeSelect id={id} value={filters.vehicleId ?? ""} onChange={set("vehicleId")}>
                  <option value="">{report.key === "gps_history" ? "Choose a vehicle…" : "All vehicles"}</option>
                  <VehicleOptions vendorId={filters.vendorId} />
                </NativeSelect>
              )}
            </Field>
          )}
          {has("driver") && (
            <Field label="Driver">
              {(id) => (
                <NativeSelect id={id} value={filters.driverId ?? ""} onChange={set("driverId")}>
                  <option value="">All drivers</option>
                  <Options kind="drivers" />
                </NativeSelect>
              )}
            </Field>
          )}
          {has("customer") && (
            <Field label="Customer">
              {(id) => (
                <NativeSelect id={id} value={filters.customerId ?? ""} onChange={set("customerId")}>
                  <option value="">All customers</option>
                  <Options kind="customers" />
                </NativeSelect>
              )}
            </Field>
          )}
          {has("status") && statuses && (
            <Field label={report.key === "payments" ? "Direction" : "Status"}>
              {(id) => (
                <NativeSelect id={id} value={filters.status ?? ""} onChange={set("status")}>
                  <option value="">All</option>
                  {statuses.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
          {has("category") && categories.length > 0 && (
            <Field label={report.key === "alert_history" ? "Type" : "Category"}>
              {(id) => (
                <NativeSelect id={id} value={filters.category ?? ""} onChange={set("category")}>
                  <option value="">All</option>
                  {categories.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
        </div>
        {has("period") && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.days}
                type="button"
                className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted"
                onClick={() => {
                  const to = localDay();
                  setFilters({ ...filters, to, from: new Date(Date.parse(`${to}T00:00:00Z`) - (p.days - 1) * 86_400_000).toISOString().slice(0, 10) });
                }}
              >
                Last {p.label}
              </button>
            ))}
            <button
              type="button"
              className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted"
              onClick={() => {
                const to = localDay();
                setFilters({ ...filters, to, from: `${to.slice(0, 7)}-01` });
              }}
            >
              This month
            </button>
          </div>
        )}
      </Panel>

      <div className="mb-4">
        <PrintHeader eyebrow={`${report.group} report`} title={report.title} facts={facts} highlights={highlights} />
      </div>
      <section className="vms-card vms-report-sheet overflow-hidden" aria-live="polite">
        {needsVehicle ? (
          <EmptyState icon={FileBarChart} title="Choose a vehicle" text="GPS history is shown for one vehicle at a time, up to 7 days." />
        ) : result.isLoading ? (
          <Skeleton className="m-5 h-64" />
        ) : result.error ? (
          <p className="p-5 text-sm text-status-critical" role="alert">
            {errorMessage(result.error)}
          </p>
        ) : !r?.rows.length ? (
          <EmptyState icon={FileBarChart} title="No data" text="Nothing matches these filters." />
        ) : (
          <>
            <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground print:hidden">
              <span>
                {r.rows.length.toLocaleString("en-IN")} rows{r.truncated && " (first 5,000 — narrow the filters or export)"}
              </span>
              {r.links.some(Boolean) && <span>Click a row to open it</span>}
            </div>
            <div className="max-h-[70vh] overflow-auto print:max-h-none print:overflow-visible">
              <table className="vms-report-table w-full text-sm" data-testid="report-table">
                <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                  <tr>
                    {r.columns.map((c) => (
                      <th key={c.key} scope="col" className={cn("px-3 py-2 font-medium whitespace-nowrap", c.type === "text" || c.type === "date" || c.type === "datetime" ? "text-left" : "text-right")}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((row, i) => {
                    const link = r.links[i];
                    return (
                      <tr key={i} className={cn("border-t border-border", link && "cursor-pointer hover:bg-muted/50")} onClick={() => link && router.push(link)}>
                        {r.columns.map((c, j) => (
                          <td key={c.key} data-wrap={j > 0 && c.type === "text" && c.key !== "vehicle" ? "" : undefined} className={cn("px-3 py-1.5 whitespace-nowrap", c.type !== "text" && c.type !== "date" && c.type !== "datetime" && "text-right tabular-nums", c.key === "profit" && Number(row[c.key]) < 0 && "text-status-critical")}>
                            {j === 0 && link ? (
                              <Link href={link} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                                {cell(row[c.key], c, tz)}
                              </Link>
                            ) : c.key === "status" && typeof row[c.key] === "string" && row[c.key] ? (
                              <StatusCell value={row[c.key] as string} />
                            ) : (
                              cell(row[c.key], c, tz)
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
                {r.totals && (
                  <tfoot className="sticky bottom-0 bg-card font-semibold">
                    <tr className="border-t-2 border-border">
                      {r.columns.map((c, j) => (
                        <td key={c.key} className={cn("px-3 py-2 whitespace-nowrap", c.type !== "text" && c.type !== "date" && c.type !== "datetime" && "text-right tabular-nums")}>
                          {j === 0 ? "Total" : r.totals![c.key] !== undefined ? cell(r.totals![c.key], c, tz) : ""}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            <PrintFooter note={report.description} />
          </>
        )}
      </section>
    </div>
  );
}

function ReportsScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const tenant = useTenantKey();
  const catalog = useQuery({ queryKey: [tenant, "reports", "catalog"], queryFn: () => api<Catalog[]>("/reports"), staleTime: 10 * 60_000 });
  const key = (params.get("report") as ReportKey | null) ?? catalog.data?.[0]?.key ?? null;
  const report = catalog.data?.find((r) => r.key === key) ?? null;
  const filters: Filters = Object.fromEntries(["from", "to", "vendorId", "vehicleId", "driverId", "customerId", "status", "category"].map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v));
  const go = (k: string, f: Filters) => {
    const sp = new URLSearchParams({ report: k, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Record<string, string> });
    router.replace(`/reports?${sp.toString()}`);
  };
  const groups = [...new Set((catalog.data ?? []).map((r) => r.group))];
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Reports"
          description="Standard reports for the fleet, trips, fuel, finance, tracking and compliance. Print, save as PDF or export to Excel."
          actions={
            <Button variant="outline" nativeButton={false} render={<Link href="/analytics" />}>
              Analytics dashboard
            </Button>
          }
        />
      </div>
      <SheetExports />
      {catalog.isLoading ? (
        <Skeleton className="h-96" />
      ) : !catalog.data?.length ? (
        <EmptyState icon={FileBarChart} title="No reports" text="You do not have access to reports." />
      ) : (
        <div className="grid gap-3 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="Reports" className="print:hidden">
            <NativeSelect aria-label="Report" className="lg:hidden" value={key ?? ""} onChange={(e) => go(e.target.value, filters)}>
              {catalog.data.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.group} · {r.title}
                </option>
              ))}
            </NativeSelect>
            <div className="vms-card hidden p-2 lg:block" data-testid="report-catalog">
              {groups.map((g) => (
                <div key={g} className="mb-2">
                  <p className="px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{g}</p>
                  {catalog.data!
                    .filter((r) => r.group === g)
                    .map((r) => (
                      <button
                        key={r.key}
                        type="button"
                        aria-current={r.key === key ? "page" : undefined}
                        onClick={() => go(r.key, { from: filters.from, to: filters.to, vendorId: filters.vendorId })}
                        className={cn("block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted", r.key === key && "bg-primary/10 font-medium text-primary")}
                      >
                        {r.title}
                      </button>
                    ))}
                </div>
              ))}
            </div>
          </nav>
          {report && <ReportRunner key={report.key} report={report} filters={filters} setFilters={(f) => go(report.key, f)} />}
        </div>
      )}
    </>
  );
}

export default function ReportsPage() {
  return (
    <Suspense>
      <ReportsScreen />
    </Suspense>
  );
}
