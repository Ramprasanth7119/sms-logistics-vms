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
type Filters = Partial<Record<"from" | "to" | "vendorId" | "vehicleId" | "driverId" | "customerId" | "status" | "category" | "station", string>>;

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

/** Vehicle classes for the toll estimate (NHAI categories; MRF's container trucks are multi-axle). */
const TOLL_CLASSES = [
  { value: "mav", label: "Multi-axle truck (4–6 axles)" },
  { value: "three_axle", label: "3-axle truck" },
  { value: "two_axle", label: "2-axle truck" },
];

const PRESETS = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
];

function cell(v: string | number | null | undefined, c: ReportColumn, tz?: string): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (c.type) {
    case "money":
      // Rates per litre need the paise (₹92.40); amounts are shown in whole rupees.
      return c.key === "price" ? `₹${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : formatMoney(String(v));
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

/**
 * Example fills for "Daily fuel by bunk", shown only on screen to preview the layout, print and
 * messages. Built in the browser; nothing is saved and no other screen sees them.
 */
function sampleFuelByBunk(day: string): ReportResult {
  const PRICE = 92.4;
  const fills: [string, string, string, number, string][] = [
    ["BPCL Arakkonam", "06:40", "TN36BS9347", 210, "NIBIN PAUL A"],
    ["BPCL Arakkonam", "08:15", "TN36BS8084", 180, "NANDHA KUMAR M"],
    ["BPCL Arakkonam", "11:05", "TN36BT8827", 225, "POONGAWANAM P"],
    ["BPCL Arakkonam", "16:30", "TN36BS7527", 160, "SENTHILNADHAN J"],
    ["HP Perambalur", "05:55", "TN36BS9355", 240, "Rashid Usman"],
    ["HP Perambalur", "09:20", "TN36BT8632", 200, "PATHMANABAN M R"],
    ["HP Perambalur", "13:45", "TN36BV7405", 190, "MANOJ KUMAR V S"],
    ["HP Perambalur", "18:10", "TN36BS8120", 215, "MEHABOOB C M"],
    ["IOCL Krishnagiri", "07:30", "TN36BS9707", 230, "S Seenivasan"],
    ["IOCL Krishnagiri", "10:50", "TN36BS7509", 175, "Arunkumar"],
    ["IOCL Krishnagiri", "14:25", "TN36BT8438", 205, "SivaLingam"],
    ["IOCL Krishnagiri", "20:40", "TN36BS3139", 185, "Ramamoorthy"],
  ];
  const rows: ReportResult["rows"] = [];
  const links: (string | null)[] = [];
  let bill = 4801;
  for (const bunk of [...new Set(fills.map((f) => f[0]))]) {
    const mine = fills.filter((f) => f[0] === bunk);
    const litres = mine.reduce((t, f) => t + f[3], 0);
    rows.push({ _kind: "group", filledAt: bunk, vehicle: `${mine.length} fills`, driver: null, litres, price: null, cost: (litres * PRICE).toFixed(2), bill: null });
    links.push(null);
    for (const [, time, vehicle, l, driver] of mine) {
      rows.push({ filledAt: new Date(`${day}T${time}:00+05:30`).toISOString(), vehicle, driver, litres: l, price: PRICE.toFixed(2), cost: (l * PRICE).toFixed(2), bill: `SMPL-${bill++}` });
      links.push(null);
    }
  }
  const total = fills.reduce((t, f) => t + f[3], 0);
  return {
    key: "fuel_by_bunk",
    title: "Daily fuel by bunk",
    from: day,
    to: day,
    columns: [
      { key: "filledAt", label: "Time", type: "datetime" },
      { key: "vehicle", label: "Vehicle", type: "text" },
      { key: "driver", label: "Driver", type: "text" },
      { key: "litres", label: "Litres", type: "number" },
      { key: "price", label: "₹ / litre", type: "money" },
      { key: "cost", label: "Amount", type: "money" },
      { key: "bill", label: "Bill no.", type: "text" },
    ],
    rows,
    totals: { litres: total, cost: (total * PRICE).toFixed(2) },
    links,
    truncated: false,
    generatedAt: new Date().toISOString(),
  };
}

/** One message per bunk with the day's fills, to copy or send on WhatsApp. */
function BunkMessages({ r }: { r: ReportResult }) {
  const blocks: { bunk: string; lines: string[]; total: string }[] = [];
  for (const row of r.rows) {
    if (row._kind === "group") {
      blocks.push({ bunk: String(row.filledAt), lines: [], total: `${Number(row.litres ?? 0).toLocaleString("en-IN")} L · ${formatMoney(String(row.cost ?? "0"))}` });
      continue;
    }
    const b = blocks[blocks.length - 1];
    if (!b) continue;
    const t = new Date(String(row.filledAt)).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    b.lines.push(`${b.lines.length + 1}. ${formatRegistration(String(row.vehicle))} · ${t} · ${Number(row.litres ?? 0).toLocaleString("en-IN")} L · ${formatMoney(String(row.cost ?? "0"))}${row.bill ? ` · Bill ${row.bill}` : ""}`);
  }
  if (!blocks.length) return null;
  const period = r.from && r.to ? (r.from === r.to ? formatDate(r.from) : `${formatDate(r.from)} – ${formatDate(r.to)}`) : "";
  const text = (b: (typeof blocks)[number]) => [`SMS Logistics — diesel filled at ${b.bunk}, ${period}`, ...b.lines, `Total: ${b.total}`].join("\n");
  return (
    <section className="border-t border-border px-4 py-3 print:hidden" aria-label="Messages for the bunks">
      <h3 className="mb-2 text-sm font-semibold">Message for each bunk</h3>
      <ul className="grid gap-2 md:grid-cols-2">
        {blocks.map((b) => (
          <li key={b.bunk} className="rounded-lg border border-border p-3">
            <pre className="max-h-40 overflow-auto font-sans text-xs whitespace-pre-wrap">{text(b)}</pre>
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigator.clipboard?.writeText(text(b)).then(() => toast.success(`Message for ${b.bunk} copied`), () => toast.error("Could not copy"))}
              >
                Copy
              </Button>
              <Button size="sm" variant="outline" nativeButton={false} render={<a href={`https://wa.me/?text=${encodeURIComponent(text(b))}`} target="_blank" rel="noreferrer" />}>
                WhatsApp
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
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
  const stations = useQuery({ queryKey: [tenant, "fuel", "stations"], queryFn: () => api<string[]>("/fuel/stations"), enabled: has("station"), staleTime: 5 * 60_000 });
  const needsVehicle = report.key === "gps_history" && !filters.vehicleId;
  const result = useQuery({
    queryKey: [tenant, "reports", report.key, filters],
    queryFn: () => api<ReportResult>(`/reports/${report.key}`, { query: filters }),
    enabled: !needsVehicle,
    retry: false,
  });
  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setFilters({ ...filters, [k]: e.target.value || undefined, ...(k === "vendorId" ? { vehicleId: undefined } : {}) });
  // "Show sample" (daily fuel report only): example fills to preview the layout; never saved.
  const [sample, setSample] = useState(false);
  const showSample = sample && report.key === "fuel_by_bunk";
  const r = showSample ? sampleFuelByBunk(localDay()) : result.data;
  const statuses = STATUSES[report.key];
  const categories = report.key === "toll" ? TOLL_CLASSES : report.key === "alert_history" ? ALERT_TYPES.map((t) => ({ value: t, label: ALERT_TYPE_LABELS[t] })) : (cats.data ?? []).filter((c) => c.kind === (report.key === "income_summary" ? "income" : "expense")).map((c) => ({ value: c.code, label: c.name }));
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
    ...(showSample ? [{ label: "Data", value: "SAMPLE — example fills, not real" }] : []),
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
          <div className="flex flex-wrap gap-2">
            {report.key === "fuel_by_bunk" && (
              <Button variant={showSample ? "default" : "ghost"} size="sm" aria-pressed={showSample} onClick={() => setSample(!showSample)}>
                {showSample ? "Back to real data" : "Show sample"}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => window.print()} disabled={!r}>
              <Printer aria-hidden /> Print / PDF
            </Button>
            {can("report.export") && (
              <Button size="sm" onClick={() => void exportCsv()} disabled={!r || exporting || showSample} title={showSample ? "Sample data is for viewing only" : undefined}>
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
          {has("station") && (
            <Field label="Petrol bunk">
              {(id) => (
                <NativeSelect id={id} value={filters.station ?? ""} onChange={set("station")}>
                  <option value="">All bunks</option>
                  {(stations.data ?? []).map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
          {has("category") && categories.length > 0 && (
            <Field label={report.key === "toll" ? "Vehicle class" : report.key === "alert_history" ? "Type" : "Category"}>
              {(id) => (
                <NativeSelect id={id} value={filters.category ?? (report.key === "toll" ? "mav" : "")} onChange={set("category")}>
                  {report.key !== "toll" && <option value="">All</option>}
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
            {[
              { label: "Today", back: 0 },
              { label: "Yesterday", back: 1 },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted"
                onClick={() => {
                  const day = new Date(Date.parse(`${localDay()}T00:00:00Z`) - p.back * 86_400_000).toISOString().slice(0, 10);
                  setFilters({ ...filters, from: day, to: day });
                }}
              >
                {p.label}
              </button>
            ))}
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
        {showSample && (
          <p className="border-b border-status-warning/40 bg-status-warning/12 px-4 py-2 text-xs font-medium text-status-warning-text" role="status">
            SAMPLE DATA — 12 example fills to show the layout. Not real, not saved, not in any other report.
          </p>
        )}
        {needsVehicle ? (
          <EmptyState icon={FileBarChart} title="Choose a vehicle" text="GPS history is shown for one vehicle at a time, up to 7 days." />
        ) : result.isLoading && !showSample ? (
          <Skeleton className="m-5 h-64" />
        ) : result.error && !showSample ? (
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
                    if (row._kind === "group")
                      return (
                        <tr key={i} data-kind="group" className="border-t-2 border-border bg-brand-soft font-semibold">
                          {r.columns.map((c, j) => (
                            <td key={c.key} className={cn("px-3 py-2 whitespace-nowrap", j > 0 && c.type !== "text" && "text-right tabular-nums")}>
                              {j === 0 ? String(row[c.key] ?? "") : row[c.key] === null || row[c.key] === undefined ? "" : cell(row[c.key], c, tz)}
                            </td>
                          ))}
                        </tr>
                      );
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
            {report.key === "toll" && (
              <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
                Estimated toll: road distance (map distance × 1.25) × NHAI user-fee rate for the class (2007-08 base rate × about 2.05 after yearly revisions), on about 85% of the lane; one plaza per ~60 km. A recorded toll expense on the trip always replaces the estimate.
              </p>
            )}
            {report.key === "fuel_by_bunk" && <BunkMessages r={r} />}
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
  const filters: Filters = Object.fromEntries(["from", "to", "vendorId", "vehicleId", "driverId", "customerId", "status", "category", "station"].map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v));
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
