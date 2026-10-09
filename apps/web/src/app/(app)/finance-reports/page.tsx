"use client";

import { REPORTS, type ReportKey } from "@vms/contracts";
import type { Permission } from "@vms/permissions";
import { Eye, FileSpreadsheet, FileText, Loader2, Lock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import { downloadFile, errorMessage } from "@/lib/api/client";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";

/**
 * Finance reports and downloads: the finance reports of the main Reports page, one period for all,
 * downloaded as CSV or Excel exactly as filtered. The server applies the same permissions and
 * organization scope as the screens (and records every export in the audit log).
 */
const FINANCE_REPORTS: { key: ReportKey; label?: string; needs: Permission; status?: boolean }[] = [
  { key: "advances", needs: "advance.read", status: true },
  { key: "advance_status", needs: "advance.read" },
  { key: "driver_payments", needs: "advance.read" },
  { key: "fuel_cost", label: "Fuel expenses", needs: "fuel.read" },
  { key: "toll", label: "Toll expenses", needs: "trip.read" },
  { key: "expense_summary", label: "Expenses", needs: "finance.read" },
  { key: "income_summary", label: "Income", needs: "finance.read" },
  { key: "payments", label: "Billing collections and payments", needs: "finance.read" },
  { key: "invoices", label: "Invoices (billing)", needs: "finance.read" },
  { key: "vehicle_pnl", label: "Vehicle-wise finance summary", needs: "finance.read" },
  { key: "monthly_finance", needs: "finance.read" },
];

export default function FinanceReportsPage() {
  const can = useCan();
  const today = localToday();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const list = FINANCE_REPORTS.filter((r) => can(r.needs)).map((r) => ({ ...r, def: REPORTS.find((d) => d.key === r.key)! }));
  if (!can("report.read") || !list.length)
    return <EmptyState icon={Lock} title="No report access" text="Your role cannot open finance reports. Ask an administrator for the Finance Manager role." />;
  const canExport = can("report.export");

  const query = (r: (typeof list)[number]) => {
    const filters = r.def.filters as readonly string[];
    return {
      ...(filters.includes("period") ? { from, to } : {}),
      ...(r.status && status ? { status } : {}),
    };
  };
  const download = async (r: (typeof list)[number], format: "csv" | "xlsx") => {
    const id = `${r.key}:${format}`;
    setBusy(id);
    try {
      await downloadFile(`/reports/${r.key}/export`, { ...query(r), format }, `${r.key}-${from}-${to}.${format}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader title="Reports & downloads" description="Finance reports for the chosen period, as CSV or Excel. Each file starts with the report name, period and when it was made." />
      <div className="vms-card mb-4 flex flex-wrap items-end gap-3 p-4">
        <label className="grid gap-1 text-xs text-muted-foreground">
          From
          <TextInput type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-9 w-40" />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          To
          <TextInput type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} className="h-9 w-40" />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          Payment status (advances)
          <NativeSelect value={status} onChange={(e) => setStatus(e.target.value)} className="h-9 w-44">
            <option value="">All</option>
            <option value="pending">Pending</option>
            <option value="paid">Paid</option>
            <option value="rejected">Rejected</option>
            <option value="cancelled">Cancelled</option>
          </NativeSelect>
        </label>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
        {list.map((r) => {
          const view = `/reports?${new URLSearchParams({ report: r.key, ...query(r) }).toString()}`;
          return (
            <li key={r.key} className="vms-card flex flex-col gap-3 p-4">
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold">{r.label ?? r.def.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{r.def.description}</p>
                {r.status && status && <p className="mt-1 text-xs font-medium text-primary">Only {status} advances</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" nativeButton={false} render={<Link href={view} />}>
                  <Eye aria-hidden /> View
                </Button>
                {canExport && (
                  <>
                    <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void download(r, "csv")}>
                      {busy === `${r.key}:csv` ? <Loader2 className="animate-spin" aria-hidden /> : <FileText aria-hidden />} CSV
                    </Button>
                    <Button size="sm" disabled={!!busy} onClick={() => void download(r, "xlsx")}>
                      {busy === `${r.key}:xlsx` ? <Loader2 className="animate-spin" aria-hidden /> : <FileSpreadsheet aria-hidden />} Excel
                    </Button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
