"use client";

import type { BoardStatus, DashboardFleet, DashboardMoney, DashboardTripBucket, DashboardVehiclePerformance, OperationsOverview } from "@vms/contracts";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  FileCheck2,
  Fuel,
  HandCoins,
  Info,
  type LucideIcon,
  Receipt,
  RefreshCw,
  Route,
  Wrench,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Skeleton } from "@/components/common/page";
import { Segmented, StatusPill, TRIP_STATUS } from "@/components/common/status";
import { formatWhen, timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { autoGrain, bucketize, change, compactINR, daysIn, fullINR, type Grain, useCountUp, useMotionOk } from "./dash-utils";

// One colour per meaning across every chart (validated palette slots; status colours only for state).
export const C = {
  revenue: "var(--series-1)",
  expenses: "var(--series-2)",
  profit: "var(--series-3)",
  fuel: "var(--series-7)",
  muted: "var(--chart-axis)",
};

// ── frame ──

/** A dashboard section: a flat white card with a Panel-style header. `scope` says what the figures cover. */
export function DashCard({
  title,
  subtitle,
  scope,
  actions,
  className,
  bodyClassName,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  scope?: string;
  actions?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("vms-card flex min-w-0 flex-col", className)} aria-label={title}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-5 pt-5 pb-3 sm:px-6">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-lg leading-snug font-semibold tracking-[-0.005em]">
            {title}
            {scope && <span className="rounded-full bg-surface-inset px-2.5 py-0.5 text-xs font-medium tracking-normal text-ink-3">{scope}</span>}
          </h2>
          {subtitle && <div className="mt-0.5 text-sm text-ink-3">{subtitle}</div>}
        </div>
        {actions}
      </header>
      <div className={cn("min-h-0 flex-1 px-5 pb-5 sm:px-6 sm:pb-6", bodyClassName)}>{children}</div>
    </section>
  );
}

interface QueryLike {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** Loading skeleton or a contained error with retry, so one failing section never blanks the page. */
export function SectionState({ q, what, height = "h-48", children }: { q: QueryLike; what: string; height?: string; children: () => React.ReactNode }) {
  if (q.isLoading) return <Skeleton className={cn("w-full rounded-2xl", height)} />;
  if (q.isError)
    return (
      <div className={cn("grid place-items-center text-center", height)} role="alert">
        <div className="grid justify-items-center gap-1 p-4">
          <span className="grid size-12 place-items-center rounded-full bg-surface-inset text-status-warning">
            <AlertTriangle className="size-6" aria-hidden />
          </span>
          <p className="mt-3 text-base font-semibold">Couldn&apos;t load {what}</p>
          <p className="max-w-xs text-sm text-ink-3">{errorMessage(q.error)}</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => void q.refetch()}>
            <RefreshCw aria-hidden /> Try again
          </Button>
        </div>
      </div>
    );
  return <>{children()}</>;
}

export function Empty({ icon: Icon, title, text, action, className }: { icon: LucideIcon; title: string; text: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("grid place-items-center px-4 py-8 text-center", className)}>
      <div className="grid justify-items-center gap-1">
        <span className="grid size-12 place-items-center rounded-full bg-surface-inset text-ink-3">
          <Icon className="size-6" aria-hidden />
        </span>
        <p className="mt-3 text-base font-semibold">{title}</p>
        <p className="max-w-xs text-sm text-ink-3">{text}</p>
        {action && <div className="mt-3">{action}</div>}
      </div>
    </div>
  );
}

function SegmentBar({ items, label }: { items: { key: string; label: string; value: number; color: string; href?: string }[]; label: string }) {
  const total = items.reduce((t, x) => t + x.value, 0);
  const motion = useMotionOk();
  if (!total) return <div className="vms-hatch h-3 rounded-full" role="img" aria-label={`${label}: none`} />;
  return (
    <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full" role="img" aria-label={`${label}: ${items.filter((i) => i.value).map((i) => `${i.label} ${i.value}`).join(", ")}`}>
      {items
        .filter((i) => i.value > 0)
        .map((i) => (
          <span
            key={i.key}
            title={`${i.label}: ${i.value}`}
            className={cn("h-full first:rounded-l-full last:rounded-r-full", motion && "transition-[flex-grow] duration-700 ease-out")}
            style={{ flexGrow: i.value, flexBasis: 4, background: i.color }}
          />
        ))}
    </div>
  );
}

function LegendRows({ items, onPick }: { items: { key: string; label: string; value: number; color: string; href?: string }[]; onPick?: (href: string) => void }) {
  const total = items.reduce((t, x) => t + x.value, 0);
  return (
    <ul className="grid grid-cols-1 gap-0.5 text-sm">
      {items.map((i) => {
        const body = (
          <>
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: i.color }} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-ink-2">{i.label}</span>
            <span className="num font-medium">{i.value}</span>
            <span className="num w-10 text-right text-xs text-ink-3">{total ? Math.round((i.value / total) * 100) : 0}%</span>
          </>
        );
        return (
          <li key={i.key}>
            {i.href && onPick ? (
              <button type="button" onClick={() => onPick(i.href!)} className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors duration-[120ms] hover:bg-surface-inset">
                {body}
              </button>
            ) : (
              <div className="flex items-center gap-2 px-2 py-1.5">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ChartTip({ title, rows }: { title: string; rows: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="min-w-44 rounded-2xl bg-popover px-3 py-2.5 text-xs shadow-[var(--shadow-pop)] ring-1 ring-[var(--edge)]">
      <p className="mb-1.5 font-medium text-foreground">{title}</p>
      {rows.map((r) => (
        <p key={r.label} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            {r.color && <span className="size-2 rounded-full" style={{ background: r.color }} aria-hidden />}
            {r.label}
          </span>
          <span className="num font-medium text-foreground">{r.value}</span>
        </p>
      ))}
    </div>
  );
}

// ── KPIs ──

export interface Kpi {
  key: string;
  label: string;
  value: number | null;
  format: (n: number) => string;
  /** % change vs the previous period (null: nothing to compare). */
  delta: number | null;
  /** Which direction is good news. */
  good: "up" | "down";
  href?: string;
  /** Shown instead of the value when the data needed is missing. */
  missing?: string;
  note?: string;
}

/** Delta chip (DESIGN-SYSTEM.md 3.9): colour follows good or bad news, not direction. */
function DeltaChip({ delta, good }: { delta: number; good: "up" | "down" }) {
  const up = delta > 0;
  const goodNews = delta === 0 ? null : (up && good === "up") || (!up && good === "down");
  return (
    <span className={cn("num inline-flex h-[1.375rem] items-center rounded-full px-2.5 text-xs font-semibold", goodNews === null ? "tone-neutral" : goodNews ? "tone-good" : "tone-critical")}>
      {up ? "+" : delta < 0 ? "\u2212" : ""}
      {Math.abs(delta)}%<span className="sr-only">{up ? " up" : delta < 0 ? " down" : ""}</span>
    </span>
  );
}

function KpiTile({ k }: { k: Kpi }) {
  const shown = useCountUp(k.value ?? 0);
  const body = (
    <>
      <span className="block truncate text-sm text-ink-3" title={k.label}>
        {k.label}
      </span>
      {k.value === null ? (
        <span className="mt-2.5 block text-[0.9375rem] text-ink-3">{k.missing ?? "No data"}</span>
      ) : (
        <span className="mt-2.5 block truncate text-[1.75rem] leading-none font-normal tracking-[-0.03em]">{k.format(shown)}</span>
      )}
      <span className="mt-2.5 flex min-h-[1.375rem] flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.8125rem] text-ink-3">
        {k.value !== null && k.delta !== null ? (
          <>
            <DeltaChip delta={k.delta} good={k.good} />
            <span>vs previous</span>
          </>
        ) : (
          <span className="line-clamp-2">{k.note ?? (k.value === null ? "" : "No earlier period to compare")}</span>
        )}
      </span>
    </>
  );
  const cls = "block min-w-0 rounded-xl bg-surface-inset px-4 py-3.5 text-left";
  return k.href ? (
    <Link href={k.href} className={cn(cls, "transition-colors duration-[120ms] hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** KPI strip (DESIGN-SYSTEM.md 3.7): one white card divided into inset tiles; no sparklines, no icons. */
export function KpiStrip({ items, loading, className }: { items: Kpi[]; loading?: boolean; className?: string }) {
  const grid = cn("vms-card grid grid-cols-2 gap-2 p-2 sm:gap-3 sm:p-3 md:grid-cols-3 xl:grid-cols-6", "[&>*:last-child:nth-child(odd)]:col-span-2 md:[&>*:last-child:nth-child(odd)]:col-span-1", className);
  if (loading)
    return (
      <div className={grid} aria-busy="true">
        {Array.from({ length: items.length || 6 }, (_, i) => (
          <div key={i} className="rounded-xl bg-surface-inset px-4 py-3.5">
            <Skeleton className="h-4 w-20 rounded-full" />
            <Skeleton className="mt-3 h-7 w-24 rounded-xl" />
            <Skeleton className="mt-3 h-[1.375rem] w-28 rounded-full" />
          </div>
        ))}
      </div>
    );
  return (
    <div className={grid}>
      {items.map((k) => (
        <KpiTile key={k.key} k={k} />
      ))}
    </div>
  );
}

// ── revenue vs expenses ──

const GRAINS: { key: Grain; label: string }[] = [
  { key: "day", label: "Daily" },
  { key: "week", label: "Weekly" },
  { key: "month", label: "Monthly" },
];

export function MoneyTrend({ m }: { m: DashboardMoney }) {
  const motion = useMotionOk();
  const days = daysIn(m.from, m.to);
  const [grain, setGrain] = useState<Grain | null>(null);
  const g = grain ?? autoGrain(days);
  const data = useMemo(() => bucketize(m.daily, g, ["revenue", "expenses", "profit"]), [m.daily, g]);
  const empty = m.daily.every((d) => !d.revenue && !d.expenses);
  const t = m.totals;
  return (
    <div className="flex h-full flex-col">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <dl className="flex flex-wrap gap-x-8 gap-y-3">
          {[
            { label: "Revenue", value: t.revenue, color: C.revenue },
            { label: "Expenses", value: t.expenses, color: C.expenses },
            { label: "Profit", value: t.profit, color: C.profit, extra: t.marginPct !== null ? `${t.marginPct}% margin` : null },
          ].map((s) => (
            <div key={s.label}>
              <dt className="flex items-center gap-1.5 text-sm text-ink-3">
                <span className="h-0.5 w-3.5 rounded-full" style={{ background: s.color }} aria-hidden /> {s.label}
              </dt>
              <dd className="mt-1 text-[1.75rem] leading-none font-normal tracking-[-0.03em]">
                {compactINR(s.value)} {s.extra && <span className="ml-1 text-[0.8125rem] tracking-normal text-ink-3">{s.extra}</span>}
              </dd>
            </div>
          ))}
        </dl>
        <Segmented
          size="sm"
          label="Group by"
          value={g}
          onChange={setGrain}
          options={GRAINS.map((x) => ({ value: x.key, label: x.label, disabled: x.key === "week" ? days < 8 : x.key === "month" ? days < 32 : false }))}
        />
      </div>
      {empty ? (
        <Empty icon={Receipt} title="No revenue or expenses in this period" text="Trip freight and expenses appear here once they are posted for the selected period and filters." className="h-64" />
      ) : (
        <div className="h-64 min-h-64 sm:h-72 xl:h-auto xl:flex-1" role="img" aria-label={`Revenue ${fullINR(t.revenue)}, expenses ${fullINR(t.expenses)}, profit ${fullINR(t.profit)} by ${g}`}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <defs>
                {/* The main series' soft band: a horizontal fade, not a vertical one (DESIGN-SYSTEM.md 3.14). */}
                <linearGradient id="g-rev" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor={C.revenue} stopOpacity={0.06} />
                  <stop offset="100%" stopColor={C.revenue} stopOpacity={0.3} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--chart-axis)", fontSize: "0.75rem" }} minTickGap={16} />
              <YAxis tickLine={false} axisLine={false} width={56} domain={[data.some((d) => Number(d.profit) < 0) ? "auto" : 0, "auto"]} tick={{ fill: "var(--chart-axis)", fontSize: "0.75rem" }} tickFormatter={(v: number) => compactINR(v)} />
              <Tooltip
                cursor={{ stroke: "var(--chart-axis)", strokeDasharray: "3 3" }}
                content={({ active, payload, label }) =>
                  active && payload?.length ? (
                    <ChartTip
                      title={String(label)}
                      rows={[
                        { label: "Revenue", value: fullINR(Number(payload[0]?.payload.revenue ?? 0)), color: C.revenue },
                        { label: "Expenses", value: fullINR(Number(payload[0]?.payload.expenses ?? 0)), color: C.expenses },
                        { label: "Profit", value: fullINR(Number(payload[0]?.payload.profit ?? 0)), color: C.profit },
                      ]}
                    />
                  ) : null
                }
              />
              <Area type="monotone" dataKey="revenue" name="Revenue" stroke={C.revenue} strokeWidth={2} strokeLinecap="round" fill="url(#g-rev)" isAnimationActive={motion} animationDuration={800} />
              <Area type="monotone" dataKey="expenses" name="Expenses" stroke={C.expenses} strokeWidth={1.5} strokeLinecap="round" fill="none" isAnimationActive={motion} animationDuration={800} />
              <Line type="monotone" dataKey="profit" name="Profit" stroke={C.profit} strokeWidth={2} dot={data.length < 20 ? { r: 3, strokeWidth: 0, fill: C.profit } : false} isAnimationActive={motion} animationDuration={800} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

// ── fleet status (live) ──

export const BOARD_COLOR: Record<BoardStatus, { label: string; color: string }> = {
  in_transit: { label: "In transit", color: "var(--series-1)" },
  waiting_loading: { label: "Waiting for loading", color: "var(--series-7)" },
  waiting_unloading: { label: "Waiting for unloading", color: "var(--status-warning)" },
  available: { label: "Available", color: "var(--status-good)" },
  no_driver: { label: "No driver", color: "var(--status-critical)" },
  maintenance: { label: "Maintenance", color: "var(--series-6)" },
};
const BOARD_ORDER: BoardStatus[] = ["in_transit", "waiting_loading", "waiting_unloading", "available", "no_driver", "maintenance"];

function Gauge({ pct, label }: { pct: number; label: string }) {
  const motion = useMotionOk();
  const shown = useCountUp(pct);
  const r = 52;
  const len = 2 * Math.PI * r;
  return (
    <div className="relative size-36 shrink-0">
      <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--surface-inset)" strokeWidth="11" />
        <circle
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke="var(--series-1)"
          strokeWidth="11"
          strokeLinecap="round"
          strokeDasharray={len}
          strokeDashoffset={len * (1 - Math.min(100, pct) / 100)}
          className={cn(motion && "transition-[stroke-dashoffset] duration-1000 ease-out")}
        />
      </svg>
      <div className="absolute inset-0 grid place-content-center text-center">
        <span className="text-[1.75rem] leading-none font-normal tracking-[-0.03em]">{Math.round(shown)}%</span>
        <span className="mt-1 text-xs text-ink-3">{label}</span>
      </div>
    </div>
  );
}

export function FleetStatus({ o, fleet }: { o: OperationsOverview; fleet: DashboardFleet | undefined }) {
  const router = useRouter();
  const working = o.board.counts.in_transit + o.board.counts.waiting_loading + o.board.counts.waiting_unloading;
  const items = BOARD_ORDER.map((s) => ({ key: s, label: BOARD_COLOR[s].label, value: o.board.counts[s], color: BOARD_COLOR[s].color, href: `/board?status=${s}` }));
  const u = fleet?.utilization;
  const motion = useMotionOk();
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-4">
        <Gauge pct={o.board.total ? (working / o.board.total) * 100 : 0} label="working now" />
        <div className="min-w-0 flex-1">
          <p className="text-[2.5rem] leading-none font-normal tracking-[-0.03em]">{o.board.total}</p>
          <p className="mt-1.5 text-sm text-ink-3">vehicles · {working} on a load, {o.board.counts.available} free</p>
          <div className="mt-3">
            <SegmentBar items={items} label="Fleet status" />
          </div>
        </div>
      </div>
      <LegendRows items={items} onPick={(href) => router.push(href)} />
      {u && u.daily.length > 1 && (
        <div className="vms-tile px-4 pt-3 pb-3.5">
          <p className="mb-2 flex items-center justify-between gap-2 text-[0.8125rem] text-ink-3">
            <span>On a trip per day (selected period)</span>
            <span className="num font-medium text-foreground">avg {u.avgPct ?? 0}%</span>
          </p>
          <div className="h-14" role="img" aria-label={`Average utilization ${u.avgPct ?? 0}% per day`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={u.daily} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                <Tooltip
                  cursor={{ fill: "var(--surface-sunken)" }}
                  content={({ active, payload }) =>
                    active && payload?.length ? <ChartTip title={formatWhen(`${payload[0]!.payload.date}T12:00:00Z`).split(",")[0] ?? ""} rows={[{ label: "On a trip", value: `${payload[0]!.payload.busy} (${payload[0]!.payload.pct}%)` }]} /> : null
                  }
                />
                <Bar dataKey="pct" fill="var(--series-1)" radius={[3, 3, 0, 0]} isAnimationActive={motion} animationDuration={700} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  );
}

// ── vehicle performance ──

type Metric = "revenue" | "profit" | "expenses" | "trips" | "utilizationPct" | "costPerKm" | "kmPerLitre";
const METRICS: { key: Metric; label: string; fmt: (n: number) => string; needs?: string; lowIsGood?: boolean }[] = [
  { key: "revenue", label: "Revenue", fmt: compactINR },
  { key: "profit", label: "Profit", fmt: compactINR },
  { key: "expenses", label: "Expenses", fmt: compactINR, lowIsGood: true },
  { key: "trips", label: "Trips", fmt: (n) => String(n) },
  { key: "utilizationPct", label: "Utilization", fmt: (n) => `${n}%` },
  { key: "costPerKm", label: "Cost / km", fmt: (n) => `₹${n.toFixed(2)}`, needs: "Needs km readings on trips", lowIsGood: true },
  { key: "kmPerLitre", label: "Fuel efficiency", fmt: (n) => `${n} km/L`, needs: "Needs diesel fills with odometer readings" },
];

function Scorecard({ v, max }: { v: DashboardVehiclePerformance; max: Record<string, number> }) {
  const rows = [
    { label: "Utilization", value: v.utilizationPct, fmt: (n: number) => `${n}%`, of: 100 },
    { label: "Revenue", value: v.revenue, fmt: compactINR, of: max.revenue },
    { label: "Expenses", value: v.expenses, fmt: compactINR, of: max.expenses },
    { label: "Profit", value: v.profit, fmt: compactINR, of: max.profit },
    { label: "Trips", value: v.trips, fmt: (n: number) => String(n), of: max.trips },
    { label: "Cost / km", value: v.costPerKm, fmt: (n: number) => `₹${n.toFixed(2)}`, of: max.costPerKm },
    { label: "Fuel efficiency", value: v.kmPerLitre, fmt: (n: number) => `${n} km/L`, of: max.kmPerLitre },
  ];
  return (
    <aside className="vms-tile p-[18px]" aria-live="polite">
      <p className="text-sm text-ink-3">Vehicle scorecard</p>
      <p className="mt-0.5 text-base font-semibold">{formatRegistration(v.registrationNumber)}</p>
      <dl className="mt-3 grid gap-2.5">
        {rows.map((r) => (
          <div key={r.label}>
            <div className="flex justify-between text-[0.8125rem]">
              <dt className="text-ink-2">{r.label}</dt>
              <dd className="num font-medium">{r.value === null ? <span className="text-ink-3">—</span> : r.fmt(r.value)}</dd>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-card">
              {r.value !== null && r.of ? <div className="h-full rounded-full bg-series-1" style={{ width: `${Math.max(2, Math.min(100, (Math.abs(r.value) / r.of) * 100))}%` }} /> : null}
            </div>
          </div>
        ))}
      </dl>
      <Link href={`/vehicles/view?id=${v.id}`} className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-foreground hover:underline">
        Open Vehicle 360 <ArrowRight className="size-3.5" aria-hidden />
      </Link>
    </aside>
  );
}

export function VehiclePerformance({ m }: { m: DashboardMoney }) {
  const router = useRouter();
  const motion = useMotionOk();
  const [metric, setMetric] = useState<Metric>("revenue");
  const [limit, setLimit] = useState<5 | 10 | 0>(10);
  const [selected, setSelected] = useState<string | null>(null);
  const def = METRICS.find((x) => x.key === metric)!;
  const available = (k: Metric) => m.vehicles.some((v) => v[k] !== null && v[k] !== 0);
  const rows = m.vehicles
    .filter((v) => v[metric] !== null)
    .sort((a, b) => (def.lowIsGood && metric !== "expenses" ? (a[metric] as number) - (b[metric] as number) : (b[metric] as number) - (a[metric] as number)));
  const shown = limit ? rows.slice(0, limit) : rows;
  const top = Math.max(1, ...shown.map((v) => Math.abs(v[metric] as number)));
  const max = {
    revenue: Math.max(0, ...m.vehicles.map((v) => v.revenue)),
    expenses: Math.max(0, ...m.vehicles.map((v) => v.expenses)),
    profit: Math.max(0, ...m.vehicles.map((v) => Math.abs(v.profit))),
    trips: Math.max(0, ...m.vehicles.map((v) => v.trips)),
    costPerKm: Math.max(0, ...m.vehicles.map((v) => v.costPerKm ?? 0)),
    kmPerLitre: Math.max(0, ...m.vehicles.map((v) => v.kmPerLitre ?? 0)),
  };
  const focus = m.vehicles.find((v) => v.id === selected) ?? shown[0];
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented
          size="sm"
          label="Performance by"
          className="max-w-full overflow-x-auto"
          value={metric}
          onChange={setMetric}
          options={METRICS.map((x) => {
            const ok = available(x.key);
            return { value: x.key, label: x.label, disabled: !ok, title: ok ? undefined : (x.needs ?? "No data in this period") };
          })}
        />
        <Segmented
          size="sm"
          label="How many"
          className="ml-auto"
          value={String(limit) as "5" | "10" | "0"}
          onChange={(n) => setLimit(Number(n) as 5 | 10 | 0)}
          options={(["5", "10", "0"] as const).map((n) => ({ value: n, label: n === "0" ? "All" : `Top ${n}` }))}
        />
      </div>
      {!rows.length ? (
        <Empty icon={Route} title={`No ${def.label.toLowerCase()} figures`} text={def.needs ?? "Nothing recorded for the vehicles in this period."} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_15rem]">
          <ol className={cn("grid content-start gap-1", limit === 0 && "max-h-[26rem] overflow-y-auto pr-1")}>
            {shown.map((v, i) => {
              const val = v[metric] as number;
              return (
                <li key={v.id}>
                  <button
                    type="button"
                    onMouseEnter={() => setSelected(v.id)}
                    onFocus={() => setSelected(v.id)}
                    onClick={() => router.push(`/vehicles/view?id=${v.id}`)}
                    aria-label={`${formatRegistration(v.registrationNumber)}: ${def.label} ${def.fmt(val)}. Open Vehicle 360`}
                    className={cn("group grid w-full grid-cols-[1.5rem_7.5rem_minmax(0,1fr)_4.5rem] items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors duration-[120ms] hover:bg-surface-inset", focus?.id === v.id && "bg-surface-inset")}
                  >
                    <span className="num text-xs text-ink-3">{i + 1}</span>
                    <span className="truncate text-sm font-medium group-hover:underline">{formatRegistration(v.registrationNumber)}</span>
                    <span className="h-3.5 overflow-hidden rounded-r-full bg-surface-sunken">
                      <span
                        className={cn("block h-full rounded-r-full", motion && "transition-[width] duration-700 ease-out")}
                        style={{ width: `${Math.max(1.5, (Math.abs(val) / top) * 100)}%`, background: val < 0 ? "var(--status-critical)" : metric === "expenses" ? C.expenses : metric === "profit" ? C.profit : C.revenue }}
                      />
                    </span>
                    <span className="num text-right text-sm font-medium">{def.fmt(val)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          {focus && <Scorecard v={focus} max={max} />}
        </div>
      )}
    </>
  );
}

// ── trips ──

const TRIP_BUCKETS: { key: DashboardTripBucket; label: string; color: string; href: string }[] = [
  { key: "completed", label: "Completed", color: "var(--status-good)", href: "/trips?view=history" },
  { key: "in_transit", label: "In transit", color: "var(--series-1)", href: "/board?status=in_transit" },
  { key: "waiting_loading", label: "Waiting for loading", color: "var(--series-7)", href: "/board?status=waiting_loading" },
  { key: "waiting_unloading", label: "Waiting for unloading", color: "var(--status-warning)", href: "/board?status=waiting_unloading" },
  { key: "needs_vehicle", label: "Needs a vehicle", color: "var(--series-2)", href: "/trips?view=upcoming" },
  { key: "cancelled", label: "Cancelled", color: "var(--series-6)", href: "/trips?view=history" },
];

export function TripOperations({ f }: { f: DashboardFleet }) {
  const router = useRouter();
  const items = TRIP_BUCKETS.map((b) => ({ ...b, value: f.trips.buckets[b.key] }));
  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <p>
          <span className="text-[2.5rem] leading-none font-normal tracking-[-0.03em]">{f.trips.total}</span> <span className="ml-1 text-sm text-ink-3">trips in the period</span>
        </p>
        <p className="text-[0.8125rem] text-ink-3">
          {f.trips.delayed === null ? <span title="Add expected arrival times to trips to track delays">Delays: no ETAs recorded</span> : <span className={cn(f.trips.delayed > 0 && "font-medium text-status-critical")}>{f.trips.delayed} delayed</span>}
        </p>
      </div>
      <SegmentBar items={items} label="Trips by status" />
      <LegendRows items={items.filter((i) => i.value > 0)} onPick={(href) => router.push(href)} />
      <div className="pt-1">
        <p className="mb-1 text-sm text-ink-3">Under way now</p>
        {f.trips.active.length ? (
          <ul className="divide-y divide-border">
            {f.trips.active.map((t) => (
              <li key={t.id}>
                <Link href={`/trips/view?id=${t.id}`} className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-xl px-2 py-2 transition-colors duration-[120ms] hover:bg-surface-inset">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{t.route}</span>
                    <span className="block truncate text-[0.8125rem] text-ink-3">
                      {[t.vehicle && formatRegistration(t.vehicle), t.code, t.since && timeAgo(t.since)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <StatusPill styles={TRIP_STATUS} value={t.status} />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-ink-3">No trips under way.</p>
        )}
        <Link href="/trips?view=active" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-foreground hover:underline">
          View all trips <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </div>
  );
}

// ── expenses ──

export function ExpenseBreakdown({ m, reportHref }: { m: DashboardMoney; reportHref: (category?: string) => string }) {
  const motion = useMotionOk();
  const total = m.expenses.reduce((t, e) => t + e.amount, 0);
  const top = m.expenses.slice(0, 6);
  const rest = m.expenses.slice(6).reduce((t, e) => t + e.amount, 0);
  const rows = rest ? [...top, { key: "other", label: "Everything else", categoryCode: "", amount: rest }] : top;
  const max = Math.max(1, ...rows.map((r) => r.amount));
  if (!total) return <Empty icon={Receipt} title="No expenses in this period" text="Expenses appear here once they are posted for the selected filters." />;
  return (
    <div className="grid gap-3">
      <p>
        <span className="text-[1.75rem] leading-none font-normal tracking-[-0.03em]">{compactINR(total)}</span> <span className="ml-1 text-sm text-ink-3">total expenses</span>
      </p>
      <ul className="grid grid-cols-1 gap-2">
        {rows.map((e) => {
          const share = Math.round((e.amount / total) * 1000) / 10;
          const inner = (
            <>
              <span className="flex justify-between gap-2 text-[0.8125rem]">
                <span className="truncate text-ink-2">{e.label}</span>
                <span className="num shrink-0">
                  <span className="font-medium">{compactINR(e.amount)}</span> <span className="text-ink-3">{share}%</span>
                </span>
              </span>
              <span className="mt-1.5 block h-2 overflow-hidden rounded-full bg-surface-inset">
                <span className={cn("block h-full rounded-full", motion && "transition-[width] duration-700 ease-out")} style={{ width: `${Math.max(1.5, (e.amount / max) * 100)}%`, background: C.expenses }} />
              </span>
            </>
          );
          return (
            <li key={e.key}>
              {e.categoryCode ? (
                <Link href={reportHref(e.categoryCode)} className="-mx-2 block rounded-xl px-2 py-1 transition-colors duration-[120ms] hover:bg-surface-inset" title={`${e.label}: ${fullINR(e.amount)} · ${share}%`}>
                  {inner}
                </Link>
              ) : (
                <div className="py-1">{inner}</div>
              )}
            </li>
          );
        })}
      </ul>
      <Link href={reportHref()} className="inline-flex items-center gap-1 text-sm font-medium text-foreground hover:underline">
        Expense report <ArrowRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}

// ── fuel ──

export function FuelPanel({ fuel, from, to }: { fuel: NonNullable<DashboardFleet["fuel"]>; from: string; to: string }) {
  const motion = useMotionOk();
  const g = autoGrain(daysIn(from, to));
  const data = useMemo(() => bucketize(fuel.daily, g, ["litres", "cost"]), [fuel.daily, g]);
  if (!fuel.fills)
    return (
      <Empty
        icon={Fuel}
        title="No diesel recorded"
        text="There are no fuel fills for the selected vehicles and period. Record fills (with the KM reading) to see consumption and km/L."
        action={
          <Button size="sm" variant="outline" nativeButton={false} render={<Link href="/fuel" />}>
            Record diesel
          </Button>
        }
      />
    );
  const eff = change(fuel.kmPerLitre, fuel.previousKmPerLitre);
  return (
    <div className="grid gap-3">
      <dl className="grid grid-cols-3 gap-2">
        {[
          { label: "Litres", value: `${Math.round(fuel.litres).toLocaleString("en-IN")} L` },
          { label: "Fuel cost", value: compactINR(fuel.cost) },
          { label: "Efficiency", value: fuel.kmPerLitre !== null ? `${fuel.kmPerLitre} km/L` : "—", note: fuel.kmPerLitre === null ? "Needs KM on fills" : eff !== null ? `${eff > 0 ? "↑" : "↓"} ${Math.abs(eff)}% vs previous` : null },
        ].map((x) => (
          <div key={x.label} className="vms-tile min-w-0 px-3.5 py-3">
            <dt className="truncate text-[0.8125rem] text-ink-3">{x.label}</dt>
            <dd className="mt-1 truncate text-base font-semibold">{x.value}</dd>
            {x.note && <dd className="mt-0.5 text-xs text-ink-3">{x.note}</dd>}
          </div>
        ))}
      </dl>
      <div className="h-32" role="img" aria-label={`Diesel ${fuel.litres} litres in the period`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--chart-axis)", fontSize: "0.75rem" }} minTickGap={14} />
            <YAxis hide />
            <Tooltip
              cursor={{ fill: "var(--surface-sunken)" }}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <ChartTip
                    title={String(label)}
                    rows={[
                      { label: "Litres", value: `${Number(payload[0]!.payload.litres).toLocaleString("en-IN")} L`, color: C.fuel },
                      { label: "Cost", value: fullINR(Number(payload[0]!.payload.cost)) },
                    ]}
                  />
                ) : null
              }
            />
            <Bar dataKey="litres" fill={C.fuel} radius={[4, 4, 0, 0]} isAnimationActive={motion} animationDuration={700} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {fuel.flagged.length > 0 && (
        <ul className="vms-tile grid grid-cols-1 gap-1.5 px-3.5 py-3 text-[0.8125rem]">
          {fuel.flagged.map((x) => (
            <li key={x.id} className="flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0 text-status-warning" aria-hidden />
              <Link href={`/vehicles/view?id=${x.vehicleId}`} className="font-medium hover:underline">
                {formatRegistration(x.registrationNumber)}
              </Link>
              <span className="truncate text-ink-3">{x.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── health: maintenance + documents ──

export function HealthPanel({ f }: { f: DashboardFleet }) {
  const router = useRouter();
  const mt = f.maintenance;
  const doc = f.documents;
  return (
    <div className="grid gap-6">
      {mt && (
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-sm text-ink-3">
            <Wrench className="size-4" aria-hidden /> Maintenance
          </p>
          {mt.plans ? (
            <>
              <SegmentBar
                label="Service status"
                items={[
                  { key: "healthy", label: "Healthy", value: mt.healthy, color: "var(--status-good)" },
                  { key: "due_soon", label: "Due soon", value: mt.dueSoon, color: "var(--status-warning)" },
                  { key: "overdue", label: "Overdue", value: mt.overdue, color: "var(--status-critical)" },
                  { key: "no_plan", label: "No plan", value: mt.noPlan, color: "var(--series-6)" },
                ]}
              />
              <div className="mt-2">
                <LegendRows
                  onPick={(href) => router.push(href)}
                  items={[
                    { key: "overdue", label: "Overdue", value: mt.overdue, color: "var(--status-critical)", href: "/maintenance" },
                    { key: "due_soon", label: "Due soon", value: mt.dueSoon, color: "var(--status-warning)", href: "/maintenance" },
                    { key: "healthy", label: "Healthy", value: mt.healthy, color: "var(--status-good)" },
                    { key: "no_plan", label: "No service plan", value: mt.noPlan, color: "var(--series-6)", href: "/maintenance" },
                  ]}
                />
              </div>
            </>
          ) : (
            <p className="vms-tile px-3.5 py-3 text-[0.8125rem] text-ink-3">
              No service plans yet. <Link href="/maintenance" className="font-medium text-foreground underline-offset-2 hover:underline">Set service intervals</Link> to see which vehicles are due.
            </p>
          )}
          <p className="mt-3 flex justify-between gap-2 text-[0.8125rem]">
            <span className="text-ink-3">Maintenance cost this period</span>
            <span className="num font-medium">
              {compactINR(mt.cost)}
              {mt.previousCost > 0 && <span className="ml-1 font-normal text-ink-3">({change(mt.cost, mt.previousCost)}% vs previous)</span>}
            </span>
          </p>
        </div>
      )}
      {doc && (
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-sm text-ink-3">
            <FileCheck2 className="size-4" aria-hidden /> Vehicle documents
          </p>
          {(() => {
            const total = doc.valid + doc.expiring + doc.expired + doc.missing;
            const okPct = total ? Math.round((doc.valid / total) * 100) : 0;
            return (
              <>
                <div className="flex items-center gap-3">
                  <div className={cn("h-2.5 flex-1 overflow-hidden rounded-full", okPct ? "bg-surface-inset" : "vms-hatch")}>
                    <div className="h-full rounded-full bg-status-good" style={{ width: `${okPct}%` }} />
                  </div>
                  <span className="num text-sm font-medium">{okPct}%</span>
                </div>
                <div className="mt-2">
                  <LegendRows
                    onPick={(href) => router.push(href)}
                    items={[
                      { key: "valid", label: "All valid", value: doc.valid, color: "var(--status-good)" },
                      { key: "expiring", label: "Expiring soon", value: doc.expiring, color: "var(--status-warning)", href: "/documents" },
                      { key: "expired", label: "Expired", value: doc.expired, color: "var(--status-critical)", href: "/documents" },
                      { key: "missing", label: "Missing a required document", value: doc.missing, color: "var(--series-6)", href: "/documents" },
                    ]}
                  />
                </div>
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}

// ── attention + activity ──

const SEVERITY = {
  critical: { icon: AlertOctagon, cls: "text-status-critical", label: "Critical" },
  warning: { icon: AlertTriangle, cls: "text-status-warning", label: "Warning" },
  info: { icon: Info, cls: "text-ink-3", label: "Information" },
};

export function Attention({ o }: { o: OperationsOverview }) {
  const items = o.attention.slice(0, 5);
  if (!items.length) return <Empty icon={CheckCircle2} title="All clear" text="No unpaid advances, stuck trucks or missing drivers right now." className="py-6" />;
  return (
    <ul className="grid grid-cols-1 gap-1">
      {items.map((a) => {
        const S = SEVERITY[a.severity];
        return (
          <li key={a.key}>
            <Link href={a.href} className="-mx-2 flex items-start gap-3 rounded-xl px-2 py-2 transition-colors duration-[120ms] hover:bg-surface-inset">
              <S.icon className={cn("mt-0.5 size-4 shrink-0", S.cls)} aria-label={S.label} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm leading-snug">{a.title}</span>
                {a.detail && <span className="block truncate text-[0.8125rem] text-ink-3">{a.detail}</span>}
              </span>
              <ChevronRight className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
            </Link>
          </li>
        );
      })}
      {o.attention.length > items.length && <li className="pt-1 text-[0.8125rem] text-ink-3">+{o.attention.length - items.length} more on the board and alerts pages</li>}
    </ul>
  );
}

const ACTIVITY_ICON = { trip: Route, advance: HandCoins, fuel: Fuel, expense: Receipt };

export function Activity({ f }: { f: DashboardFleet }) {
  if (!f.activity.length) return <Empty icon={Route} title="Nothing yet" text="Trip moves, advances, diesel and expenses appear here as they happen." className="py-6" />;
  return (
    <ol className="relative grid grid-cols-1 gap-0.5 before:absolute before:top-2 before:bottom-2 before:left-[0.95rem] before:w-px before:bg-border">
      {f.activity.map((a, i) => {
        const Icon = ACTIVITY_ICON[a.kind];
        const body = (
          <>
            <span className="relative z-[1] grid size-8 shrink-0 place-items-center rounded-full bg-surface-inset text-ink-3">
              <Icon className="size-3.5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{a.title}</span>
              {a.detail && <span className="block truncate text-[0.8125rem] text-ink-3">{a.detail.split(" · ").map((part) => (/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/.test(part) ? formatRegistration(part) : part)).join(" · ")}</span>}
            </span>
            <time className="num shrink-0 text-xs text-ink-3" dateTime={a.at}>
              {formatWhen(a.at)}
            </time>
          </>
        );
        return (
          <li key={`${a.at}-${i}`}>
            {a.href ? (
              <Link href={a.href} className="flex items-center gap-3 rounded-xl py-1 pr-2 transition-colors duration-[120ms] hover:bg-surface-inset">
                {body}
              </Link>
            ) : (
              <div className="flex items-center gap-3 py-1 pr-2">{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

// ── toll ──

export function TollPanel({ toll }: { toll: NonNullable<DashboardMoney["toll"]> }) {
  const max = Math.max(1, ...toll.byVehicle.map((v) => v.amount));
  return (
    <div className="grid gap-3">
      <dl className="grid grid-cols-2 gap-2">
        <div className="vms-tile min-w-0 px-3.5 py-3">
          <dt className="truncate text-[0.8125rem] text-ink-3">Total toll</dt>
          <dd className="mt-1 text-base font-semibold">{compactINR(toll.total)}</dd>
        </div>
        <div className="vms-tile min-w-0 px-3.5 py-3">
          <dt className="truncate text-[0.8125rem] text-ink-3">Per completed trip</dt>
          <dd className="mt-1 text-base font-semibold">{toll.perTrip !== null ? fullINR(toll.perTrip) : "—"}</dd>
        </div>
      </dl>
      <ul className="grid grid-cols-1 gap-1.5">
        {toll.byVehicle.map((v) => (
          <li key={v.id} className="grid grid-cols-[7rem_minmax(0,1fr)_4rem] items-center gap-2 text-[0.8125rem]">
            <Link href={`/vehicles/view?id=${v.id}`} className="truncate font-medium hover:underline">
              {formatRegistration(v.registrationNumber)}
            </Link>
            <span className="h-2 overflow-hidden rounded-full bg-surface-inset">
              <span className="block h-full rounded-full bg-series-4" style={{ width: `${(v.amount / max) * 100}%` }} />
            </span>
            <span className="num text-right">{compactINR(v.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── ranking table ──

type SortKey = "trips" | "revenue" | "expenses" | "profit" | "distanceKm" | "costPerKm" | "utilizationPct";
const COLS: { key: SortKey; label: string; fmt: (v: DashboardVehiclePerformance) => string }[] = [
  { key: "trips", label: "Trips", fmt: (v) => String(v.trips) },
  { key: "distanceKm", label: "KM", fmt: (v) => (v.distanceKm === null ? "—" : Math.round(v.distanceKm).toLocaleString("en-IN")) },
  { key: "revenue", label: "Revenue", fmt: (v) => compactINR(v.revenue) },
  { key: "expenses", label: "Expenses", fmt: (v) => compactINR(v.expenses) },
  { key: "profit", label: "Profit", fmt: (v) => compactINR(v.profit) },
  { key: "costPerKm", label: "Cost/km", fmt: (v) => (v.costPerKm === null ? "—" : `₹${v.costPerKm.toFixed(2)}`) },
];

export function Ranking({ m }: { m: DashboardMoney }) {
  const router = useRouter();
  const [mode, setMode] = useState<"best" | "attention">("best");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const val = (v: DashboardVehiclePerformance, k: SortKey) => v[k] ?? Number.NEGATIVE_INFINITY;
    const list = [...m.vehicles];
    if (sort) list.sort((a, b) => (val(a, sort.key) - val(b, sort.key)) * sort.dir);
    else if (mode === "best") list.sort((a, b) => b.profit - a.profit || b.revenue - a.revenue);
    // Needs attention: idle first, then the ones making a loss or the least.
    else list.sort((a, b) => (a.utilizationPct ?? 0) - (b.utilizationPct ?? 0) || a.profit - b.profit);
    return list;
  }, [m.vehicles, mode, sort]);
  const shown = all ? rows : rows.slice(0, 10);
  const header = (k: SortKey, label: string) => (
    <th key={k} scope="col" aria-sort={sort?.key === k ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className="h-10 px-3 text-right font-medium whitespace-nowrap last:rounded-r-2xl">
      <button type="button" className="hover:text-foreground" onClick={() => setSort({ key: k, dir: sort?.key === k && sort.dir === -1 ? 1 : -1 })}>
        {label}
        {sort?.key === k ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* A column sort replaces both modes, so neither option shows as chosen while one is active. */}
        <Segmented<"best" | "attention" | "sorted">
          size="sm"
          label="Ranking"
          value={sort ? "sorted" : mode}
          onChange={(k) => {
            if (k === "sorted") return;
            setMode(k);
            setSort(null);
          }}
          options={[
            { value: "best", label: "Best performing" },
            { value: "attention", label: "Needs attention" },
          ]}
        />
        <p className="text-[0.8125rem] text-ink-3">{mode === "best" ? "By profit in the period." : "Least used first, then lowest profit."} Click a column to sort.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] border-separate border-spacing-0 text-sm">
          <thead className="bg-surface-inset text-xs text-ink-3">
            <tr>
              <th scope="col" className="h-10 rounded-l-2xl px-4 text-left font-medium">
                Vehicle
              </th>
              {COLS.map((c) => header(c.key, c.label))}
              {header("utilizationPct", "Utilization")}
            </tr>
          </thead>
          <tbody>
            {shown.map((v) => (
              <tr key={v.id} className="cursor-pointer [&>td]:border-b [&>td]:border-border last:[&>td]:border-0" onClick={() => router.push(`/vehicles/view?id=${v.id}`)}>
                <td className="h-12 px-4">
                  <Link href={`/vehicles/view?id=${v.id}`} className="font-semibold hover:underline" onClick={(e) => e.stopPropagation()}>
                    {formatRegistration(v.registrationNumber)}
                  </Link>
                </td>
                {COLS.map((c) => (
                  <td key={c.key} className={cn("num px-3 text-right", c.key === "profit" && v.profit < 0 && "text-status-critical")}>
                    {c.fmt(v)}
                  </td>
                ))}
                <td className="px-3">
                  <span className="ml-auto flex w-28 items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-inset">
                      <span className="block h-full rounded-full bg-series-1" style={{ width: `${v.utilizationPct ?? 0}%` }} />
                    </span>
                    <span className="num w-9 text-right text-xs">{v.utilizationPct === null ? "—" : `${Math.round(v.utilizationPct)}%`}</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 10 && (
        <button type="button" className="mt-3 text-sm font-medium text-foreground hover:underline" onClick={() => setAll(!all)}>
          {all ? "Show top 10" : `Show all ${rows.length} vehicles`}
        </button>
      )}
    </>
  );
}
