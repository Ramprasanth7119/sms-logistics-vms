"use client";

import { BarChart3, Table2 } from "lucide-react";
import { useId, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, type TooltipContentProps, XAxis, YAxis } from "recharts";
import { cn } from "@/lib/utils";

export interface Series<K extends string> {
  key: K;
  label: string;
  /** Categorical slot 1–8 from the validated data palette, assigned in fixed order. */
  slot: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** Overrides the slot colour when the series is a status level (e.g. alert severity). */
  color?: string;
}

const fillOf = (s: { slot: number; color?: string }) => s.color ?? `var(--series-${s.slot})`;

interface Props<K extends string, R extends { [P in K]: number } & { label: string }> {
  rows: R[];
  series: Series<K>[];
  /** Accessible summary read by screen readers. */
  summary: string;
  valueLabel: string;
  height?: number;
  /** Side-by-side bars for measures that must not be added up (e.g. revenue and expenses). */
  grouped?: boolean;
  /** Formats values in the tooltip, axis and table. */
  format?: (value: number) => string;
}

const plain = (v: number) => String(v);

function ChartTooltip<K extends string>({ active, payload, label, series, grouped, format }: TooltipContentProps<number, string> & { series: Series<K>[]; grouped: boolean; format: (v: number) => string }) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((s, p) => s + Number(p.value ?? 0), 0);
  return (
    <div className="min-w-44 rounded-lg border border-border bg-popover px-3 py-2.5 text-xs shadow-[var(--shadow-pop)]">
      <p className="mb-1.5 font-medium text-foreground">{label}</p>
      <ul className="grid gap-1">
        {(grouped ? series : [...series].reverse()).map((s) => {
          const item = payload.find((p) => p.dataKey === s.key);
          return (
            <li key={s.key} className="flex items-center gap-2 text-muted-foreground">
              <span className="size-2.5 rounded-[3px]" style={{ background: fillOf(s) }} aria-hidden />
              <span className="flex-1">{s.label}</span>
              <span className="font-medium tabular-nums text-foreground">{format(Number(item?.value ?? 0))}</span>
            </li>
          );
        })}
      </ul>
      {!grouped && (
        <p className="mt-1.5 flex justify-between border-t border-border pt-1.5 text-muted-foreground">
          Total <span className="font-semibold tabular-nums text-foreground">{format(total)}</span>
        </p>
      )}
    </div>
  );
}

/**
 * Stacked columns over time. Follows the data-viz rules: fixed slot order, thin marks with a
 * 2px surface gap between segments, rounded data-end, recessive grid, legend always shown,
 * hover tooltip, and a table view (relief for light-mode slots below 3:1 contrast).
 */
export function StackedBarChart<K extends string, R extends { [P in K]: number } & { label: string }>({
  rows,
  series,
  summary,
  valueLabel,
  height = 260,
  grouped = false,
  format = plain,
}: Props<K, R>) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const tableId = useId();
  const total = rows.reduce((sum, r) => sum + series.reduce((s, x) => s + r[x.key], 0), 0);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5" aria-label="Legend">
          {series.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="size-2.5 rounded-[3px]" style={{ background: fillOf(s) }} aria-hidden />
              {s.label}
            </li>
          ))}
        </ul>
        <div className="inline-flex rounded-lg bg-muted p-0.5" role="group" aria-label="View">
          {(
            [
              { key: "chart", label: "Chart", icon: BarChart3 },
              { key: "table", label: "Table", icon: Table2 },
            ] as const
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => setView(key)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground",
                view === key && "bg-card text-foreground shadow-sm",
              )}
            >
              <Icon className="size-3.5" aria-hidden /> {label}
            </button>
          ))}
        </div>
      </div>

      {view === "chart" ? (
        <figure aria-label={summary} className="m-0">
          <div style={{ height }} aria-hidden>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={grouped ? "22%" : "28%"} barGap={2}>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeDasharray="0" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={{ stroke: "var(--chart-grid)" }}
                  tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                  interval="equidistantPreserveStart"
                  minTickGap={8}
                />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: "var(--chart-axis)", fontSize: 11 }} width={format === plain ? 40 : 56} tickFormatter={format} />
                <Tooltip
                  cursor={{ fill: "var(--muted)", opacity: 0.6 }}
                  content={(props) => <ChartTooltip {...(props as TooltipContentProps<number, string>)} series={series} grouped={grouped} format={format} />}
                />
                {series.map((s, i) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    stackId={grouped ? undefined : "stack"}
                    fill={fillOf(s)}
                    stroke="var(--chart-surface)"
                    strokeWidth={2}
                    radius={grouped || i === series.length - 1 ? [4, 4, 0, 0] : 0}
                    isAnimationActive={false}
                    maxBarSize={grouped ? 40 : 56}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <figcaption className="sr-only">
            {summary}.{grouped ? "" : ` Total ${format(total)} ${valueLabel}.`} Switch to the table view for exact values.
          </figcaption>
        </figure>
      ) : (
        <div className="max-h-[320px] overflow-auto rounded-lg border border-border" id={tableId}>
          <table className="w-full text-sm">
            <caption className="sr-only">{summary}</caption>
            <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {grouped ? "Period" : "Date"}
                </th>
                {series.map((s) => (
                  <th key={s.key} scope="col" className="px-3 py-2 text-right font-medium">
                    {s.label}
                  </th>
                ))}
                {!grouped && (
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Total
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label} className="border-t border-border">
                  <th scope="row" className="px-3 py-1.5 text-left font-normal">
                    {r.label}
                  </th>
                  {series.map((s) => (
                    <td key={s.key} className="px-3 py-1.5 text-right tabular-nums">
                      {format(r[s.key])}
                    </td>
                  ))}
                  {!grouped && <td className="px-3 py-1.5 text-right font-medium tabular-nums">{format(series.reduce((sum, s) => sum + r[s.key], 0))}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
