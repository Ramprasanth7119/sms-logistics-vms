"use client";

import type { FinanceSummary } from "@vms/contracts";
import { Landmark } from "lucide-react";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { EmptyState, Panel } from "@/components/common/page";
import { compactMoney } from "@/components/finance/finance-ui";
import { formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

export const BUCKETS = [
  { key: "current", label: "Not due" },
  { key: "d1_30", label: "1–30 days" },
  { key: "d31_60", label: "31–60 days" },
  { key: "d61_90", label: "61–90 days" },
  { key: "d90plus", label: "Over 90 days" },
] as const;

export function Ageing({ title, data }: { title: string; data: FinanceSummary["receivables"] }) {
  const total = Number(data.total) || 1;
  return (
    <Panel title={title} description={`${formatMoney(data.total)} outstanding`}>
      <ul className="grid gap-2 text-sm">
        {BUCKETS.map((b, i) => (
          <li key={b.key} className="grid grid-cols-[7rem_1fr_auto] items-center gap-3">
            <span className="text-ink-3">{b.label}</span>
            <div className="vms-hatch h-2 rounded-full">
              <div className={cn("h-2 rounded-full", i === 0 ? "bg-brand" : i < 3 ? "bg-status-warning" : "bg-status-critical")} style={{ width: `${(Number(data[b.key]) / total) * 100}%` }} />
            </div>
            <span className="num text-right">{formatMoney(data[b.key])}</span>
          </li>
        ))}
      </ul>
      {data.top.length > 0 && (
        <>
          <p className="mt-4 mb-1 text-sm font-medium text-ink-3">Largest balances</p>
          <ul className="divide-y divide-border text-sm">
            {data.top.map((t) => (
              <li key={t.id} className="flex justify-between py-1.5">
                <span>{t.name}</span>
                <span className="num">{formatMoney(t.balance)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

export function Gst({ data }: { data: FinanceSummary }) {
  const g = data.gst;
  const cash = data.cashflow.map((c) => ({ label: new Date(`${c.month}-01T00:00:00`).toLocaleDateString(undefined, { month: "short", year: "2-digit" }), received: Number(c.received), paid: Number(c.paid) }));
  return (
    <>
      <div className="grid gap-3 xl:grid-cols-2">
        <Ageing title="Receivables (customers owe)" data={data.receivables} />
        <Ageing title="Payables (owed to suppliers)" data={data.payables} />
      </div>
      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Panel title="GST this month" description={`${formatDate(g.from)} to ${formatDate(g.to)}. Output on issued invoices; input from approved bills and expenses.`}>
          <dl className="grid grid-cols-2 gap-3 text-sm" data-testid="gst-summary">
            {[
              { k: "Output CGST", v: g.outputCgst },
              { k: "Output SGST", v: g.outputSgst },
              { k: "Output IGST", v: g.outputIgst },
              { k: "Input tax credit", v: g.inputTax },
            ].map((m) => (
              <div key={m.k} className="vms-tile px-4 py-3">
                <dt className="text-sm text-ink-3">{m.k}</dt>
                <dd className="num mt-1 font-semibold">{formatMoney(m.v)}</dd>
              </div>
            ))}
            <div className="col-span-2 vms-tile px-4 py-3">
              <dt className="text-sm text-ink-3">Net GST payable (estimate)</dt>
              <dd className="mt-1 text-[1.75rem] leading-none font-normal tracking-[-0.02em]">{formatMoney(g.net)}</dd>
            </div>
          </dl>
          {g.byRate.length > 0 && (
            <table className="mt-4 w-full text-sm">
              <thead className="bg-surface-inset text-left text-xs text-ink-3">
                <tr>
                  <th className="rounded-l-xl px-3 py-2 font-medium">Rate</th>
                  <th className="px-3 py-2 text-right font-medium">Taxable</th>
                  <th className="rounded-r-xl px-3 py-2 text-right font-medium">Tax</th>
                </tr>
              </thead>
              <tbody>
                {g.byRate.map((r) => (
                  <tr key={r.rate} className="border-t border-border">
                    <td className="num px-3 py-2">{r.rate}%</td>
                    <td className="num px-3 py-2 text-right">{formatMoney(r.taxable)}</td>
                    <td className="num px-3 py-2 text-right">{formatMoney(r.tax)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
        <Panel title="Cash flow" description="Money received and paid per month">
          {cash.length ? (
            <StackedBarChart
              rows={cash}
              grouped
              format={compactMoney}
              series={[
                { key: "received", label: "Received", slot: 1 },
                { key: "paid", label: "Paid", slot: 2 },
              ]}
              summary="Payments received and made per month"
              valueLabel="rupees"
            />
          ) : (
            <EmptyState icon={Landmark} title="No payments yet" text="Record receipts and supplier payments to see the cash flow." />
          )}
        </Panel>
      </div>
    </>
  );
}
