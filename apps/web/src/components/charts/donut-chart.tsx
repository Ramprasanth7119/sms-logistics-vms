"use client";

import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
} from "recharts";

export interface DonutSlice {
  key: string;
  label: string;
  value: number;
  /** Categorical slot from the validated palette, assigned in fixed order. */
  slot: 1 | 2 | 3 | 4;
}

/**
 * Part-to-whole donut (≤ 4 categories). Legend with exact values is always shown (relief for the
 * light-mode slots below 3:1), slices have a 2px surface gap, and the total sits in the centre.
 */
export function DonutChart({
  slices,
  centerLabel,
  summary,
  format = String,
  centerFormat = format,
}: {
  slices: DonutSlice[];
  centerLabel: string;
  summary: string;
  /** Formats the values (centre total, legend, tooltip); plain numbers by default. */
  format?: (value: number) => string;
  /** The total in the centre, where space is short (e.g. compact money); `format` by default. */
  centerFormat?: (value: number) => string;
}) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  const data = slices.filter((s) => s.value > 0);
  return (
    // The panel, not the window, decides: side by side when the panel is wide enough.
    <div className="@container">
      <figure
        className="m-0 flex flex-col items-center gap-4 @[24rem]:flex-row @[24rem]:items-center"
        aria-label={summary}
      >
        <div className="relative size-40 shrink-0" aria-hidden>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={data}
                dataKey="value"
                nameKey="label"
                innerRadius="68%"
                outerRadius="100%"
                paddingAngle={data.length > 1 ? 1.5 : 0}
                stroke="var(--chart-surface)"
                strokeWidth={2}
                isAnimationActive={false}
              >
                {data.map((s) => (
                  <Cell key={s.key} fill={`var(--series-${s.slot})`} />
                ))}
              </Pie>
              <Tooltip
                content={(p) => {
                  const { active, payload } = p as TooltipContentProps<
                    number,
                    string
                  >;
                  const item = payload?.[0];
                  if (!active || !item) return null;
                  const v = Number(item.value ?? 0);
                  return (
                    <div className="rounded-2xl bg-popover px-3 py-2 text-xs shadow-[var(--shadow-pop)] ring-1 ring-[var(--edge)]">
                      <p className="font-medium">{item.name}</p>
                      <p className="text-muted-foreground">
                        {format(v)} · {total ? Math.round((v / total) * 100) : 0}%
                      </p>
                    </div>
                  );
                }}
              />
            </PieChart>
          </ResponsiveContainer>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <p className="text-2xl font-semibold tabular-nums">{centerFormat(total)}</p>
              <p className="text-xs text-muted-foreground">{centerLabel}</p>
            </div>
          </div>
        </div>
        <ul className="grid w-full min-w-0 gap-1.5" aria-label="Legend">
          {slices.map((s) => (
            <li
              key={s.key}
              className="flex min-w-0 items-center gap-2 rounded-xl bg-surface-inset px-3 py-1.5 text-sm"
            >
              <span
                className="size-2.5 rounded-[3px]"
                style={{ background: `var(--series-${s.slot})` }}
                aria-hidden
              />
              <span
                className="min-w-0 flex-1 truncate text-muted-foreground"
                title={s.label}
              >
                {s.label}
              </span>
              <span className="font-semibold tabular-nums">{format(s.value)}</span>
              <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                {total ? Math.round((s.value / total) * 100) : 0}%
              </span>
            </li>
          ))}
        </ul>
        <figcaption className="sr-only">{summary}</figcaption>
      </figure>
    </div>
  );
}
