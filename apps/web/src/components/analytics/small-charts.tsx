"use client";

import type { AnalyticsResponse } from "@vms/contracts";
import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { dayShort, EASE, monthLong, monthShort, short, useSeen } from "./kit";

/* ------------------------------------------------------------------ fuel anomalies */

type Week = AnalyticsResponse["fuelAnomalies"][number];
const KINDS = [
  { key: "billWithoutRefill", label: "Bill, no fuel seen", mark: "ds-an-mk-bill" },
  { key: "drop", label: "Sudden drop", mark: "ds-an-mk-drop" },
  { key: "refillWithoutBill", label: "Fuel seen, no bill", mark: "ds-an-mk-refill" },
] as const;

/** Monday of the week holding a YYYY-MM-DD date. */
function monday(d: string): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

/**
 * Fuel anomalies as marks, one per event, stacked in the week it was found. Every week of the period
 * has its column, so a quiet week shows as empty rather than missing.
 */
export function AnomalyDots({ weeks, from, to }: { weeks: Week[]; from: string; to: string }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [hover, setHover] = React.useState<string | null>(null);
  const byWeek = new Map(weeks.map((w) => [w.week, w]));
  const all: string[] = [];
  for (let d = monday(from); d <= to; ) {
    all.push(d);
    const t = new Date(`${d}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() + 7);
    d = t.toISOString().slice(0, 10);
  }
  const total = weeks.reduce((s, w) => s + w.drop + w.refillWithoutBill + w.billWithoutRefill, 0);
  const tallest = Math.max(6, ...weeks.map((w) => w.drop + w.refillWithoutBill + w.billWithoutRefill));
  const counts = KINDS.map((k) => weeks.reduce((s, w) => s + w[k.key], 0));
  const h = hover ? byWeek.get(hover) : null;

  return (
    <div ref={ref} className="ds-an-anom">
      <div className="ds-an-cal-head">
        <p className="ds-an-figure ds-num">{total}</p>
        <p className="ds-an-cal-note">
          {hover ? (
            <>
              Week of <strong>{dayShort(hover)}</strong>: {h ? KINDS.map((k) => `${h[k.key]} ${k.label.toLowerCase()}`).join(", ") : "none"}
            </>
          ) : (
            <>anomalies in the fuel records, by the week they were found.</>
          )}
        </p>
      </div>
      <div className="ds-an-anom-plot" style={{ ["--rows" as string]: tallest }}>
        {all.map((wk, c) => {
          const w = byWeek.get(wk);
          const marks = w ? KINDS.flatMap((k) => Array.from({ length: w[k.key] }, () => k.mark)) : [];
          return (
            <div
              key={wk}
              className={`ds-an-anom-col${hover === wk ? " is-on" : ""}`}
              tabIndex={0}
              aria-label={`Week of ${dayShort(wk)}: ${w ? KINDS.map((k) => `${w[k.key]} ${k.label}`).join(", ") : "no anomalies"}`}
              onPointerEnter={() => setHover(wk)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(wk)}
              onBlur={() => setHover(null)}
            >
              {marks.map((m, i) => (
                <motion.i
                  key={i}
                  className={`ds-an-mk ${m}`}
                  initial={{ opacity: reduce ? 1 : 0, y: reduce ? 0 : -14 }}
                  animate={{ opacity: seen ? 1 : 0, y: seen ? 0 : -14 }}
                  transition={{ duration: 0.35, delay: reduce ? 0 : 0.1 + c * 0.025 + i * 0.05, ease: EASE }}
                />
              ))}
              {(c === 0 || Number(wk.slice(8, 10)) <= 7) && <span className="ds-an-anom-x">{monthShort(wk.slice(0, 7))}</span>}
            </div>
          );
        })}
      </div>
      <ul className="ds-an-cal-key" aria-label="Kinds">
        {KINDS.map((k, i) => (
          <li key={k.key}>
            <i className={`ds-an-mk ${k.mark}`} aria-hidden="true" />
            {k.label} <span className="ds-an-muted ds-num">{counts[i]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ workshop spend */

/**
 * Workshop spend (services, repairs, tyres) per month as columns, each labelled with its amount;
 * the month still running is hatched. Months with nothing posted show a zero, not a gap.
 */
export function SpendColumns({ months, partial }: { months: { month: string; amount: number }[]; partial: string | null }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const max = Math.max(1, ...months.map((m) => m.amount));
  const total = months.reduce((s, m) => s + m.amount, 0);
  const full = months.filter((m) => m.month !== partial);
  const avg = full.length ? full.reduce((s, m) => s + m.amount, 0) / full.length : null;
  return (
    <div ref={ref} className="ds-an-spend">
      <div className="ds-an-cal-head">
        <p className="ds-an-figure ds-num">{short(total)}</p>
        <p className="ds-an-cal-note">{avg === null ? "spent at the workshop in this period." : <>spent at the workshop, about <strong>{short(avg)}</strong> in a full month.</>}</p>
      </div>
      <ol className="ds-an-spend-cols" aria-label="Workshop spend per month">
        {months.map((m, i) => {
          const part = m.month === partial;
          return (
            <li key={m.month} aria-label={`${monthLong(m.month)}${part ? " so far" : ""}: ${short(m.amount)}`}>
              <span className="ds-an-spend-val ds-num">{m.amount ? short(m.amount, 1) : "₹0"}</span>
              <span className="ds-an-spend-bar">
                <motion.i
                  className={part ? "is-part" : undefined}
                  style={{ height: `${Math.max(m.amount ? 3 : 0, (m.amount / max) * 100)}%`, originY: 1 }}
                  initial={{ scaleY: reduce ? 1 : 0 }}
                  animate={{ scaleY: seen ? 1 : 0 }}
                  transition={{ duration: 0.6, delay: reduce ? 0 : 0.08 + i * 0.06, ease: EASE }}
                />
              </span>
              <span className="ds-an-xlab-html">
                {monthShort(m.month)}
                {part ? " so far" : ""}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
