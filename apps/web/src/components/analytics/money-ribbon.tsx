"use client";

import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { EASE, monthLong, monthShort, niceScale, pct, Readout, short, useSeen, useWidth } from "./kit";

export type MoneyMonth = { month: string; revenue: number; expenses: number; profit: number };

const H = 380;
const PAD = { t: 10, r: 8, b: 30, l: 62 };

/**
 * Money in above one zero line, money out below it, on one scale; profit is the line through the
 * months. The month still running is hatched and its profit segment dashed: it is not a fact yet.
 */
export function MoneyRibbon({ months, partial }: { months: MoneyMonth[]; partial: string | null }) {
  const [box, w] = useWidth<HTMLDivElement>(720);
  const [seenRef, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [active, setActive] = React.useState<number | null>(null);

  const maxIn = Math.max(1, ...months.map((m) => m.revenue), ...months.map((m) => m.profit));
  const maxOut = Math.max(1, ...months.map((m) => m.expenses), ...months.map((m) => -m.profit));
  const step = niceScale(Math.max(maxIn, maxOut), 0, 3).ticks[1]!;
  const up = Math.ceil(maxIn / step) * step;
  const down = Math.ceil(maxOut / step) * step;
  const plotH = H - PAD.t - PAD.b;
  const plotW = Math.max(120, w - PAD.l - PAD.r);
  const zero = PAD.t + (plotH * up) / (up + down);
  const y = (v: number) => zero - (v / (up + down)) * plotH;
  const band = plotW / Math.max(1, months.length);
  const colW = Math.min(46, band * 0.46);
  const cx = (i: number) => PAD.l + band * i + band / 2;
  const ticks: number[] = [];
  for (let v = -down; v <= up + 1e-6; v += step) ticks.push(Math.round(v));

  const pts = months.map((m, i) => [cx(i), y(m.profit)] as const);
  const last = partial && months.at(-1)?.month === partial ? months.length - 1 : -1;
  const solid = pts.slice(0, last > 0 ? last : pts.length);
  const line = (p: readonly (readonly [number, number])[]) => p.map(([x, yy], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${yy.toFixed(1)}`).join("");
  const a = active === null ? null : months[active]!;

  return (
    <div ref={seenRef} className="ds-an-plot">
      <div ref={box} style={{ position: "relative" }}>
        <svg width={w} height={H} role="img" aria-label={`Revenue and expenses per month, with profit, from ${monthLong(months[0]!.month)} to ${monthLong(months.at(-1)!.month)}`} className="ds-an-svg">
          <defs>
            <pattern id="ribbon-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" className="ds-an-hatch-bg" />
              <rect width="2.4" height="6" className="ds-an-hatch-fg" />
            </pattern>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={y(t)} y2={y(t)} className={t === 0 ? "ds-an-zero" : "ds-an-grid"} />
              <text x={PAD.l - 12} y={y(t) + 4} textAnchor="end" className="ds-an-tick">
                {t === 0 ? "0" : short(Math.abs(t), 0)}
              </text>
            </g>
          ))}
          {months.map((m, i) => {
            const isPart = i === last;
            const delay = reduce ? 0 : 0.08 + i * 0.06;
            return (
              <g key={m.month} className={active !== null && active !== i ? "ds-an-dim" : undefined}>
                {active === i && <rect x={cx(i) - band / 2 + 4} y={PAD.t} width={band - 8} height={plotH} rx={10} className="ds-an-band" />}
                <motion.rect
                  x={cx(i) - colW / 2}
                  y={y(m.revenue)}
                  width={colW}
                  height={Math.max(0, zero - y(m.revenue))}
                  rx={6}
                  className={isPart ? "ds-an-in ds-an-in--part" : "ds-an-in"}
                  fill={isPart ? "url(#ribbon-hatch)" : undefined}
                  style={{ transformBox: "fill-box", originY: 1 }}
                  initial={{ scaleY: reduce ? 1 : 0 }}
                  animate={{ scaleY: seen ? 1 : 0 }}
                  transition={{ duration: 0.7, delay, ease: EASE }}
                />
                <motion.rect
                  x={cx(i) - colW / 2}
                  y={zero}
                  width={colW}
                  height={Math.max(0, y(-m.expenses) - zero)}
                  rx={6}
                  className={isPart ? "ds-an-out ds-an-out--part" : "ds-an-out"}
                  style={{ transformBox: "fill-box", originY: 0 }}
                  initial={{ scaleY: reduce ? 1 : 0 }}
                  animate={{ scaleY: seen ? 1 : 0 }}
                  transition={{ duration: 0.7, delay: delay + 0.05, ease: EASE }}
                />
                <text x={cx(i)} y={H - 8} textAnchor="middle" className={active === i ? "ds-an-xlab ds-an-xlab--on" : "ds-an-xlab"}>
                  {monthShort(m.month)}
                  {isPart ? " so far" : ""}
                </text>
              </g>
            );
          })}
          <motion.path
            d={line(solid)}
            className="ds-an-profit"
            initial={{ pathLength: reduce ? 1 : 0 }}
            animate={{ pathLength: seen ? 1 : 0 }}
            transition={{ duration: 1.1, delay: reduce ? 0 : 0.45, ease: EASE }}
          />
          {last > 0 && (
            <motion.path
              d={line(pts.slice(last - 1))}
              className="ds-an-profit ds-an-profit--part"
              initial={{ opacity: reduce ? 1 : 0 }}
              animate={{ opacity: seen ? 1 : 0 }}
              transition={{ duration: 0.4, delay: reduce ? 0 : 1.4 }}
            />
          )}
          {pts.map(([x, yy], i) => (
            <motion.circle
              key={months[i]!.month}
              cx={x}
              cy={yy}
              r={active === i ? 6 : 4}
              className={i === last ? "ds-an-profit-dot ds-an-profit-dot--part" : "ds-an-profit-dot"}
              initial={{ scale: reduce ? 1 : 0 }}
              animate={{ scale: seen ? 1 : 0 }}
              transition={{ duration: 0.35, delay: reduce ? 0 : 0.55 + i * 0.12, ease: EASE }}
              style={{ transformBox: "fill-box", originX: 0.5, originY: 0.5 }}
            />
          ))}
          {months.map((m, i) => (
            <rect
              key={`hit-${m.month}`}
              x={cx(i) - band / 2}
              y={PAD.t}
              width={band}
              height={plotH + PAD.b}
              className="ds-an-hit"
              tabIndex={0}
              aria-label={`${monthLong(m.month)}${i === last ? " so far" : ""}: revenue ${short(m.revenue)}, expenses ${short(m.expenses)}, profit ${short(m.profit)}`}
              onPointerEnter={() => setActive(i)}
              onPointerLeave={() => setActive(null)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
            />
          ))}
        </svg>
        {a && active !== null && (
          <Readout x={Math.min(Math.max(cx(active), 110), w - 110)} y={Math.max(54, y(a.revenue) - 4)}>
            <p className="ds-an-readout-title">
              {monthLong(a.month)}
              {active === last ? " so far" : ""}
            </p>
            <dl className="ds-an-readout-grid">
              <dt><i className="ds-an-key ds-an-key--in" />Revenue</dt>
              <dd>{short(a.revenue)}</dd>
              <dt><i className="ds-an-key ds-an-key--out" />Expenses</dt>
              <dd>{short(a.expenses)}</dd>
              <dt><i className="ds-an-key ds-an-key--profit" />Profit</dt>
              <dd>
                {short(a.profit)} <span className="ds-an-muted">{pct(a.revenue ? (a.profit / a.revenue) * 100 : null)}</span>
              </dd>
            </dl>
          </Readout>
        )}
      </div>
    </div>
  );
}
