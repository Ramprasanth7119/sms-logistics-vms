"use client";

import type { BoardStatus, DashboardFleet, DashboardMoney, DashboardTripBucket, DashboardVehiclePerformance, OperationsOverview } from "@vms/contracts";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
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
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Skeleton } from "@/components/common/page";
import { StatusPill, TRIP_STATUS } from "@/components/common/status";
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

/**
 * A dashboard section. `tier` sets the visual weight: hero sections (money, fleet) sit on a lifted
 * surface; quiet ones (health, activity) recede. `scope` says what the figures cover.
 */
export function DashCard({
  title,
  subtitle,
  scope,
  actions,
  tier = "default",
  className,
  bodyClassName,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  scope?: string;
  actions?: React.ReactNode;
  tier?: "hero" | "default" | "quiet";
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("vms-card dash-card flex min-w-0 flex-col", tier === "hero" && "dash-hero", tier === "quiet" && "dash-quiet", className)} aria-label={title}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 px-4 pt-3.5 pb-2">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-x-2 text-[0.92rem] font-semibold">
            {title}
            {scope && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{scope}</span>}
          </h2>
          {subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        {actions}
      </header>
      <div className={cn("min-h-0 flex-1 px-4 pb-4", bodyClassName)}>{children}</div>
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
  if (q.isLoading) return <Skeleton className={cn("w-full rounded-lg", height)} />;
  if (q.isError)
    return (
      <div className={cn("grid place-items-center rounded-lg border border-dashed border-border text-center", height)} role="alert">
        <div className="grid justify-items-center gap-2 p-4">
          <AlertTriangle className="size-5 text-status-warning" aria-hidden />
          <p className="text-sm font-medium">Unable to load {what}</p>
          <p className="max-w-xs text-xs text-muted-foreground">{errorMessage(q.error)}</p>
          <Button size="sm" variant="outline" onClick={() => void q.refetch()}>
            <RefreshCw aria-hidden /> Retry
          </Button>
        </div>
      </div>
    );
  return <>{children()}</>;
}

export function Empty({ icon: Icon, title, text, action, className }: { icon: LucideIcon; title: string; text: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("grid place-items-center rounded-lg border border-dashed border-border px-4 py-8 text-center", className)}>
      <div className="grid justify-items-center gap-1.5">
        <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
          <Icon className="size-5" aria-hidden />
        </span>
        <p className="text-sm font-medium">{title}</p>
        <p className="max-w-xs text-xs text-muted-foreground">{text}</p>
        {action && <div className="mt-1.5">{action}</div>}
      </div>
    </div>
  );
}

function Segmented({ items, label }: { items: { key: string; label: string; value: number; color: string; href?: string }[]; label: string }) {
  const total = items.reduce((t, x) => t + x.value, 0);
  const motion = useMotionOk();
  if (!total) return <div className="h-3 rounded-full bg-muted" aria-label={`${label}: none`} />;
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
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{i.label}</span>
            <span className="font-semibold tabular-nums">{i.value}</span>
            <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">{total ? Math.round((i.value / total) * 100) : 0}%</span>
          </>
        );
        return (
          <li key={i.key}>
            {i.href && onPick ? (
              <button type="button" onClick={() => onPick(i.href!)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-muted/60">
                {body}
              </button>
            ) : (
              <div className="flex items-center gap-2 px-1.5 py-1">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ChartTip({ title, rows }: { title: string; rows: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="min-w-40 rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-[var(--shadow-pop)]">
      <p className="mb-1 font-medium">{title}</p>
      {rows.map((r) => (
        <p key={r.label} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            {r.color && <span className="size-2 rounded-full" style={{ background: r.color }} aria-hidden />}
            {r.label}
          </span>
          <span className="font-medium tabular-nums">{r.value}</span>
        </p>
      ))}
    </div>
  );
}

// ── KPIs ──

export interface Kpi {
  key: string;
  label: string;
  icon: LucideIcon;
  value: number | null;
  format: (n: number) => string;
  /** % change vs the previous period (null: nothing to compare). */
  delta: number | null;
  /** Which direction is good news. */
  good: "up" | "down";
  spark?: number[];
  sparkColor?: string;
  href?: string;
  /** Shown instead of the value when the data needed is missing. */
  missing?: string;
  note?: string;
}

function Sparkline({ data, color }: { data: number[]; color: string }) {
  const motion = useMotionOk();
  if (data.length < 2 || data.every((v) => v === 0)) return null;
  const rows = data.map((v, i) => ({ i, v }));
  return (
    <div className="h-8 w-full" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={`spark-${color.replace(/\W/g, "")}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.35} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.5} fill={`url(#spark-${color.replace(/\W/g, "")})`} isAnimationActive={motion} animationDuration={700} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function KpiTile({ k }: { k: Kpi }) {
  const shown = useCountUp(k.value ?? 0);
  const up = (k.delta ?? 0) > 0;
  const goodNews = k.delta === null || k.delta === 0 ? null : (up && k.good === "up") || (!up && k.good === "down");
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{k.label}</span>
        <k.icon className="size-4 text-muted-foreground" aria-hidden />
      </div>
      {k.value === null ? (
        <p className="mt-1 text-sm font-medium text-muted-foreground">{k.missing ?? "No data"}</p>
      ) : (
        <p className="mt-0.5 text-[1.45rem] leading-tight font-semibold tabular-nums">{k.format(shown)}</p>
      )}
      <div className="mt-0.5 flex min-h-4 items-center gap-1 text-xs">
        {k.value !== null && k.delta !== null ? (
          <span className={cn("inline-flex items-center gap-0.5 font-medium", goodNews ? "text-status-good-text" : goodNews === false ? "text-status-critical-text" : "text-muted-foreground")}>
            {up ? <ArrowUpRight className="size-3.5" aria-hidden /> : <ArrowDownRight className="size-3.5" aria-hidden />}
            {Math.abs(k.delta)}%<span className="sr-only">{up ? " up" : " down"}</span>
            <span className="font-normal text-muted-foreground">vs previous</span>
          </span>
        ) : (
          <span className="text-muted-foreground">{k.note ?? (k.value === null ? "" : "No earlier period to compare")}</span>
        )}
      </div>
      {k.spark && <Sparkline data={k.spark} color={k.sparkColor ?? C.revenue} />}
    </>
  );
  const cls = "dash-kpi block rounded-xl border border-border bg-card px-3.5 pt-3 pb-2 text-left";
  return k.href ? (
    <Link href={k.href} className={cn(cls, "transition-colors hover:border-primary/40 focus-visible:outline-2 focus-visible:outline-primary")}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function KpiStrip({ items, loading }: { items: Kpi[]; loading?: boolean }) {
  if (loading) return <div className="mb-3 grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[7.5rem] rounded-xl" />)}</div>;
  return (
    <div className="mb-3 grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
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
      <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
        <dl className="flex flex-wrap gap-x-6 gap-y-1">
          {[
            { label: "Revenue", value: t.revenue, color: C.revenue },
            { label: "Expenses", value: t.expenses, color: C.expenses },
            { label: "Profit", value: t.profit, color: C.profit, extra: t.marginPct !== null ? `${t.marginPct}% margin` : null },
          ].map((s) => (
            <div key={s.label}>
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="h-0.5 w-3 rounded-full" style={{ background: s.color }} aria-hidden /> {s.label}
              </dt>
              <dd className="text-lg font-semibold tabular-nums">
                {compactINR(s.value)} {s.extra && <span className="text-xs font-normal text-muted-foreground">{s.extra}</span>}
              </dd>
            </div>
          ))}
        </dl>
        <div className="inline-flex rounded-lg border border-border p-0.5" role="radiogroup" aria-label="Group by">
          {GRAINS.map((x) => (
            <button
              key={x.key}
              type="button"
              role="radio"
              aria-checked={g === x.key}
              disabled={x.key === "week" ? days < 8 : x.key === "month" ? days < 32 : false}
              onClick={() => setGrain(x.key)}
              className={cn("rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground disabled:opacity-40", g === x.key && "bg-primary text-primary-foreground")}
            >
              {x.label}
            </button>
          ))}
        </div>
      </div>
      {empty ? (
        <Empty icon={Receipt} title="No revenue or expenses in this period" text="Trip freight and expenses appear here once they are posted for the selected period and filters." className="h-64" />
      ) : (
        <div className="h-64 min-h-64 sm:h-72 xl:h-auto xl:flex-1" role="img" aria-label={`Revenue ${fullINR(t.revenue)}, expenses ${fullINR(t.expenses)}, profit ${fullINR(t.profit)} by ${g}`}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="g-rev" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.revenue} stopOpacity={0.3} />
                  <stop offset="100%" stopColor={C.revenue} stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="g-exp" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.expenses} stopOpacity={0.25} />
                  <stop offset="100%" stopColor={C.expenses} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--chart-axis)", fontSize: 11 }} minTickGap={16} />
              <YAxis tickLine={false} axisLine={false} width={56} domain={[data.some((d) => Number(d.profit) < 0) ? "auto" : 0, "auto"]} tick={{ fill: "var(--chart-axis)", fontSize: 11 }} tickFormatter={(v: number) => compactINR(v)} />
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
              <Area type="monotone" dataKey="revenue" name="Revenue" stroke={C.revenue} strokeWidth={2} fill="url(#g-rev)" isAnimationActive={motion} animationDuration={800} />
              <Area type="monotone" dataKey="expenses" name="Expenses" stroke={C.expenses} strokeWidth={2} fill="url(#g-exp)" isAnimationActive={motion} animationDuration={800} />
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
  maintenance: { label: "Maintenance", color: "var(--chart-axis)" },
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
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--muted)" strokeWidth="11" />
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
        <span className="text-2xl font-semibold tabular-nums">{Math.round(shown)}%</span>
        <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{label}</span>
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
          <p className="text-3xl font-semibold tabular-nums">{o.board.total}</p>
          <p className="text-xs text-muted-foreground">vehicles · {working} on a load, {o.board.counts.available} free</p>
          <div className="mt-3">
            <Segmented items={items} label="Fleet status" />
          </div>
        </div>
      </div>
      <LegendRows items={items} onPick={(href) => router.push(href)} />
      {u && u.daily.length > 1 && (
        <div className="border-t border-border pt-3">
          <p className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
            <span>On a trip per day (selected period)</span>
            <span className="font-medium text-foreground tabular-nums">avg {u.avgPct ?? 0}%</span>
          </p>
          <div className="h-14" role="img" aria-label={`Average utilization ${u.avgPct ?? 0}% per day`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={u.daily} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                <Tooltip
                  cursor={{ fill: "var(--muted)" }}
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
    <aside className="rounded-xl border border-border bg-muted/30 p-3.5" aria-live="polite">
      <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">Vehicle scorecard</p>
      <p className="text-base font-semibold">{formatRegistration(v.registrationNumber)}</p>
      <dl className="mt-2 grid gap-2">
        {rows.map((r) => (
          <div key={r.label}>
            <div className="flex justify-between text-xs">
              <dt className="text-muted-foreground">{r.label}</dt>
              <dd className="font-medium tabular-nums">{r.value === null ? <span className="text-muted-foreground">—</span> : r.fmt(r.value)}</dd>
            </div>
            <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-muted">
              {r.value !== null && r.of ? <div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${Math.max(2, Math.min(100, (Math.abs(r.value) / r.of) * 100))}%` }} /> : null}
            </div>
          </div>
        ))}
      </dl>
      <Link href={`/vehicles/view?id=${v.id}`} className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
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
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Performance by">
          {METRICS.map((x) => {
            const ok = available(x.key);
            return (
              <button
                key={x.key}
                type="button"
                role="radio"
                aria-checked={metric === x.key}
                disabled={!ok}
                title={ok ? undefined : (x.needs ?? "No data in this period")}
                onClick={() => setMetric(x.key)}
                className={cn(
                  "rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent",
                  metric === x.key && "border-primary bg-primary text-primary-foreground hover:bg-primary",
                )}
              >
                {x.label}
              </button>
            );
          })}
        </div>
        <div className="ml-auto inline-flex rounded-lg border border-border p-0.5" role="radiogroup" aria-label="How many">
          {([5, 10, 0] as const).map((n) => (
            <button key={n} type="button" role="radio" aria-checked={limit === n} onClick={() => setLimit(n)} className={cn("rounded-md px-2 py-0.5 text-xs font-medium text-muted-foreground", limit === n && "bg-muted text-foreground")}>
              {n ? `Top ${n}` : "All"}
            </button>
          ))}
        </div>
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
                    className={cn("group grid w-full grid-cols-[1.5rem_7.5rem_minmax(0,1fr)_4.5rem] items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted/60", focus?.id === v.id && "bg-muted/60")}
                  >
                    <span className="text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="truncate text-sm font-medium group-hover:text-primary">{formatRegistration(v.registrationNumber)}</span>
                    <span className="h-3.5 overflow-hidden rounded-r-full bg-muted/40">
                      <span
                        className={cn("block h-full rounded-r-full", motion && "transition-[width] duration-700 ease-out")}
                        style={{ width: `${Math.max(1.5, (Math.abs(val) / top) * 100)}%`, background: val < 0 ? "var(--status-critical)" : metric === "expenses" ? C.expenses : metric === "profit" ? C.profit : C.revenue }}
                      />
                    </span>
                    <span className="text-right text-sm font-semibold tabular-nums">{def.fmt(val)}</span>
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
  { key: "needs_vehicle", label: "Needs a vehicle", color: "var(--series-5)", href: "/trips?view=upcoming" },
  { key: "cancelled", label: "Cancelled", color: "var(--chart-axis)", href: "/trips?view=history" },
];

export function TripOperations({ f }: { f: DashboardFleet }) {
  const router = useRouter();
  const items = TRIP_BUCKETS.map((b) => ({ ...b, value: f.trips.buckets[b.key] }));
  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <p>
          <span className="text-3xl font-semibold tabular-nums">{f.trips.total}</span> <span className="text-xs text-muted-foreground">trips in the period</span>
        </p>
        <p className="text-xs text-muted-foreground">
          {f.trips.delayed === null ? <span title="Add expected arrival times to trips to track delays">Delays: no ETAs recorded</span> : <span className={cn(f.trips.delayed > 0 && "font-medium text-status-critical-text")}>{f.trips.delayed} delayed</span>}
        </p>
      </div>
      <Segmented items={items} label="Trips by status" />
      <LegendRows items={items.filter((i) => i.value > 0)} onPick={(href) => router.push(href)} />
      <div className="border-t border-border pt-2">
        <p className="mb-1 text-xs font-medium text-muted-foreground">Under way now</p>
        {f.trips.active.length ? (
          <ul className="divide-y divide-border">
            {f.trips.active.map((t) => (
              <li key={t.id}>
                <Link href={`/trips/view?id=${t.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 py-1.5 hover:bg-muted/40">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{t.route}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[t.vehicle && formatRegistration(t.vehicle), t.code, t.since && timeAgo(t.since)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <StatusPill styles={TRIP_STATUS} value={t.status} />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-muted-foreground">No trips under way.</p>
        )}
        <Link href="/trips?view=active" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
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
        <span className="text-2xl font-semibold tabular-nums">{compactINR(total)}</span> <span className="text-xs text-muted-foreground">total expenses</span>
      </p>
      <ul className="grid grid-cols-1 gap-2">
        {rows.map((e) => {
          const share = Math.round((e.amount / total) * 1000) / 10;
          const inner = (
            <>
              <span className="flex justify-between gap-2 text-xs">
                <span className="truncate">{e.label}</span>
                <span className="shrink-0 tabular-nums">
                  <span className="font-semibold">{compactINR(e.amount)}</span> <span className="text-muted-foreground">{share}%</span>
                </span>
              </span>
              <span className="mt-1 block h-2 overflow-hidden rounded-full bg-muted/60">
                <span className={cn("block h-full rounded-full", motion && "transition-[width] duration-700 ease-out")} style={{ width: `${Math.max(1.5, (e.amount / max) * 100)}%`, background: C.expenses }} />
              </span>
            </>
          );
          return (
            <li key={e.key}>
              {e.categoryCode ? (
                <Link href={reportHref(e.categoryCode)} className="block rounded-md px-1 py-0.5 hover:bg-muted/50" title={`${e.label}: ${fullINR(e.amount)} · ${share}%`}>
                  {inner}
                </Link>
              ) : (
                <div className="px-1 py-0.5">{inner}</div>
              )}
            </li>
          );
        })}
      </ul>
      <Link href={reportHref()} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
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
          <div key={x.label} className="rounded-lg bg-muted/40 px-2.5 py-2">
            <dt className="text-[11px] text-muted-foreground">{x.label}</dt>
            <dd className="font-semibold tabular-nums">{x.value}</dd>
            {x.note && <dd className="text-[11px] text-muted-foreground">{x.note}</dd>}
          </div>
        ))}
      </dl>
      <div className="h-32" role="img" aria-label={`Diesel ${fuel.litres} litres in the period`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--chart-axis)", fontSize: 10 }} minTickGap={14} />
            <YAxis hide />
            <Tooltip
              cursor={{ fill: "var(--muted)" }}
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
            <Bar dataKey="litres" fill={C.fuel} radius={[3, 3, 0, 0]} isAnimationActive={motion} animationDuration={700} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {fuel.flagged.length > 0 && (
        <ul className="grid grid-cols-1 gap-1 border-t border-border pt-2 text-xs">
          {fuel.flagged.map((x) => (
            <li key={x.id} className="flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0 text-status-warning" aria-hidden />
              <Link href={`/vehicles/view?id=${x.vehicleId}`} className="font-medium hover:underline">
                {formatRegistration(x.registrationNumber)}
              </Link>
              <span className="truncate text-muted-foreground">{x.reason}</span>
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
    <div className="grid gap-4">
      {mt && (
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase">
            <Wrench className="size-3.5" aria-hidden /> Maintenance
          </p>
          {mt.plans ? (
            <>
              <Segmented
                label="Service status"
                items={[
                  { key: "healthy", label: "Healthy", value: mt.healthy, color: "var(--status-good)" },
                  { key: "due_soon", label: "Due soon", value: mt.dueSoon, color: "var(--status-warning)" },
                  { key: "overdue", label: "Overdue", value: mt.overdue, color: "var(--status-critical)" },
                  { key: "no_plan", label: "No plan", value: mt.noPlan, color: "var(--chart-axis)" },
                ]}
              />
              <div className="mt-2">
                <LegendRows
                  onPick={(href) => router.push(href)}
                  items={[
                    { key: "overdue", label: "Overdue", value: mt.overdue, color: "var(--status-critical)", href: "/maintenance" },
                    { key: "due_soon", label: "Due soon", value: mt.dueSoon, color: "var(--status-warning)", href: "/maintenance" },
                    { key: "healthy", label: "Healthy", value: mt.healthy, color: "var(--status-good)" },
                    { key: "no_plan", label: "No service plan", value: mt.noPlan, color: "var(--chart-axis)", href: "/maintenance" },
                  ]}
                />
              </div>
            </>
          ) : (
            <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              No service plans yet. <Link href="/maintenance" className="font-medium text-primary hover:underline">Set service intervals</Link> to see which vehicles are due.
            </p>
          )}
          <p className="mt-2 flex justify-between text-xs">
            <span className="text-muted-foreground">Maintenance cost this period</span>
            <span className="font-semibold tabular-nums">
              {compactINR(mt.cost)}
              {mt.previousCost > 0 && <span className="ml-1 font-normal text-muted-foreground">({change(mt.cost, mt.previousCost)}% vs previous)</span>}
            </span>
          </p>
        </div>
      )}
      {doc && (
        <div className={cn(mt && "border-t border-border pt-3")}>
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase">
            <FileCheck2 className="size-3.5" aria-hidden /> Vehicle documents
          </p>
          {(() => {
            const total = doc.valid + doc.expiring + doc.expired + doc.missing;
            const okPct = total ? Math.round((doc.valid / total) * 100) : 0;
            return (
              <>
                <div className="flex items-center gap-3">
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-status-good" style={{ width: `${okPct}%` }} />
                  </div>
                  <span className="text-sm font-semibold tabular-nums">{okPct}%</span>
                </div>
                <div className="mt-2">
                  <LegendRows
                    onPick={(href) => router.push(href)}
                    items={[
                      { key: "valid", label: "All valid", value: doc.valid, color: "var(--status-good)" },
                      { key: "expiring", label: "Expiring soon", value: doc.expiring, color: "var(--status-warning)", href: "/documents" },
                      { key: "expired", label: "Expired", value: doc.expired, color: "var(--status-critical)", href: "/documents" },
                      { key: "missing", label: "Missing a required document", value: doc.missing, color: "var(--chart-axis)", href: "/documents" },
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
  critical: { icon: AlertOctagon, cls: "text-status-critical-text", label: "Critical" },
  warning: { icon: AlertTriangle, cls: "text-status-warning-text", label: "Warning" },
  info: { icon: Info, cls: "text-primary", label: "Information" },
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
            <Link href={a.href} className="flex items-start gap-2.5 rounded-md px-1.5 py-1.5 hover:bg-muted/50">
              <S.icon className={cn("mt-0.5 size-4 shrink-0", S.cls)} aria-label={S.label} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm leading-snug">{a.title}</span>
                {a.detail && <span className="block truncate text-xs text-muted-foreground">{a.detail}</span>}
              </span>
              <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        );
      })}
      {o.attention.length > items.length && <li className="px-1.5 pt-1 text-xs text-muted-foreground">+{o.attention.length - items.length} more on the board and alerts pages</li>}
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
            <span className="relative z-[1] grid size-8 shrink-0 place-items-center rounded-full border border-border bg-card text-muted-foreground">
              <Icon className="size-3.5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{a.title}</span>
              {a.detail && <span className="block truncate text-xs text-muted-foreground">{a.detail.split(" · ").map((part) => (/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/.test(part) ? formatRegistration(part) : part)).join(" · ")}</span>}
            </span>
            <time className="shrink-0 text-xs text-muted-foreground tabular-nums" dateTime={a.at}>
              {formatWhen(a.at)}
            </time>
          </>
        );
        return (
          <li key={`${a.at}-${i}`}>
            {a.href ? (
              <Link href={a.href} className="flex items-center gap-2.5 rounded-md py-1 pr-1.5 hover:bg-muted/40">
                {body}
              </Link>
            ) : (
              <div className="flex items-center gap-2.5 py-1 pr-1.5">{body}</div>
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
        <div className="rounded-lg bg-muted/40 px-2.5 py-2">
          <dt className="text-[11px] text-muted-foreground">Total toll</dt>
          <dd className="font-semibold tabular-nums">{compactINR(toll.total)}</dd>
        </div>
        <div className="rounded-lg bg-muted/40 px-2.5 py-2">
          <dt className="text-[11px] text-muted-foreground">Per completed trip</dt>
          <dd className="font-semibold tabular-nums">{toll.perTrip !== null ? fullINR(toll.perTrip) : "—"}</dd>
        </div>
      </dl>
      <ul className="grid grid-cols-1 gap-1.5">
        {toll.byVehicle.map((v) => (
          <li key={v.id} className="grid grid-cols-[7rem_minmax(0,1fr)_4rem] items-center gap-2 text-xs">
            <Link href={`/vehicles/view?id=${v.id}`} className="truncate font-medium hover:underline">
              {formatRegistration(v.registrationNumber)}
            </Link>
            <span className="h-2 overflow-hidden rounded-full bg-muted/60">
              <span className="block h-full rounded-full bg-[var(--series-4)]" style={{ width: `${(v.amount / max) * 100}%` }} />
            </span>
            <span className="text-right tabular-nums">{compactINR(v.amount)}</span>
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
    <th key={k} scope="col" aria-sort={sort?.key === k ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className="px-3 py-2 text-right font-medium whitespace-nowrap">
      <button type="button" className="hover:text-foreground" onClick={() => setSort({ key: k, dir: sort?.key === k && sort.dir === -1 ? 1 : -1 })}>
        {label}
        {sort?.key === k ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-border p-0.5" role="radiogroup" aria-label="Ranking">
          {(
            [
              ["best", "Best performing"],
              ["attention", "Needs attention"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={mode === k && !sort}
              onClick={() => {
                setMode(k);
                setSort(null);
              }}
              className={cn("rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground", mode === k && !sort && "bg-primary text-primary-foreground")}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{mode === "best" ? "By profit in the period." : "Least used first, then lowest profit."} Click a column to sort.</p>
      </div>
      <div className="-mx-4 overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-y border-border bg-muted/40">
              <th scope="col" className="px-4 py-2 text-left font-medium">
                Vehicle
              </th>
              {COLS.map((c) => header(c.key, c.label))}
              {header("utilizationPct", "Utilization")}
            </tr>
          </thead>
          <tbody>
            {shown.map((v) => (
              <tr key={v.id} className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40" onClick={() => router.push(`/vehicles/view?id=${v.id}`)}>
                <td className="px-4 py-2">
                  <Link href={`/vehicles/view?id=${v.id}`} className="font-medium hover:text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
                    {formatRegistration(v.registrationNumber)}
                  </Link>
                </td>
                {COLS.map((c) => (
                  <td key={c.key} className={cn("px-3 py-2 text-right tabular-nums", c.key === "profit" && v.profit < 0 && "text-status-critical-text")}>
                    {c.fmt(v)}
                  </td>
                ))}
                <td className="px-3 py-2">
                  <span className="ml-auto flex w-28 items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                      <span className="block h-full rounded-full bg-[var(--series-1)]" style={{ width: `${v.utilizationPct ?? 0}%` }} />
                    </span>
                    <span className="w-9 text-right text-xs tabular-nums">{v.utilizationPct === null ? "—" : `${Math.round(v.utilizationPct)}%`}</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 10 && (
        <button type="button" className="mt-2 text-xs font-medium text-primary hover:underline" onClick={() => setAll(!all)}>
          {all ? "Show top 10" : `Show all ${rows.length} vehicles`}
        </button>
      )}
    </>
  );
}
