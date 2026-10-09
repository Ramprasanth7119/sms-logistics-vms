"use client";

import { useQuery } from "@tanstack/react-query";
import type { FinanceOverview } from "@vms/contracts";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Banknote, HandCoins, Hourglass, Landmark, Lock, Receipt, Scale, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DonutChart } from "@/components/charts/donut-chart";
import { TrendLineChart } from "@/components/charts/line-chart";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { TextInput } from "@/components/common/field";
import { KpiCard } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { compactMoney } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";
import { formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Finance portal home: payments (pending now, paid, to settle), the books for a period and their trend
 * (paying happens on Advances & settlements). Ledger figures are posted finance entries only, so fuel, toll and paid advances are each
 * counted once; "Pending" means requested and not paid yet.
 */

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function presets(today: string) {
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(monthStart, -1);
  return [
    { key: "month", label: "This month", from: monthStart, to: today },
    { key: "last-month", label: "Last month", from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
    { key: "7d", label: "Last 7 days", from: addDays(today, -6), to: today },
    { key: "today", label: "Today", from: today, to: today },
  ];
}

export default function FinanceDashboardPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const today = localToday();
  const ranges = presets(today);
  const [range, setRange] = useState({ from: ranges[0]!.from, to: ranges[0]!.to });
  const router = useRouter();
  const allowed = can("finance.read");

  const overview = useQuery({
    queryKey: [tenant, "finance", "overview", range.from, range.to],
    queryFn: () => api<FinanceOverview>("/finance/overview", { query: range }),
    enabled: allowed && range.from <= range.to,
  });

  if (!allowed)
    return (
      <EmptyState icon={Lock} title="No finance access" text="Your role cannot see the finance dashboard. Ask an administrator for the Finance Manager role." />
    );

  const o = overview.data;
  const active = ranges.find((r) => r.from === range.from && r.to === range.to)?.key;
  const expenseCats = o?.ledger.byCategory.filter((c) => c.kind === "expense") ?? [];
  const maxCat = Math.max(1, ...expenseCats.map((c) => Math.abs(Number(c.amount))));
  // chart rows: short axis labels, full dates in the tooltip and table
  const byMonth = o?.series.unit === "month";
  const label = (at: string, long: boolean) =>
    new Date(`${byMonth ? `${at}-01` : at}T00:00:00Z`).toLocaleDateString("en-IN", byMonth ? { month: "short", year: long ? "numeric" : "2-digit", timeZone: "UTC" } : { day: "numeric", month: "short", ...(long ? { year: "numeric" } : {}), timeZone: "UTC" });
  const rows = (o?.series.points ?? []).map((p) => ({
    label: label(p.at, false),
    full: label(p.at, true),
    income: Number(p.income),
    expenses: Number(p.expenses),
    advancesPaid: Number(p.advancesPaid),
  }));
  const anyBooks = rows.some((r) => r.income || r.expenses);
  const anyPaid = rows.some((r) => r.advancesPaid);
  const spend = o
    ? [
        { key: "fuel", label: "Fuel", value: Number(o.ledger.fuel), slot: 1 as const },
        { key: "toll", label: "Toll", value: Number(o.ledger.toll), slot: 2 as const },
        { key: "advances", label: "Driver advances", value: Number(o.ledger.advances), slot: 3 as const },
        { key: "other", label: "Other expenses", value: Number(o.ledger.other), slot: 4 as const },
      ]
    : [];
  const money = (v: number) => formatMoney(String(v));

  return (
    <>
      <PageHeader
        title="Finance"
        description={o ? `${formatDate(o.from)} – ${formatDate(o.to)} · posted entries; pending = not paid yet` : "Advances, payments and the books"}
      />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div role="radiogroup" aria-label="Period" className="flex flex-wrap gap-1 rounded-lg bg-muted p-1 text-sm">
          {ranges.map((r) => (
            <button
              key={r.key}
              type="button"
              role="radio"
              aria-checked={active === r.key}
              onClick={() => setRange({ from: r.from, to: r.to })}
              className={cn("rounded-md px-3 py-1.5", active === r.key ? "bg-card font-medium shadow-xs" : "text-muted-foreground")}
            >
              {r.label}
            </button>
          ))}
        </div>
        <label className="grid gap-1 text-xs text-muted-foreground">
          From
          <TextInput type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} className="h-9 w-40" />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          To
          <TextInput type="date" value={range.to} min={range.from} max={today} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} className="h-9 w-40" />
        </label>
      </div>

      {overview.isError ? (
        <p role="alert" className="mb-4 flex items-center gap-2 rounded-lg bg-destructive/8 px-3 py-2 text-sm text-status-critical">
          <AlertTriangle className="size-4" aria-hidden /> Could not load the figures: {errorMessage(overview.error)}
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => void overview.refetch()}>
            Retry
          </Button>
        </p>
      ) : null}

      {o ? (
        <div className="mb-4 grid gap-4">
          {o.advances && (
            <section aria-label="Payments">
              <h2 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Payments</h2>
              <div className="grid gap-3 sm:grid-cols-3">
                <KpiCard
                  label="Pending payments"
                  value={formatMoney(o.advances.pending.amount)}
                  sub={`${o.advances.pending.count} advance${o.advances.pending.count === 1 ? "" : "s"} waiting (now) · pay in Advances`}
                  icon={Hourglass}
                  tone="amber"
                  onClick={() => router.push("/advances")}
                />
                <KpiCard label="Paid" value={formatMoney(o.advances.paid.amount)} sub={`${o.advances.paid.count} advance${o.advances.paid.count === 1 ? "" : "s"} paid in the period`} icon={HandCoins} tone="emerald" />
                <KpiCard
                  label="To settle"
                  value={formatMoney(o.advances.outstanding.amount)}
                  sub={`${o.advances.outstanding.count} paid advance${o.advances.outstanding.count === 1 ? "" : "s"} still with the payee`}
                  icon={Scale}
                  tone="orange"
                />
              </div>
            </section>
          )}
          <section aria-label="Books">
            <h2 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Books · posted in the period</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <KpiCard label="Income" value={formatMoney(o.ledger.income)} sub={`Collected ${formatMoney(o.collections.amount)} · ${o.collections.count} receipt${o.collections.count === 1 ? "" : "s"}`} icon={Landmark} tone="blue" />
              <KpiCard
                label="Expenses"
                value={formatMoney(o.ledger.expenses)}
                sub={`Fuel & toll ${formatMoney(String(Number(o.ledger.fuel) + Number(o.ledger.toll)))} · advances ${formatMoney(o.ledger.advances)} · other ${formatMoney(o.ledger.other)}`}
                icon={Wallet}
                tone="slate"
              />
              <KpiCard
                label="Net"
                value={<span className={Number(o.ledger.net) < 0 ? "text-status-critical" : undefined}>{formatMoney(o.ledger.net)}</span>}
                sub="Income − expenses"
                icon={Banknote}
                tone="violet"
              />
            </div>
          </section>
        </div>
      ) : (
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      )}

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        <Panel title="Income and expenses" description={`Posted ${byMonth ? "each month" : "each day"} in the period`}>
          {!o ? (
            <Skeleton className="h-64" />
          ) : !anyBooks ? (
            <p className="text-sm text-muted-foreground">Nothing was posted in this period.</p>
          ) : (
            <TrendLineChart
              rows={rows}
              series={[
                { key: "income", label: "Income", slot: 1 },
                { key: "expenses", label: "Expenses", slot: 2 },
              ]}
              format={compactMoney}
              title={(r) => r.full}
              summary={`Income and expenses ${byMonth ? "by month" : "by day"}, ${formatDate(o.from)} to ${formatDate(o.to)}: income ${formatMoney(o.ledger.income)}, expenses ${formatMoney(o.ledger.expenses)}`}
            />
          )}
        </Panel>

        <Panel title="Where the money went" description="Expenses posted in the period">
          {!o ? (
            <Skeleton className="h-40" />
          ) : !spend.some((x) => x.value) ? (
            <p className="text-sm text-muted-foreground">No posted expenses in this period.</p>
          ) : (
            <DonutChart slices={spend} centerLabel="Expenses" format={money} centerFormat={compactMoney} summary={`Expenses ${formatMoney(o.ledger.expenses)}: ${spend.map((x) => `${x.label} ${money(x.value)}`).join(", ")}`} />
          )}
        </Panel>
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        {o?.advances !== null && (
          <Panel title="Advances paid" description={`Amount paid ${byMonth ? "each month" : "each day"} (UTR recorded)`}>
            {!o ? (
              <Skeleton className="h-64" />
            ) : !anyPaid ? (
              <p className="text-sm text-muted-foreground">No advances were paid in this period.</p>
            ) : (
              <StackedBarChart
                rows={rows}
                series={[{ key: "advancesPaid", label: "Advances paid", slot: 3 }]}
                valueLabel="paid"
                format={compactMoney}
                summary={`Advances paid ${byMonth ? "by month" : "by day"}: ${o.advances?.paid.count ?? 0} advances, ${formatMoney(o.advances?.paid.amount ?? "0")}`}
              />
            )}
          </Panel>
        )}

        <Panel title="Expenses by category" description="Posted in the period">
          {!o ? (
            <Skeleton className="h-40" />
          ) : !expenseCats.length ? (
            <p className="text-sm text-muted-foreground">No posted expenses in this period.</p>
          ) : (
            <ul className="grid gap-2.5 text-sm">
              {expenseCats.map((c) => (
                <li key={c.code} className="grid gap-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate">{c.name}</span>
                    <span className="font-medium tabular-nums">{formatMoney(c.amount)}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                    <div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${(Math.abs(Number(c.amount)) / maxCat) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel
        title="Recent transactions"
        description="The latest entries and customer receipts in the period"
        className="mt-3"
        actions={
          <Link href="/finance" className="text-sm font-medium text-primary hover:underline">
            All entries →
          </Link>
        }
      >
        {!o ? (
          <Skeleton className="h-40" />
        ) : !o.recent.length ? (
          <EmptyState icon={Receipt} title="No transactions" text="Nothing was recorded in this period." />
        ) : (
          <div className="-mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Reference</th>
                  <th className="px-3 py-2 font-medium">Vehicle</th>
                  <th className="px-3 py-2 font-medium">Driver / party</th>
                  <th className="px-3 py-2 font-medium">Category</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {o.recent.slice(0, 12).map((t) => (
                  <tr key={`${t.kind}:${t.id}`}>
                    <td className="px-3 py-2 tabular-nums">{formatDate(t.date)}</td>
                    <td className="max-w-40 truncate px-3 py-2 text-xs">{t.reference ?? "—"}</td>
                    <td className="px-3 py-2 font-mono text-xs">{t.vehicle ?? "—"}</td>
                    <td className="max-w-48 truncate px-3 py-2">{t.party ?? "—"}</td>
                    <td className="px-3 py-2">{t.category}</td>
                    <td className={cn("px-3 py-2 text-right font-medium whitespace-nowrap tabular-nums", t.direction === "in" ? "text-status-good" : undefined)}>
                      {t.direction === "in" ? <ArrowDownLeft className="mr-1 inline size-3.5" aria-label="In" /> : <ArrowUpRight className="mr-1 inline size-3.5 text-muted-foreground" aria-label="Out" />}
                      {formatMoney(t.amount)}
                    </td>
                    <td className="px-3 py-2 text-xs capitalize">{t.status}</td>
                    <td className="px-3 py-2 text-right">
                      {t.href && (
                        <Link href={t.href} className="text-xs font-medium text-primary hover:underline">
                          Open
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

    </>
  );
}
