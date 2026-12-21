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

export type DonutSlice = { label: string; value: number; color: string };

/** Share of a whole (fleet status, revenue split). Slices with no value are left out of the ring, not of the legend. */
export function Donut({ slices, total, unit, label }: { slices: DonutSlice[]; total: number; unit: string; label: string }) {
  const reduce = useReducedMotion();
  const r = 42;
  const c = 2 * Math.PI * r;
  const sum = slices.reduce((s, x) => s + x.value, 0);
  let at = 0;
  return (
    <div className="ds-donut">
      <svg viewBox="0 0 100 100" role="img" aria-label={label}>
        <circle cx="50" cy="50" r={r} className="ds-donut-track" />
        {sum > 0 &&
          slices.filter((s) => s.value > 0).map((s) => {
            const len = (s.value / sum) * c;
            // A small gap between slices, never so big that a one-truck slice disappears.
            const dash = `${Math.max(len * 0.5, len - 1.2)} ${c}`;
            const offset = -at;
            at += len;
            return (
              <motion.circle
                key={s.label}
                cx="50"
                cy="50"
                r={r}
                stroke={s.color}
                strokeDasharray={dash}
                strokeDashoffset={offset}
                initial={reduce ? false : { opacity: 0 }}
                whileInView={{ opacity: 1 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, ease: EASE }}
              />
            );
          })}
      </svg>
      <p className="ds-donut-mid" aria-hidden="true">
        <b className="ds-num">{total.toLocaleString("en-IN")}</b>
        <small>{unit}</small>
      </p>
    </div>
  );
}
