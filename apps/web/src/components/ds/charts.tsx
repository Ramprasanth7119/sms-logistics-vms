"use client";

/** Small SVG and CSS charts in the approved style: one blue series, hatched empty space, no gridlines beyond two. */

import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";

const EASE = [0.22, 1, 0.36, 1] as const;

/* ---------------------------------------------------------------- Area line with a hover readout */

export function AreaChart({
  data,
  label,
  unit,
  ticks = [380, 420, 460, 500],
  width = 400,
}: {
  /** `title` heads the hover readout (default "<month> 2026"); a `partial` point (a month still running) is drawn dashed and not compared. */
  data: { month: string; trips: number; title?: string; partial?: boolean }[];
  label: string;
  unit: string;
  /** Axis values, low to high: the first and last bound the chart, the inner ones get a guide line. */
  ticks?: number[];
  /** Drawing width: give a wide card a wide chart so the type keeps its size instead of scaling up. */
  width?: number;
}) {
  const reduce = useReducedMotion();
  const W = width;
  const H = 180;
  const left = 34;
  const right = 12;
  const top = 14;
  const bottom = 148;
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const x = (i: number) => left + 14 + (i * (W - left - right - 28)) / (data.length - 1);
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const pts = data.map((d, i) => [x(i), y(d.trips)] as const);

  // Smooth path through the points (Catmull-Rom converted to cubic Bézier).
  const path = (p: readonly (readonly [number, number])[]) =>
    p.reduce((acc, [px, py], i, a) => {
      if (i === 0) return `M${px} ${py}`;
      const p0 = a[i - 2] ?? a[i - 1]!;
      const p1 = a[i - 1]!;
      const p3 = a[i + 1] ?? [px, py];
      const c1 = [p1[0] + (px - p0[0]) / 6, p1[1] + (py - p0[1]) / 6];
      const c2 = [px - (p3[0] - p1[0]) / 6, py - (p3[1] - p1[1]) / 6];
      return `${acc} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${px} ${py}`;
    }, "");
  const partial = !!data.at(-1)?.partial && pts.length > 1;
  const line = path(partial ? pts.slice(0, -1) : pts);
  const tail = partial ? `M${pts.at(-2)![0]} ${pts.at(-2)![1]} L${pts.at(-1)![0]} ${pts.at(-1)![1]}` : null;
  const upper = path(pts.map(([px, py]) => [px, py - 6] as const));
  const lower = path([...pts].reverse().map(([px, py]) => [px, py + 12] as const));
  const band = `${upper} L${lower.slice(1)} Z`;

  const [hover, setHover] = React.useState<number | null>(null);
  const svgRef = React.useRef<SVGSVGElement>(null);
  const active = hover ?? data.length - 1;

  const onMove = (e: React.PointerEvent) => {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r) return;
    const vx = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    pts.forEach(([px], i) => { if (Math.abs(px - vx) < Math.abs(pts[best]![0] - vx)) best = i; });
    setHover(best);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") setHover(Math.min(data.length - 1, active + 1));
    else if (e.key === "ArrowLeft") setHover(Math.max(0, active - 1));
    else return;
    e.preventDefault();
  };

  const prev = data[active - 1]?.trips;
  const cur = data[active]!.trips;
  const change = prev && !data[active]!.partial ? ((cur - prev) / prev) * 100 : null;
  const [ax, ay] = pts[active]!;

  return (
    <div className="ds-chart-wrap">
      <svg
        ref={svgRef}
        className="ds-area"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${label}: ${data.map((d) => `${d.month} ${d.trips}`).join(", ")}`}
        tabIndex={0}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {ticks.slice(1, -1).map((v) => (
          <path key={v} className="grid" d={`M${left} ${y(v)}H${W - right}`} strokeDasharray="3 5" />
        ))}
        {[...ticks].reverse().map((v) => (
          <text key={v} x={0} y={y(v) + 4}>{v}</text>
        ))}
        {data.map((d, i) => (
          <text key={d.month} x={x(i)} y={H - 6} textAnchor="middle" style={{ fontWeight: i === active ? 600 : 400, fill: i === active ? "var(--ds-ink)" : undefined }}>
            {d.month}
          </text>
        ))}
        <motion.path
          className="band"
          d={band}
          initial={reduce ? false : { opacity: 0 }}
          whileInView={{ opacity: 0.32 }}
          viewport={{ once: true }}
          transition={{ duration: 0.8, delay: 0.5 }}
        />
        <motion.path
          className="line"
          d={line}
          initial={reduce ? false : { pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={{ once: true }}
          transition={{ duration: 1.2, ease: EASE }}
        />
        {tail && (
          <motion.path
            className="line"
            d={tail}
            strokeDasharray="4 6"
            initial={reduce ? false : { opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true }}
            transition={{ duration: 0.4, delay: 1.1 }}
          />
        )}
        <motion.line
          className="cross"
          y1={top - 4}
          y2={bottom}
          initial={{ x1: ax, x2: ax, opacity: 0 }}
          animate={{ x1: ax, x2: ax, opacity: hover === null ? 0 : 1 }}
          transition={{ duration: 0.18, ease: EASE }}
        />
        <motion.circle className="halo" r={8} initial={{ cx: ax, cy: ay }} animate={{ cx: ax, cy: ay }} transition={{ type: "spring", stiffness: 420, damping: 34 }} />
        <motion.circle className="dot" r={4.5} initial={{ cx: ax, cy: ay }} animate={{ cx: ax, cy: ay }} transition={{ type: "spring", stiffness: 420, damping: 34 }} />
      </svg>
      <motion.div
        className="ds-chart-tip"
        aria-hidden="true"
        data-flip={ax / W > 0.55}
        initial={false}
        animate={{ left: `${(ax / W) * 100}%`, top: `${(ay / H) * 100}%`, opacity: hover === null ? 0 : 1 }}
        transition={{ type: "spring", stiffness: 420, damping: 36 }}
      >
        <small>{data[active]!.title ?? `${data[active]!.month} 2026`}</small>
        <b className="ds-num">{cur}</b> {unit}
        {change !== null && (
          <small style={{ color: change >= 0 ? "var(--ds-tip-up)" : "var(--ds-tip-down)" }}>
            {change >= 0 ? "+" : "−"}{Math.abs(change).toFixed(1)}% on {data[active - 1]!.month}
          </small>
        )}
      </motion.div>
    </div>
  );
}

/* ---------------------------------------------------------------- Segmented capsule bar */

export function SegBar({ value, segments = 10, label }: { value: number; segments?: number; label: string }) {
  const reduce = useReducedMotion();
  const on = Math.round((value / 100) * segments);
  return (
    <div className="ds-seg-bar" style={{ "--n": segments } as React.CSSProperties} role="img" aria-label={label}>
      {Array.from({ length: segments }, (_, i) => (
        <motion.span
          key={i}
          data-on={i < on}
          initial={reduce ? false : { scaleX: 0.2, opacity: 0 }}
          whileInView={{ scaleX: 1, opacity: 1 }}
          viewport={{ once: true }}
          transition={{ duration: 0.4, ease: EASE, delay: i * 0.04 }}
        />
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- Capsule gauges */

export function Gauges({
  values,
  display,
  low = (v) => v < 50,
}: {
  values: Record<string, number>;
  /** Text shown on a gauge instead of "<value> %" (also its accessible name). */
  display?: Record<string, string>;
  low?: (value: number, name: string) => boolean;
}) {
  const reduce = useReducedMotion();
  return (
    <div className="ds-gauges">
      {Object.entries(values).map(([name, v], i) => (
        <div key={name} className="ds-gauge" data-low={low(v, name)} role="img" aria-label={`${name} ${display?.[name] ?? `${v} percent`}`}>
          <motion.span
            className="ds-gauge-fill"
            initial={reduce ? false : { height: "18%" }}
            animate={{ height: `${20 + v * 0.72}%` }}
            transition={{ duration: 0.7, ease: EASE, delay: i * 0.05 }}
          >
            <b className="ds-num">{display?.[name] ?? `${v} %`}</b>
            <small>{name}</small>
          </motion.span>
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- Thin-bar sparkline with a readout per bar */

export function Spark({
  values,
  label,
  onHover,
  barLabel = (v, i) => `Stretch ${i + 1}: ${(v / 10 + 2).toFixed(1)} km per litre`,
}: {
  values: number[];
  label: string;
  onHover: (i: number | null) => void;
  barLabel?: (value: number, index: number) => string;
}) {
  const max = Math.max(...values);
  return (
    <div className="ds-spark" role="group" aria-label={label} onPointerLeave={() => onHover(null)}>
      {values.map((v, i) => (
        <button
          key={i}
          type="button"
          tabIndex={i === 0 ? 0 : -1}
          aria-label={barLabel(v, i)}
          onPointerEnter={() => onHover(i)}
          onFocus={() => onHover(i)}
          onBlur={() => onHover(null)}
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            const sib = (e.currentTarget.parentElement?.children[i + d] as HTMLButtonElement | undefined);
            sib?.focus();
          }}
        >
          <i style={{ height: `${(v / max) * 100}%` }} />
        </button>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- Ruler, ticks, matrix, dial */

export function Ruler({ value, label }: { value: number; label: string }) {
  return (
    <div className="ds-ruler" role="img" aria-label={label}>
      <motion.span className="ds-ruler-fill" initial={false} animate={{ width: `${value}%` }} transition={{ duration: 0.6, ease: EASE }} />
      <motion.span className="ds-ruler-thumb" initial={false} animate={{ left: `${value}%` }} transition={{ duration: 0.6, ease: EASE }} />
    </div>
  );
}

export function Ticks({ value, count = 22, label }: { value: number; count?: number; label: string }) {
  const on = Math.round((value / 100) * count);
  return (
    <div className="ds-ticks" role="img" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <i key={i} data-on={i < on} />
      ))}
    </div>
  );
}

export function Matrix({ cells }: { cells: string }) {
  return (
    <div className="ds-matrix" aria-hidden="true">
      {cells.padEnd(20, ".").split("").map((c, i) => (
        <i key={i} className={c === "." ? "" : c} />
      ))}
    </div>
  );
}

export function Dial({ speed }: { speed: number }) {
  const lines = [];
  for (let k = -7; k <= 7; k++) {
    if (k === 0) continue;
    const x = 150 + k * 19;
    const drop = Math.pow(Math.abs(k) / 7, 2) * 18;
    const y1 = 18 + drop;
    const len = 22 - Math.abs(k) * 0.6;
    lines.push(<line key={k} x1={x} y1={y1} x2={x - k * 0.9} y2={y1 + len} />);
  }
  // The needle leans with speed: 0 km/h far left, 80 km/h at the centre mark.
  const lean = Math.max(-60, Math.min(60, (speed - 80) * 0.75));
  return (
    <svg className="ds-dial" viewBox="0 0 300 70" aria-hidden="true">
      {lines}
      <path d="M150 8 L157 0 H143 Z" />
      <motion.rect x={149} y={12} width={2.4} height={38} rx={1.2} style={{ originX: "150px", originY: "50px" }} initial={false} animate={{ rotate: lean }} transition={{ type: "spring", stiffness: 120, damping: 14 }} />
    </svg>
  );
}

/* ---------------------------------------------------------------- Donut with the total in the middle */

export type DonutSlice = { key?: string; label: string; value: number; color: string };

/**
 * Share of a whole (fleet status, revenue split). Slices with no value are left out of the ring, not of
 * the legend. Each slice draws itself in on first view; `active` lifts one slice, dims the rest and puts
 * its count in the centre (the legend beside it sets it on hover and focus).
 */
export function Donut({ slices, total, unit, label, active = null }: { slices: DonutSlice[]; total: number; unit: string; label: string; active?: string | null }) {
  const reduce = useReducedMotion();
  const r = 42;
  const c = 2 * Math.PI * r;
  const sum = slices.reduce((s, x) => s + x.value, 0);
  const hot = active ? slices.find((s) => (s.key ?? s.label) === active) : undefined;
  let at = 0;
  return (
    <div className="ds-donut" data-active={hot ? "" : undefined}>
      <svg viewBox="0 0 100 100" role="img" aria-label={label}>
        <circle cx="50" cy="50" r={r} className="ds-donut-track" />
        {sum > 0 &&
          slices.filter((s) => s.value > 0).map((s, i) => {
            const len = (s.value / sum) * c;
            // A small gap between slices, never so big that a one-truck slice disappears.
            const arc = Math.max(len * 0.5, len - 1.2);
            const offset = -at;
            at += len;
            const id = s.key ?? s.label;
            return (
              <motion.circle
                key={id}
                cx="50"
                cy="50"
                r={r}
                stroke={s.color}
                strokeDashoffset={offset}
                data-hot={id === active || undefined}
                initial={reduce ? false : { strokeDasharray: `0 ${c}` }}
                whileInView={{ strokeDasharray: `${arc} ${c}` }}
                viewport={{ once: true }}
                transition={{ duration: 0.7, delay: reduce ? 0 : 0.08 * i, ease: EASE }}
              />
            );
          })}
      </svg>
      <p className="ds-donut-mid" aria-hidden="true">
        <b className="ds-num">{(hot ? hot.value : total).toLocaleString("en-IN")}</b>
        <small>{hot ? hot.label : unit}</small>
      </p>
    </div>
  );
}

/**
 * One tile per item (a truck), coloured by its group, laid out column by column so the groups read as
 * bands from left to right. `active` lights one group and dims the rest; pointing at a tile sets it.
 * shortcut: one tile per item stays readable to about 300 items; group tiles beyond that.
 */
export function UnitGrid({ slices, label, active = null, onActive }: { slices: DonutSlice[]; label: string; active?: string | null; onActive?: (key: string | null) => void }) {
  const reduce = useReducedMotion();
  const cells = slices.flatMap((s) => Array.from({ length: Math.max(0, s.value) }, () => s));
  const rows = Math.max(1, Math.round(Math.sqrt(cells.length / 2.8)));
  return (
    <div className="ds-units" role="img" aria-label={label} style={{ gridTemplateRows: `repeat(${rows}, auto)` }} data-active={active ? "" : undefined} onMouseLeave={() => onActive?.(null)}>
      {cells.map((s, i) => {
        const id = s.key ?? s.label;
        return (
          <motion.span
            key={i}
            className="ds-unit"
            data-hot={id === active || undefined}
            onMouseEnter={() => onActive?.(id)}
            initial={reduce ? false : { opacity: 0, scale: 0.4 }}
            whileInView={{ opacity: 1, scale: 1 }}
            viewport={{ once: true }}
            transition={{ duration: 0.35, delay: reduce ? 0 : Math.floor(i / rows) * 0.035, ease: EASE }}
          >
            <i style={{ background: s.color }} />
          </motion.span>
        );
      })}
    </div>
  );
}

/** Round count steps for a column chart: zero at the base, the top tick above the largest value. */
export function countTicks(max: number): number[] {
  const raw = Math.max(1, max / 4);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw)!);
  const top = (Math.floor(max / step) + 1) * step;
  return Array.from({ length: top / step + 1 }, (_, i) => i * step);
}

export type Column = { key: string; label: string; title: string; value: number; partial?: boolean; projected?: number | null };

const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumSignificantDigits: 3 });
const whole = (n: number) => Math.round(n).toLocaleString("en-IN");
const brief = (n: number) => (Math.abs(n) >= 10_000 ? compact.format(n) : whole(n));

/**
 * Counts per period as capsule columns on soft full-height tracks, each with its value above. Hover,
 * focus or the arrow keys pick a column: it turns hero blue with its figure in a bubble, the readout
 * shows it with the change from the column before. A period still running is drawn lighter with a
 * hatched projection to its end, and never compared. The dashed line is the average of whole periods.
 */
export function ColumnChart({ data, label, unit }: { data: Column[]; label: string; unit: string }) {
  const reduce = useReducedMotion();
  const top = Math.max(0, ...data.map((d) => Math.max(d.value, d.projected ?? 0)));
  const ticks = countTicks(top);
  const max = ticks[ticks.length - 1]!;
  const done = data.filter((d) => !d.partial);
  const avg = done.length ? done.reduce((s, d) => s + d.value, 0) / done.length : null;
  const lastWhole = data.findLastIndex((d) => !d.partial);
  const [hot, setHot] = React.useState<number | null>(null);
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const at = hot ?? (lastWhole >= 0 ? lastWhole : data.length - 1);
  const cur = data[at];
  const prev = at > 0 ? data[at - 1] : undefined;
  const diff = cur && prev && !cur.partial ? cur.value - prev.value : null;
  const pct = (v: number) => `${(v / max) * 100}%`;
  const move = (i: number) => refs.current[Math.min(data.length - 1, Math.max(0, i))]?.focus();
  if (!cur) return null;
  return (
    <div className="ds-cols">
      <div className="ds-cols-read" aria-live="polite">
        <p>
          <b className="ds-num">{whole(cur.value)}</b>
          <small>
            {unit} {cur.partial ? "so far in" : "in"} {cur.title}
            {cur.partial && cur.projected != null && <> · on pace for {whole(cur.projected)}</>}
          </small>
        </p>
        {diff !== null && prev && (
          <span className={`ds-chip ds-chip--${diff > 0 ? "up" : diff < 0 ? "down" : "flat"}`}>
            {diff > 0 ? "+" : diff < 0 ? "−" : ""}
            {whole(Math.abs(diff))} on {prev.label}
          </span>
        )}
      </div>
      <div className="ds-cols-plot" role="group" aria-label={label} onMouseLeave={() => setHot(null)}>
        {ticks.map((t) => (
          <span key={t} className="ds-cols-tick" style={{ bottom: pct(t) }} data-base={t === 0 || undefined}>
            <small className="ds-num">{brief(t)}</small>
          </span>
        ))}
        {avg !== null && (
          <span className="ds-cols-avg" style={{ bottom: pct(avg) }}>
            <small className="ds-num">Avg {brief(avg)}</small>
          </span>
        )}
        <div className="ds-cols-bars">
          {data.map((d, i) => {
            const picked = i === at;
            return (
              <button
                key={d.key}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                className="ds-col"
                data-partial={d.partial || undefined}
                data-picked={picked || undefined}
                data-dim={(hot !== null && !picked) || undefined}
                aria-label={`${d.title}: ${whole(d.value)} ${unit}${d.partial ? " so far" : ""}`}
                onMouseEnter={() => setHot(i)}
                onFocus={() => setHot(i)}
                onBlur={() => setHot(null)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight") { e.preventDefault(); move(i + 1); }
                  if (e.key === "ArrowLeft") { e.preventDefault(); move(i - 1); }
                }}
              >
                <span className="ds-col-slot">
                  <span className="ds-col-track" aria-hidden="true" />
                  {d.partial && d.projected != null && d.projected > d.value && (
                    <motion.span
                      className="ds-col-ghost"
                      style={{ height: pct(d.projected) }}
                      initial={reduce ? false : { opacity: 0 }}
                      whileInView={{ opacity: 1 }}
                      viewport={{ once: true }}
                      transition={{ duration: 0.5, delay: reduce ? 0 : 0.6, ease: EASE }}
                    />
                  )}
                  <motion.span
                    className="ds-col-bar"
                    style={{ height: pct(d.value) }}
                    initial={reduce ? false : { scaleY: 0 }}
                    whileInView={{ scaleY: 1 }}
                    viewport={{ once: true }}
                    transition={{ duration: 0.7, delay: reduce ? 0 : 0.06 * i, ease: EASE }}
                  />
                  <span className="ds-col-val ds-num" style={{ bottom: pct(Math.max(d.value, d.projected ?? 0)) }}>
                    {picked ? whole(d.value) : brief(d.value)}
                  </span>
                </span>
                <span className="ds-col-x">{d.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
