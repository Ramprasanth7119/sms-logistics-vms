"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { type EntryItem, type FinanceSummary, type PnlResponse } from "@vms/contracts";
import { Lock, Percent, Plus, Receipt, Route, TrendingDown, TrendingUp, Truck, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { FilterChips, StatusPill, Segmented } from "@/components/common/status";
import { compactMoney, ENTRY_STATUS, EntryDialog, localDay, PERIODS, type PeriodKey, periodRange, ReasonDialog, ShowMore, SignedMoney, useCursorList, useInvalidateFinance } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { addDays, addMonths, lastDayOfMonth } from "@vms/domain";
import { QueryError } from "@/components/common/query-error";
import { TabPanel, UnderlineTabs } from "@/components/common/tabs";

type Tab = "pnl" | "entries";
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);

function PnlView({ data, groupBy, onGroupBy }: { data: PnlResponse; groupBy: "vendor" | "vehicle"; onGroupBy: (g: "vendor" | "vehicle") => void }) {
  const t = data.totals;
  const months = data.months.map((m) => ({ label: new Date(`${m.month}-01T00:00:00`).toLocaleDateString(undefined, { month: "short", year: "2-digit" }), revenue: Number(m.revenue), expenses: Number(m.expenses) }));
  const expenseCats = data.categories.filter((c) => c.kind === "expense");
  const totalExpenses = Number(t.expenses) + Number(t.allocated);
  const breakdown = expenseCats
    .map((c) => ({ ...c, value: Number(t.byCategory[c.code] ?? 0) }))
    .filter((c) => c.value !== 0)
    .sort((a, b) => b.value - a.value);
  const max = Math.max(1, ...breakdown.map((b) => b.value));
  return (
    <>
      <SummaryStrip
        items={[
          { label: "Revenue", icon: TrendingUp, tone: "good", value: formatMoney(t.revenue) },
          { label: "Expenses", icon: Receipt, tone: "warn", value: formatMoney(String(totalExpenses)) },
          { label: "Profit", icon: Wallet, tone: "brand", value: <SignedMoney value={t.profit} /> },
          { label: "Margin", icon: Percent, tone: "info", value: pct(t.marginPct) },
          { label: "Cost per km", icon: Route, tone: "neutral", value: t.costPerKm === null ? "—" : `₹${t.costPerKm.toFixed(2)}` },
          { label: "Trips", icon: Truck, tone: "brand", value: t.trips },
        ]}
      />
      <div className="grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Revenue and expenses by month" description="Posted entries, before GST">
          {months.length ? (
            <StackedBarChart
              rows={months}
              grouped
              format={compactMoney}
              series={[
                { key: "revenue", label: "Revenue", slot: 1 },
                { key: "expenses", label: "Expenses", slot: 2 },
              ]}
              summary="Revenue and expenses per month"
              valueLabel="rupees"
            />
          ) : (
            <EmptyState icon={Wallet} title="No posted entries" text="Nothing was posted in this period." />
          )}
        </Panel>
        <Panel title="Where the money goes" description="Expenses by category">
          {breakdown.length ? (
            <ul className="grid gap-2.5 text-sm" data-testid="expense-breakdown">
              {breakdown.map((b) => (
                <li key={b.code}>
                  <div className="flex justify-between gap-3">
                    <span>{b.name}</span>
                    <span className="num text-ink-3">
                      {formatMoney(String(b.value))} · {totalExpenses ? Math.round((b.value / totalExpenses) * 100) : 0}%
                    </span>
                  </div>
                  <div className="vms-hatch mt-1.5 h-2 rounded-full">
                    <div className="h-2 rounded-full bg-brand" style={{ width: `${Math.max(1, (b.value / max) * 100)}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={TrendingDown} title="No expenses" text="No expenses were posted in this period." />
          )}
        </Panel>
      </div>
      <Panel
        className="mt-3"
        title={groupBy === "vendor" ? "Profit by truck owner" : "Profit by vehicle"}
        description={groupBy === "vehicle" ? "Shared costs: vendor-level expenses (insurance, permits) split by distance driven." : "Best profit first."}
        actions={
          <Segmented
            label="Group by"
            value={groupBy}
            onChange={onGroupBy}
            options={[
              { value: "vendor", label: "Truck owner" },
              { value: "vehicle", label: "Vehicle" },
            ]}
          />
        }
        bodyClassName="p-0"
      >
        <div className="max-h-[35rem] overflow-auto">
          <table className="w-full text-sm" data-testid="pnl-table">
            <thead className="sticky top-0 z-[1] bg-surface-inset text-left text-xs text-ink-3">
              <tr>
                <th className="h-10 px-6 font-medium">{groupBy === "vendor" ? "Truck owner" : "Vehicle"}</th>
                <th className="py-2 pr-3 text-right font-medium">Revenue</th>
                <th className="py-2 pr-3 text-right font-medium">Expenses</th>
                {groupBy === "vehicle" && <th className="py-2 pr-3 text-right font-medium">Shared</th>}
                <th className="py-2 pr-3 text-right font-medium">Profit</th>
                <th className="py-2 pr-3 text-right font-medium">Margin</th>
                <th className="py-2 pr-3 text-right font-medium">₹/km</th>
                <th className="py-2 pr-6 text-right font-medium">Trips</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-6 py-2.5">
                    {groupBy === "vehicle" ? (
                      <Link href={`/vehicles/view?id=${r.id}&tab=finance`} className="font-medium hover:underline">
                        {formatRegistration(r.name)}
                      </Link>
                    ) : (
                      <span className="font-medium">{r.name}</span>
                    )}
                    {r.vendorName && <span className="block text-xs text-ink-3">{r.vendorName}</span>}
                  </td>
                  <td className="num py-2 pr-3 text-right">{formatMoney(r.revenue)}</td>
                  <td className="num py-2 pr-3 text-right">{formatMoney(r.expenses)}</td>
                  {groupBy === "vehicle" && <td className="num py-2 pr-3 text-right text-ink-3">{formatMoney(r.allocated)}</td>}
                  <td className="num py-2 pr-3 text-right font-medium">
                    <SignedMoney value={r.profit} />
                  </td>
                  <td className={cn("num py-2 pr-3 text-right", (r.marginPct ?? 0) < 0 && "text-status-critical")}>{pct(r.marginPct)}</td>
                  <td className="num py-2 pr-3 text-right">{r.costPerKm === null ? "—" : r.costPerKm.toFixed(2)}</td>
                  <td className="num py-2 pr-6 text-right">{r.trips}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

function Entries({ vendorId, range }: { vendorId: string; range: { from: string; to: string } }) {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateFinance();
  const [status, setStatus] = useState<"submitted" | "draft" | "posted" | "rejected" | "all">(can("finance.approve") ? "submitted" : "all");
  const [kind, setKind] = useState<"" | "income" | "expense">("");
  const [acting, setActing] = useState<{ entry: EntryItem; action: "reject" | "reverse" } | null>(null);
  // Entries waiting for approval or still drafts are listed whatever their date, so the list and the count agree.
  const undated = status === "submitted" || status === "draft";
  const filters = { status: status === "all" ? undefined : status, kind: kind || undefined, vendorId: vendorId || undefined, from: undated ? undefined : range.from, to: undated ? undefined : range.to };
  const { list, items } = useCursorList<EntryItem>([tenant, "finance", "entries", status, kind, vendorId, filters.from, filters.to], "/finance/entries", filters);
  const act = useMutation({
    mutationFn: ({ e, action }: { e: EntryItem; action: "submit" | "approve" | "post" }) => api<EntryItem>(`/finance/entries/${e.id}/${action}`, { method: "POST", body: { version: e.version } }),
    onSuccess: (e) => {
      invalidate();
      toast.success(e.status === "posted" ? "Posted to the books" : e.status === "approved" ? "Approved" : "Sent for approval");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Panel
      title="Entries"
      actions={
        <div className="flex flex-wrap gap-2">
          <ExportExcelButton path="/finance/entries/export" name="entries" permission="finance.read" size="sm" query={filters} />
          <FilterChips
            label="Type"
            value={kind || "both"}
            onChange={(v) => setKind(v === "both" ? "" : (v as "income" | "expense"))}
            options={[
              { value: "both", label: "All" },
              { value: "income", label: "Income" },
              { value: "expense", label: "Expenses" },
            ]}
          />
          <FilterChips
            label="Status"
            value={status}
            onChange={setStatus}
            options={[
              { value: "submitted", label: "To approve" },
              { value: "draft", label: "Drafts" },
              { value: "posted", label: "Posted" },
              { value: "rejected", label: "Rejected" },
              { value: "all", label: "All" },
            ]}
          />
        </div>
      }
      bodyClassName="p-0"
    >
      {list.isError && !list.data ? (
        <QueryError query={list} what="Entries" card={false} />
      ) : list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !items.length ? (
        <EmptyState icon={Wallet} title="Nothing here" text={status === "submitted" ? "No entries wait for approval." : "No entries match."} />
      ) : (
        <ul className="divide-y divide-border" data-testid="finance-entries">
          {items.map((e) => {
            const sign = e.kind === "expense" ? "−" : "+";
            return (
              <li key={e.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                <div className="min-w-0 text-sm">
                  <p className="font-medium">
                    <span className={cn("num", e.kind === "income" ? "text-status-good" : "text-foreground")}>
                      {sign} {formatMoney(e.total.replace("-", ""))}
                    </span>
                    {Number(e.total) < 0 && <span className="ml-1 text-xs font-normal text-status-critical">(reversal)</span>} · {e.category.name}
                    {e.vehicle && ` · ${formatRegistration(e.vehicle.registrationNumber)}`}
                  </p>
                  <p className="text-xs text-ink-3">
                    {formatDate(e.entryDate)} · {e.vendor.name}
                    {e.trip && ` · ${e.trip.code}`}
                    {e.reference && ` · ${e.reference}`}
                    {e.description && ` · ${e.description}`}
                    {e.source !== "manual" && ` · automatic (${e.source})`}
                  </p>
                  {e.rejectReason && <p className="mt-1 text-xs text-status-critical">Rejected: {e.rejectReason}</p>}
                  {e.reversedById && <p className="mt-1 text-xs text-ink-3">Reversed</p>}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <StatusPill styles={ENTRY_STATUS} value={e.status} />
                  {e.status === "draft" && can("finance.create") && (
                    <Button size="sm" variant="outline" onClick={() => act.mutate({ e, action: "submit" })} disabled={act.isPending}>
                      Submit
                    </Button>
                  )}
                  {e.status === "submitted" && can("finance.approve") && (
                    <>
                      <Button size="sm" onClick={() => act.mutate({ e, action: can("finance.post") ? "post" : "approve" })} disabled={act.isPending}>
                        {can("finance.post") ? "Approve & post" : "Approve"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setActing({ entry: e, action: "reject" })}>
                        Reject
                      </Button>
                    </>
                  )}
                  {e.status === "approved" && can("finance.post") && (
                    <Button size="sm" onClick={() => act.mutate({ e, action: "post" })} disabled={act.isPending}>
                      Post
                    </Button>
                  )}
                  {e.status === "posted" && !e.reversesId && !e.reversedById && can("finance.post") && (
                    <Button size="sm" variant="ghost" onClick={() => setActing({ entry: e, action: "reverse" })}>
                      Reverse
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ShowMore list={list} />
      {acting && (
        <ReasonDialog
          title={acting.action === "reject" ? "Reject entry" : "Reverse posted entry"}
          description={
            acting.action === "reject"
              ? "The person who entered it sees the reason and can correct it."
              : "Posted entries are never changed. A reversal with the opposite amount is posted; enter the correct figure as a new entry."
          }
          confirm={acting.action === "reject" ? "Reject" : "Post reversal"}
          placeholder={acting.action === "reject" ? "Receipt missing" : "Entered twice"}
          onConfirm={async (reason) => {
            await api(`/finance/entries/${acting.entry.id}/${acting.action}`, { method: "POST", body: { reason, version: acting.entry.version } });
            invalidate();
            toast.success(acting.action === "reject" ? "Entry rejected" : "Reversal posted");
          }}
          onClose={() => setActing(null)}
        />
      )}
    </Panel>
  );
}

function PeriodDialog({ closedUntil, onClose }: { closedUntil: string | null; onClose: () => void }) {
  const invalidate = useInvalidateFinance();
  const [yesterday] = useState(() => addDays(localDay(), -1));
  const [until, setUntil] = useState(() => closedUntil ?? lastDayOfMonth(addMonths(localDay().slice(0, 7), -1)));
  const m = useMutation({
    mutationFn: (value: string | null) => api<{ closedUntil: string | null }>("/finance/period", { method: "POST", body: { until: value } }),
    onSuccess: (r) => {
      invalidate();
      toast.success(r.closedUntil ? `Books closed up to ${formatDate(r.closedUntil)}` : "Books reopened");
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Close the books</DialogTitle>
          <DialogDescription>
            No entry, invoice or posting can be dated on or before this day. Automatic postings move to the first open day. {closedUntil ? `Currently closed up to ${formatDate(closedUntil)}.` : "Nothing is closed yet."}
          </DialogDescription>
        </DialogHeader>
        <Field label="Closed up to">{(id) => <TextInput id={id} type="date" value={until} max={yesterday} onChange={(e) => setUntil(e.target.value)} />}</Field>
        <DialogFooter>
          {closedUntil && (
            <Button variant="outline" onClick={() => m.mutate(null)} disabled={m.isPending}>
              Reopen all
            </Button>
          )}
          <Button onClick={() => m.mutate(until)} disabled={!until || m.isPending}>
            <Lock aria-hidden /> Close period
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FinanceScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const tab = (useSearchParams().get("tab") as Tab | null) ?? "pnl";
  const [period, setPeriod] = useState<PeriodKey>("this_month");
  const vendorId = "";
  const [groupBy, setGroupBy] = useState<"vendor" | "vehicle">("vendor");
  const [adding, setAdding] = useState(false);
  const [closing, setClosing] = useState(false);
  const range = periodRange(period);
  const pnl = useQuery({
    queryKey: [tenant, "finance", "pnl", range.from, range.to, groupBy, vendorId],
    queryFn: () => api<PnlResponse>("/finance/pnl", { query: { ...range, groupBy, vendorId: vendorId || undefined } }),
    enabled: tab === "pnl",
  });
  const summary = useQuery({ queryKey: [tenant, "finance", "summary"], queryFn: () => api<FinanceSummary>("/finance/summary") });
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: "pnl", label: "Profit & loss" },
    { key: "entries", label: "Entries", count: summary.data?.pendingApproval },
  ];
  return (
    <>
      <PageHeader
        title="Expenses & income"
        description={`Profit and loss per vendor and vehicle from posted entries.${summary.data?.closedUntil ? ` Books closed up to ${formatDate(summary.data.closedUntil)}.` : ""}`}
        actions={
          <>
            <NativeSelect aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as PeriodKey)} className="w-44">
              {PERIODS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
            {can("finance.period_close") && (
              <Button variant="outline" onClick={() => setClosing(true)} disabled={!summary.data}>
                <Lock aria-hidden /> Close books
              </Button>
            )}
            {can("finance.create") && (
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden /> Add entry
              </Button>
            )}
          </>
        }
      />
      <UnderlineTabs
        variant="pill"
        scroll
        label="Finance sections"
        panelId="finance-panel"
        tabs={tabs.map((t) => ({ key: t.key, label: t.label, extra: !!t.count && <span className="vms-chip-count">{t.count}</span> }))}
        value={tab}
        onChange={(key) => router.replace(`/finance?tab=${key}`)}
      />
      <TabPanel id="finance-panel" value={tab}>
        {tab === "pnl" && (pnl.data ? <PnlView data={pnl.data} groupBy={groupBy} onGroupBy={setGroupBy} /> : pnl.isError ? <QueryError query={pnl} what="Profit and loss" /> : <Skeleton className="h-[26.25rem] rounded-2xl" />)}
        {tab === "entries" && <Entries vendorId={vendorId} range={range} />}
      </TabPanel>
      {adding && <EntryDialog onClose={() => setAdding(false)} />}
      {closing && <PeriodDialog closedUntil={summary.data?.closedUntil ?? null} onClose={() => setClosing(false)} />}
    </>
  );
}

export default function FinancePage() {
  return (
    <Suspense>
      <FinanceScreen />
    </Suspense>
  );
}
