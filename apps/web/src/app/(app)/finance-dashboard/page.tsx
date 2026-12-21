"use client";

import { useQuery } from "@tanstack/react-query";
import type { FinanceOverview } from "@vms/contracts";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, BadgeCheck, Clock, IndianRupee, Lock, Receipt, TrendingUp, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DonutChart } from "@/components/charts/donut-chart";
import { TrendLineChart } from "@/components/charts/line-chart";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { TextInput } from "@/components/common/field";
import { KpiCard } from "@/components/common/kpi";
import { Segmented } from "@/components/common/status";
import { EmptyState, PageHeader, Panel, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { compactMoney } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { SLOW_QUERY } from "@/lib/api/query-client";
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
    ...SLOW_QUERY,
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
        <Segmented
          label="Period"
          className="max-w-full overflow-x-auto"
          value={active ?? ""}
          onChange={(key) => {
            const r = ranges.find((x) => x.key === key);
            if (r) setRange({ from: r.from, to: r.to });
          }}
          options={ranges.map((r) => ({ value: r.key, label: r.label }))}
        />
        <label className="grid gap-1 text-[0.8125rem] text-ink-3">
          From
          <TextInput type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} className="num h-10 w-40 rounded-full text-sm" />
        </label>
        <label className="grid gap-1 text-[0.8125rem] text-ink-3">
          To
          <TextInput type="date" value={range.to} min={range.from} max={today} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} className="num h-10 w-40 rounded-full text-sm" />
        </label>
      </div>

      {overview.isError ? (
        <p role="alert" className="tone-critical mb-4 flex min-h-12 flex-wrap items-center gap-2 rounded-2xl px-4 py-2 text-sm">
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
              <h2 className="mb-2.5 px-1 text-[0.9375rem] text-ink-3">Payments</h2>
              <div className="grid gap-3 sm:grid-cols-3">
                <KpiCard
                  label="Pending payments"
                  icon={Clock}
                  value={formatMoney(o.advances.pending.amount)}
                  sub={`${o.advances.pending.count} advance${o.advances.pending.count === 1 ? "" : "s"} waiting (now) · pay in Advances`}
                  onClick={() => router.push("/advances")}
                />
                <KpiCard icon={BadgeCheck} label="Paid" value={formatMoney(o.advances.paid.amount)} sub={`${o.advances.paid.count} advance${o.advances.paid.count === 1 ? "" : "s"} paid in the period`} />
                <KpiCard
                  label="To settle"
                  icon={Wallet}
                  value={formatMoney(o.advances.outstanding.amount)}
                  sub={`${o.advances.outstanding.count} paid advance${o.advances.outstanding.count === 1 ? "" : "s"} still with the payee`}
                />
              </div>
            </section>
          )}
          <section aria-label="Books">
            <h2 className="mb-2.5 px-1 text-[0.9375rem] text-ink-3">Books · posted in the period</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <KpiCard icon={TrendingUp} label="Income" value={formatMoney(o.ledger.income)} sub={`Collected ${formatMoney(o.collections.amount)} · ${o.collections.count} receipt${o.collections.count === 1 ? "" : "s"}`} />
              <KpiCard
                label="Expenses"
                  icon={Receipt}
                value={formatMoney(o.ledger.expenses)}
                sub={`Fuel & toll ${formatMoney(String(Number(o.ledger.fuel) + Number(o.ledger.toll)))} · advances ${formatMoney(o.ledger.advances)} · other ${formatMoney(o.ledger.other)}`}
              />
              <KpiCard
                label="Net"
                  icon={IndianRupee}
                value={<span className={Number(o.ledger.net) < 0 ? "text-status-critical" : undefined}>{formatMoney(o.ledger.net)}</span>}
                sub="Income − expenses"
              />
            </div>
          </section>
        </div>
      ) : (
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-32 rounded-2xl sm:rounded-2xl" />
          ))}
        </div>
      )}

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        <Panel title="Income and expenses" description={`Posted ${byMonth ? "each month" : "each day"} in the period`}>
          {!o ? (
            <Skeleton className="h-64" />
          ) : !anyBooks ? (
            <p className="text-sm text-ink-3">Nothing was posted in this period.</p>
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
            <p className="text-sm text-ink-3">No posted expenses in this period.</p>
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
              <p className="text-sm text-ink-3">No advances were paid in this period.</p>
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
            <p className="text-sm text-ink-3">No posted expenses in this period.</p>
          ) : (
            <ul className="grid gap-2.5 text-sm">
              {expenseCats.map((c) => (
                <li key={c.code} className="grid gap-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-ink-2">{c.name}</span>
                    <span className="num font-medium">{formatMoney(c.amount)}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-inset" aria-hidden>
                    <div className="h-full rounded-full bg-series-1" style={{ width: `${(Math.abs(Number(c.amount)) / maxCat) * 100}%` }} />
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
          <Link href="/finance" className="text-sm font-medium text-foreground hover:underline">
            All entries →
          </Link>
        }
      >
        {!o ? (
          <Skeleton className="h-40" />
        ) : !o.recent.length ? (
          <EmptyState icon={Receipt} title="No transactions" text="Nothing was recorded in this period." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[45rem] border-separate border-spacing-0 text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="h-10 rounded-l-2xl px-3 font-medium">Date</th>
                  <th className="h-10 px-3 font-medium">Reference</th>
                  <th className="h-10 px-3 font-medium">Vehicle</th>
                  <th className="h-10 px-3 font-medium">Driver / party</th>
                  <th className="h-10 px-3 font-medium">Category</th>
                  <th className="h-10 px-3 text-right font-medium">Amount</th>
                  <th className="h-10 px-3 font-medium">Status</th>
                  <th className="h-10 rounded-r-2xl px-3">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {o.recent.slice(0, 12).map((t) => (
                  <tr key={`${t.kind}:${t.id}`} className="[&>td]:border-b [&>td]:border-border last:[&>td]:border-0">
                    <td className="num h-12 px-3 text-[0.8125rem]">{formatDate(t.date)}</td>
                    <td className="max-w-40 truncate px-3 text-[0.8125rem]">{t.reference ?? <span className="text-ink-3">—</span>}</td>
                    <td className="num px-3 text-[0.8125rem]">{t.vehicle ?? <span className="text-ink-3">—</span>}</td>
                    <td className="max-w-48 truncate px-3">{t.party ?? <span className="text-ink-3">—</span>}</td>
                    <td className="px-3">{t.category}</td>
                    <td className={cn("num px-3 text-right font-medium whitespace-nowrap", t.direction === "in" ? "text-status-good" : undefined)}>
                      {t.direction === "in" ? <ArrowDownLeft className="mr-1 inline size-3.5" aria-label="In" /> : <ArrowUpRight className="mr-1 inline size-3.5 text-ink-3" aria-label="Out" />}
                      {formatMoney(t.amount)}
                    </td>
                    <td className="px-3 text-[0.8125rem] capitalize">{t.status}</td>
                    <td className="px-3 text-right">
                      {t.href && (
                        <Link href={t.href} className="text-[0.8125rem] font-medium text-foreground hover:underline">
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
