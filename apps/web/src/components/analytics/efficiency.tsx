"use client";

import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { Segmented } from "@/components/ds/primitives";
import { EASE, monthLong, monthShort, niceScale, Readout, useSeen, useWidth } from "./kit";

export type EffMonth = { month: string; costPerKm: number | null; kmPerLitre: number | null; onTimePct: number | null };
type Metric = "costPerKm" | "kmPerLitre" | "onTimePct";

const METRICS: Record<Metric, { label: string; unit: (v: number) => string; better: "up" | "down"; tick: (v: number) => string }> = {
  costPerKm: { label: "Cost per km", unit: (v) => `₹${v.toFixed(1)} a km`, better: "down", tick: (v) => `₹${v}` },
  kmPerLitre: { label: "Mileage", unit: (v) => `${v.toFixed(2)} km/L`, better: "up", tick: (v) => `${v}` },
  onTimePct: { label: "On time", unit: (v) => `${v.toFixed(0)}% on time`, better: "up", tick: (v) => `${v}%` },
};

const H = 270;
const PAD = { t: 22, r: 18, b: 30, l: 50 };

/**
 * One line, three measures: cost per km, mileage and on-time arrivals per month. Switching measure
 * morphs the line rather than redrawing it; the dashed line is the period's own average.
 */
export function Efficiency({ months, partial }: { months: EffMonth[]; partial: string | null }) {
  const [metric, setMetric] = React.useState<Metric>("costPerKm");
  const [box, w] = useWidth<HTMLDivElement>(560);
  const [seenRef, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [active, setActive] = React.useState<number | null>(null);
  const m = METRICS[metric];
  const vals = months.map((x) => x[metric]);
  const known = vals.filter((v): v is number => v !== null);
  const lo = known.length ? Math.min(...known) : 0;
  const hi = known.length ? Math.max(...known) : 1;
  const span = Math.max(hi - lo, metric === "onTimePct" ? 10 : hi * 0.1 || 1);
  const scale = niceScale(Math.min(metric === "onTimePct" ? 100 : Infinity, hi + span * 0.25), Math.max(0, lo - span * 0.35), 4);
  const plotW = Math.max(120, w - PAD.l - PAD.r);
  const plotH = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (months.length > 1 ? (plotW * i) / (months.length - 1) : plotW / 2);
  const y = (v: number) => PAD.t + plotH - ((v - scale.lo) / (scale.hi - scale.lo)) * plotH;
  const last = partial && months.at(-1)?.month === partial ? months.length - 1 : -1;
  // A month without a value keeps the line's shape (so the morph has the same points) but draws no dot.
  const filled = vals.map((v, i) => v ?? vals.slice(0, i).reverse().find((p) => p !== null) ?? known[0] ?? scale.lo);
  const solidN = last > 0 ? last : months.length;
  const path = (from: number, to: number) => filled.slice(from, to).map((v, j) => `${j ? "L" : "M"}${x(from + j).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const avg = known.length ? known.reduce((s, v) => s + v, 0) / known.length : null;
  // Only a finished month can be the best one.
  const finished = vals.map((v, i) => (i === last ? null : v)).filter((v): v is number => v !== null);
  const best = finished.length ? (m.better === "up" ? Math.max(...finished) : Math.min(...finished)) : null;
  const bestAt = best === null ? -1 : vals.findIndex((v, i) => v === best && i !== last);
  const a = active === null ? null : vals[active];

  return (
    <div ref={seenRef} className="ds-an-eff">
      <Segmented
        id="efficiency-metric"
        label="Measure"
        value={metric}
        onChange={(v) => {
          setMetric(v);
          setActive(null);
        }}
        items={(Object.keys(METRICS) as Metric[]).map((k) => ({ value: k, label: METRICS[k].label }))}
      />
      <div ref={box} style={{ position: "relative", marginTop: 14 }}>
        <svg width={w} height={H} className="ds-an-svg" role="img" aria-label={`${m.label} per month${avg === null ? "" : `, average ${m.unit(avg)}`}`}>
          {scale.ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={y(t)} y2={y(t)} className="ds-an-grid" />
              <text x={PAD.l - 10} y={y(t) + 4} textAnchor="end" className="ds-an-tick">
                {m.tick(t)}
              </text>
            </g>
          ))}
          {avg !== null && (
            <g>
              <motion.line x1={PAD.l} x2={PAD.l + plotW} initial={{ y1: y(avg), y2: y(avg) }} animate={{ y1: y(avg), y2: y(avg) }} transition={{ duration: reduce ? 0 : 0.6, ease: EASE }} className="ds-an-ref" />
              <motion.text x={PAD.l + plotW} initial={{ y: y(avg) - 7 }} animate={{ y: y(avg) - 7 }} transition={{ duration: reduce ? 0 : 0.6, ease: EASE }} textAnchor="end" className="ds-an-ref-label">
                Average {m.unit(avg)}
              </motion.text>
            </g>
          )}
          <motion.path
            className="ds-an-line"
            initial={{ pathLength: reduce ? 1 : 0, d: path(0, solidN) }}
            animate={{ pathLength: seen ? 1 : 0, d: path(0, solidN) }}
            transition={{ pathLength: { duration: 1, ease: EASE }, d: { duration: reduce ? 0 : 0.6, ease: EASE } }}
          />
          {last > 0 && <motion.path className="ds-an-line ds-an-line--part" initial={{ d: path(last - 1, months.length), opacity: reduce ? 1 : 0 }} animate={{ d: path(last - 1, months.length), opacity: seen ? 1 : 0 }} transition={{ duration: reduce ? 0 : 0.6, ease: EASE }} />}
          {vals.map((v, i) =>
            v === null ? null : (
              <motion.circle
                key={months[i]!.month}
                cx={x(i)}
                r={i === active ? 6.5 : i === bestAt ? 5.5 : 4}
                className={`ds-an-dot${i === bestAt ? " is-best" : ""}${i === last ? " is-part" : ""}`}
                initial={{ cy: y(v), opacity: reduce ? 1 : 0 }}
                animate={{ cy: y(v), opacity: seen ? 1 : 0 }}
                transition={{ cy: { duration: reduce ? 0 : 0.6, ease: EASE }, opacity: { duration: 0.3, delay: reduce ? 0 : 0.5 + i * 0.08 } }}
              />
            ),
          )}
          {bestAt >= 0 && best !== null && (
            <motion.text x={x(bestAt)} initial={{ y: y(best) + (m.better === "down" ? 24 : -13) }} animate={{ y: y(best) + (m.better === "down" ? 24 : -13) }} transition={{ duration: reduce ? 0 : 0.6, ease: EASE }} textAnchor={bestAt === 0 ? "start" : bestAt === months.length - 1 ? "end" : "middle"} className="ds-an-best-label">
              Best {m.unit(best)}
            </motion.text>
          )}
          {months.map((mo, i) => (
            <text key={`x-${mo.month}`} x={x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === months.length - 1 ? "end" : "middle"} className={active === i ? "ds-an-xlab ds-an-xlab--on" : "ds-an-xlab"}>
              {monthShort(mo.month)}
            </text>
          ))}
          {months.map((mo, i) => (
            <rect
              key={`hit-${mo.month}`}
              x={x(i) - plotW / Math.max(1, months.length - 1) / 2}
              y={PAD.t}
              width={plotW / Math.max(1, months.length - 1)}
              height={plotH}
              className="ds-an-hit"
              tabIndex={0}
              aria-label={`${monthLong(mo.month)}${i === last ? " so far" : ""}: ${vals[i] === null ? "no figure" : m.unit(vals[i]!)}`}
              onPointerEnter={() => setActive(i)}
              onPointerLeave={() => setActive(null)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
            />
          ))}
        </svg>
        {active !== null && (
          <Readout x={Math.min(Math.max(x(active), 80), w - 80)} y={a === null || a === undefined ? PAD.t + plotH / 2 : y(a) - 6}>
            <p className="ds-an-readout-title">
              {monthLong(months[active]!.month)}
              {active === last ? " so far" : ""}
            </p>
            <p className="ds-an-readout-value">{a === null || a === undefined ? "No figure" : m.unit(a)}</p>
          </Readout>
        )}
      </div>
    </div>
  );
}
