"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ALERT_TYPE_LABELS, ALERT_TYPES, type CategoryItem, type Page, type ReportColumn, type ReportResult, REPORTS, type ReportKey } from "@vms/contracts";
import { Download, FileBarChart, Loader2, Printer } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect } from "@/components/common/field";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { type PrintFact, PrintFooter, PrintHeader, usePrintTitle } from "@/components/common/print";
import { localDay } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { api, downloadFile, errorMessage } from "@/lib/api/client";
import { SLOW_QUERY } from "@/lib/api/query-client";
import { ClientSelect } from "@/components/common/client-select";
import { useClientOptions, useDriverOptions, useTenantKey, useVehicleOptions, useVendorOptions } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatMoney, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { tenantTimeZone } from "@/lib/dates";
import { SearchSelect } from "@/components/common/search-select";
import { type FilterChip, ReportFilterBar } from "@/components/reports/filter-bar";
import { Kpi, KpiRow } from "@/components/ds/kpi";
import { ReportPicture } from "@/components/reports/report-picture";

export type Catalog = (typeof REPORTS)[number];

export type Filters = Partial<Record<"from" | "to" | "vendorId" | "vehicleId" | "driverId" | "customerId" | "status" | "category" | "station", string>>;

export const STATUSES: Partial<Record<ReportKey, { value: string; label: string }[]>> = {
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
export const TOLL_CLASSES = [
  { value: "mav", label: "Multi-axle truck (4–6 axles)" },
  { value: "three_axle", label: "3-axle truck" },
  { value: "two_axle", label: "2-axle truck" },
];

export const PRESETS = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
];

export function cell(v: string | number | null | undefined, c: ReportColumn, tz?: string): string {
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
export const STATUS_TONE: Record<string, string> = {
  ...Object.fromEntries(["completed", "paid", "resolved", "valid", "received", "approved", "active"].map((k) => [k, "bg-status-good"])),
  ...Object.fromEntries(["running", "dispatched", "arrived", "issued", "in_progress", "acknowledged", "in_transit"].map((k) => [k, "bg-brand"])),
  ...Object.fromEntries(["scheduled", "assigned", "draft", "open", "pending", "requested", "expiring_soon", "partially_paid"].map((k) => [k, "bg-status-warning"])),
  ...Object.fromEntries(["cancelled", "rejected", "expired", "overdue", "critical"].map((k) => [k, "bg-status-critical"])),
};

export function StatusCell({ value }: { value: string }) {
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
export function sampleFuelByBunk(day: string): ReportResult {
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
export function BunkMessages({ r }: { r: ReportResult }) {
  const blocks: { bunk: string; lines: string[]; total: string }[] = [];
  for (const row of r.rows) {
    if (row._kind === "group") {
      blocks.push({ bunk: String(row.filledAt), lines: [], total: `${Number(row.litres ?? 0).toLocaleString("en-IN")} L · ${formatMoney(String(row.cost ?? "0"))}` });
      continue;
    }
    const b = blocks[blocks.length - 1];
    if (!b) continue;
    const t = new Date(String(row.filledAt)).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: tenantTimeZone() });
    b.lines.push(`${b.lines.length + 1}. ${formatRegistration(String(row.vehicle))} · ${t} · ${Number(row.litres ?? 0).toLocaleString("en-IN")} L · ${formatMoney(String(row.cost ?? "0"))}${row.bill ? ` · Bill ${row.bill}` : ""}`);
  }
  if (!blocks.length) return null;
  const period = r.from && r.to ? (r.from === r.to ? formatDate(r.from) : `${formatDate(r.from)} – ${formatDate(r.to)}`) : "";
  const text = (b: (typeof blocks)[number]) => [`SMS Logistics — diesel filled at ${b.bunk}, ${period}`, ...b.lines, `Total: ${b.total}`].join("\n");
  return (
    <section className="border-t border-border px-5 py-4 sm:px-6 print:hidden" aria-label="Messages for the bunks">
      <h3 className="mb-3 text-[0.9375rem] font-semibold">Message for each bunk</h3>
      <ul className="grid gap-2 md:grid-cols-2">
        {blocks.map((b) => (
          <li key={b.bunk} className="vms-tile p-4">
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

export function DriverPicker({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const drivers = useDriverOptions({}, { selectedId: value || null });
  return (
    <SearchSelect
      id={id}
      value={value}
      onChange={onChange}
      loading={drivers.isLoading}
      clearable
      placeholder="All drivers"
      searchPlaceholder="Name, ID or phone"
      onSearch={drivers.setSearch}
      footnote={drivers.footnote}
      options={drivers.items.map((d) => ({ value: d.id, label: d.name, hint: d.code }))}
    />
  );
}

export function Options({ kind }: { kind: "customers" }) {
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

export function VehiclePicker({ id, vendorId, value, onChange, placeholder }: { id: string; vendorId?: string; value: string; onChange: (v: string) => void; placeholder: string }) {
  const vehicles = useVehicleOptions({ vendorId: vendorId || null }, { selectedId: value || null });
  return (
    <SearchSelect
      id={id}
      value={value}
      onChange={onChange}
      loading={vehicles.isLoading}
      clearable
      placeholder={placeholder}
      searchPlaceholder="Vehicle number, e.g. 2165"
      onSearch={vehicles.setSearch}
      footnote={vehicles.footnote}
      options={vehicles.items.map((v) => ({ value: v.id, label: formatRegistration(v.registrationNumber) }))}
    />
  );
}

export function ReportRunner({ report, filters, setFilters }: { report: Catalog; filters: Filters; setFilters: (f: Filters) => void }) {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const tz = useSession((s) => s.me?.tenant?.timezone);
  const me = useSession((s) => s.me);
  const qc = useQueryClient();
  const vendors = useVendorOptions();
  const clients = useClientOptions();
  const cats = useQuery({ queryKey: [tenant, "finance", "categories"], queryFn: () => api<CategoryItem[]>("/finance/categories"), enabled: report.key === "expense_summary" || report.key === "income_summary" });
  const [exporting, setExporting] = useState(false);
  const has = (f: string) => (report.filters as readonly string[]).includes(f);
  // The same lists the pickers read (shared cache), so the chips and the printed header name the choice.
  const vehiclePick = useVehicleOptions({ vendorId: filters.vendorId || null }, { selectedId: filters.vehicleId || null, enabled: !!filters.vehicleId });
  const driverPick = useDriverOptions({}, { selectedId: filters.driverId || null, enabled: !!filters.driverId });
  const vehicleName = (() => {
    const v = vehiclePick.items.find((x) => x.id === filters.vehicleId);
    return v ? formatRegistration(v.registrationNumber) : "Vehicle";
  })();
  const driverName = driverPick.items.find((x) => x.id === filters.driverId)?.name ?? "Driver";
  const stations = useQuery({ queryKey: [tenant, "fuel", "stations"], queryFn: () => api<string[]>("/fuel/stations"), enabled: has("station"), staleTime: 5 * 60_000 });
  const needsVehicle = (report.key === "gps_history" || report.key === "stoppage") && !filters.vehicleId;
  const result = useQuery({
    queryKey: [tenant, "reports", report.key, filters],
    queryFn: () => api<ReportResult>(`/reports/${report.key}`, { query: filters }),
    enabled: !needsVehicle,
    retry: false,
    ...SLOW_QUERY,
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
  const pFrom = filters.from ?? r?.from ?? undefined;
  const pTo = filters.to ?? r?.to ?? undefined;
  const clear = (k: keyof Filters) => () => setFilters({ ...filters, [k]: undefined });
  const tollDefault = report.key === "toll" && filters.category === "mav";
  const chips: FilterChip[] = [
    ...(filters.vendorId ? [{ key: "vendor", label: vendors.data?.find((v) => v.id === filters.vendorId)?.name ?? "Truck owner", clear: () => setFilters({ ...filters, vendorId: undefined, vehicleId: undefined }) }] : []),
    ...(filters.vehicleId ? [{ key: "vehicle", label: vehicleName, clear: clear("vehicleId") }] : []),
    ...(filters.driverId ? [{ key: "driver", label: driverName, clear: clear("driverId") }] : []),
    ...(filters.customerId ? [{ key: "customer", label: clients.data?.find((c) => c.id === filters.customerId)?.label ?? optionName([tenant, "customers", "options"], filters.customerId) ?? "Client", clear: clear("customerId") }] : []),
    ...(filters.status ? [{ key: "status", label: statuses?.find((x) => x.value === filters.status)?.label ?? filters.status, clear: clear("status") }] : []),
    ...(filters.station ? [{ key: "station", label: filters.station, clear: clear("station") }] : []),
    ...(filters.category && !tollDefault ? [{ key: "category", label: categories.find((c) => c.value === filters.category)?.label ?? filters.category, clear: clear("category") }] : []),
  ];
  const fieldCount = [
    has("vehicle"),
    has("driver"),
    has("customer"),
    has("status") && !!statuses,
    has("station"),
    has("category") && categories.length > 0,
  ].filter(Boolean).length;
  const facts: PrintFact[] = [
    ...(period ? [{ label: "Period", value: period }] : []),
    ...(filters.vendorId ? [{ label: "Truck owner", value: vendors.data?.find((v) => v.id === filters.vendorId)?.name ?? "Selected" }] : []),
    ...(filters.vehicleId ? [{ label: "Vehicle", value: vehicleName }] : []),
    ...(filters.driverId ? [{ label: "Driver", value: driverName }] : []),
    ...(filters.customerId ? [{ label: "Client", value: clients.data?.find((c) => c.id === filters.customerId)?.label ?? optionName([tenant, "customers", "options"], filters.customerId) ?? "Selected client" }] : []),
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
        <ReportFilterBar
          period={has("period") && pFrom && pTo ? { from: pFrom, to: pTo } : null}
          onPeriod={(from, to) => setFilters({ ...filters, from, to })}
          chips={chips}
          fieldCount={fieldCount}
          attention={needsVehicle ? "Choose a vehicle under Filters" : undefined}
          onClearAll={() => setFilters({ from: filters.from, to: filters.to })}
          fields={
            <>
          {has("vehicle") && (
            <Field label="Vehicle">
              {(id) => (
                <VehiclePicker
                  id={id}
                  vendorId={filters.vendorId}
                  value={filters.vehicleId ?? ""}
                  onChange={(vehicleId) => set("vehicleId")({ target: { value: vehicleId } })}
                  placeholder={report.key === "gps_history" || report.key === "stoppage" ? "Choose a vehicle…" : "All vehicles"}
                />
              )}
            </Field>
          )}
          {has("driver") && (
            <Field label="Driver">
              {(id) => (
                <DriverPicker id={id} value={filters.driverId ?? ""} onChange={(driverId) => set("driverId")({ target: { value: driverId } })} />
              )}
            </Field>
          )}
          {has("customer") && (
            <Field label="Client">
              {(id) => (
                <ClientSelect
                  id={id}
                  value={filters.customerId ?? ""}
                  onChange={(customerId) => set("customerId")({ target: { value: customerId } })}
                  current={filters.customerId ? { id: filters.customerId, name: clients.data?.find((c) => c.id === filters.customerId)?.label ?? optionName([tenant, "customers", "options"], filters.customerId) ?? "Selected client" } : null}
                />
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
            </>
          }
        />
      </Panel>

      <div className="mb-4">
        <PrintHeader eyebrow={`${report.group} report`} title={report.title} facts={facts} highlights={highlights} />
      </div>
      {highlights.length > 0 && !showSample && !needsVehicle && (
        <div className="ds ds-app print:hidden">
          <KpiRow label={`${report.title} totals`}>
            {highlights.map((h, i) => (
              <Kpi key={h.label} hero={i === 0} label={h.label} value={h.value} />
            ))}
          </KpiRow>
        </div>
      )}
      {r && r.rows.length > 0 && !showSample && !needsVehicle && <ReportPicture report={report.key} r={r} tz={tz} />}
      <section className="vms-card vms-report-sheet overflow-hidden" aria-live="polite">
        {showSample && (
          <p className="tone-warning px-5 py-2.5 text-sm font-medium sm:px-6" role="status">
            Sample data: 12 example fills to show the layout. Not real, not saved, not in any other report.
          </p>
        )}
        {needsVehicle ? (
          <EmptyState icon={FileBarChart} title="Choose a vehicle" text={report.key === "stoppage" ? "The stoppage report is for one vehicle at a time, up to 31 days." : "GPS history is shown for one vehicle at a time, up to 7 days."} />
        ) : result.isLoading && !showSample ? (
          <Skeleton className="m-5 h-64" />
        ) : result.error && !showSample ? (
          <p className="p-5 text-sm text-status-critical" role="alert">
            {errorMessage(result.error)}
          </p>
        ) : !r?.rows.length ? (
          <EmptyState icon={FileBarChart} title="No data" text={report.key === "stoppage" ? "No GPS points for this vehicle in these dates. Live GPS starts after TigerJump access." : "Nothing matches these filters."} />
        ) : (
          <>
            <div className="flex items-center justify-between px-5 py-3 text-xs text-ink-3 sm:px-6 print:hidden">
              <span>
                {r.rows.length.toLocaleString("en-IN")} rows{r.truncated && " (first 5,000; totals hidden — narrow the filters)"}
              </span>
              {r.links.some(Boolean) && <span>Click a row to open it</span>}
            </div>
            <div className="max-h-[70vh] overflow-auto print:max-h-none print:overflow-visible">
              <table className="vms-report-table w-full text-sm" data-testid="report-table">
                <thead className="sticky top-0 z-[1] bg-surface-inset text-xs text-ink-3">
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
                        <tr key={i} data-kind="group" className="bg-surface-warm font-semibold">
                          {r.columns.map((c, j) => (
                            <td key={c.key} className={cn("px-3 py-2 whitespace-nowrap", j > 0 && c.type !== "text" && "num text-right")}>
                              {j === 0 ? String(row[c.key] ?? "") : row[c.key] === null || row[c.key] === undefined ? "" : cell(row[c.key], c, tz)}
                            </td>
                          ))}
                        </tr>
                      );
                    return (
                      <tr key={i} className={cn("border-t border-border", link && "cursor-pointer")} onClick={() => link && router.push(link)}>
                        {r.columns.map((c, j) => (
                          <td key={c.key} data-wrap={j > 0 && c.type === "text" && c.key !== "vehicle" ? "" : undefined} className={cn("px-3 py-1.5 whitespace-nowrap", c.type !== "text" && c.type !== "date" && c.type !== "datetime" && "num text-right", c.key === "profit" && Number(row[c.key]) < 0 && "text-status-critical")}>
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
                  <tfoot className="sticky bottom-0 bg-surface-inset font-semibold">
                    <tr>
                      {r.columns.map((c, j) => (
                        <td key={c.key} className={cn("px-3 py-2 whitespace-nowrap", c.type !== "text" && c.type !== "date" && c.type !== "datetime" && "num text-right")}>
                          {j === 0 ? "Total" : r.totals![c.key] !== undefined ? cell(r.totals![c.key], c, tz) : ""}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {report.key === "toll" && (
              <p className="border-t border-border px-5 py-3 text-xs text-ink-3 sm:px-6">
                Estimated toll: road distance (map distance × 1.25) × NHAI user-fee rate for the class (2007-08 base rate × about 2.05 after yearly revisions), on about 85% of the lane; one plaza per ~60 km. A recorded toll expense on the trip always replaces the estimate.
              </p>
            )}
            {report.key === "fuel_by_bunk" && !showSample && <BunkMessages r={r} />}
            <PrintFooter note={report.description} />
          </>
        )}
      </section>
    </div>
  );
}
