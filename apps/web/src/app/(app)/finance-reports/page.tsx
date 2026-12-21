"use client";

import { REPORTS, type ReportKey } from "@vms/contracts";
import type { Permission } from "@vms/permissions";
import { CalendarRange, FileSpreadsheet, FileText, Fuel, HandCoins, Loader2, Lock, type LucideIcon, Milestone, Receipt, Truck, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader } from "@/components/common/page";
import { PERIODS, type PeriodKey, periodRange } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { downloadFile, errorMessage } from "@/lib/api/client";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";

/**
 * Finance reports and downloads: the finance reports of the main Reports page, one period for all,
 * downloaded as CSV or Excel exactly as filtered. The server applies the same permissions and
 * organization scope as the screens (and records every export in the audit log).
 */
// One report per question; the screens (advances, fuel, expenses, billing) cover the rest.
const FINANCE_REPORTS: { key: ReportKey; label: string; icon: LucideIcon; needs: Permission; status?: boolean }[] = [
  { key: "advances", label: "Advances & settlements", icon: HandCoins, needs: "advance.read", status: true },
  { key: "driver_payments", label: "Driver / payee payments", icon: Users, needs: "advance.read" },
  { key: "fuel_cost", label: "Fuel", icon: Fuel, needs: "fuel.read" },
  { key: "toll", label: "Toll", icon: Milestone, needs: "trip.read" },
  { key: "monthly_finance", label: "Monthly income & expenses", icon: CalendarRange, needs: "finance.read" },
  { key: "vehicle_pnl", label: "Vehicle-wise profit", icon: Truck, needs: "finance.read" },
  { key: "payments", label: "Billing collections", icon: Receipt, needs: "finance.read" },
];

export default function FinanceReportsPage() {
  const can = useCan();
  const today = localToday();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [preset, setPreset] = useState<PeriodKey | "">("this_month");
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
      <div className="vms-card mb-3 flex flex-wrap items-end gap-3 p-5 sm:p-6">
        <label className="grid gap-1.5 text-sm text-ink-3">
          Period
          <NativeSelect
            value={preset}
            onChange={(e) => {
              const key = e.target.value as PeriodKey | "";
              setPreset(key);
              if (key) {
                const r = periodRange(key);
                setFrom(r.from);
                setTo(r.to);
              }
            }}
            className="w-48"
          >
            <option value="">Own dates</option>
            {PERIODS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="grid gap-1.5 text-sm text-ink-3">
          From
          <TextInput type="date" value={from} max={to} onChange={(e) => {
              if (!e.target.value) return;
              setFrom(e.target.value);
              setPreset("");
            }} className="w-40" />
        </label>
        <label className="grid gap-1.5 text-sm text-ink-3">
          To
          <TextInput type="date" value={to} min={from} max={today} onChange={(e) => {
              if (!e.target.value) return;
              setTo(e.target.value);
              setPreset("");
            }} className="w-40" />
        </label>
        <label className="grid gap-1.5 text-sm text-ink-3">
          Payment status (advances)
          <NativeSelect value={status} onChange={(e) => setStatus(e.target.value)} className="w-44">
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
          const Icon = r.icon;
          return (
            <li key={r.key} className="vms-card flex flex-col gap-5 p-5 sm:p-6">
              <div className="flex min-w-0 flex-1 gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-inset text-ink-2">
                  <Icon className="size-5" aria-hidden />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[0.9375rem] font-semibold">{r.label}</h2>
                  <p className="mt-1 text-sm text-ink-3">{r.def.description}</p>
                  {r.status && status && <p className="mt-1 text-xs font-medium text-foreground">Only {status} advances</p>}
                </div>
              </div>
              {canExport ? (
                <div className="flex gap-2">
                  <Button size="sm" className="flex-1" disabled={!!busy} onClick={() => void download(r, "xlsx")}>
                    {busy === `${r.key}:xlsx` ? <Loader2 className="animate-spin" aria-hidden /> : <FileSpreadsheet aria-hidden />} Excel
                  </Button>
                  <Button size="sm" variant="outline" className="flex-1" disabled={!!busy} onClick={() => void download(r, "csv")}>
                    {busy === `${r.key}:csv` ? <Loader2 className="animate-spin" aria-hidden /> : <FileText aria-hidden />} CSV
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-ink-3">Your role can view but not download reports.</p>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
