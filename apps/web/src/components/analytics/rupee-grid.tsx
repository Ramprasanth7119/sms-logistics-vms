"use client";

import type { AnalyticsResponse } from "@vms/contracts";
import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { EASE, short, useSeen } from "./kit";

type Step = AnalyticsResponse["waterfall"][number];
type Part = { key: string; label: string; amount: number; cells: number; tone: string };

/** Costs take ink shades from dark to light in order of size; profit is the one orange block. */
const INK = ["ds-an-c1", "ds-an-c2", "ds-an-c3", "ds-an-c4", "ds-an-c5"];
const MAX_COSTS = 5;

/** Largest-remainder rounding, so the cells always add up to exactly 100. */
function toCells(values: number[], total: number): number[] {
  const raw = values.map((v) => (v / total) * 100);
  const cells = raw.map(Math.floor);
  let left = 100 - cells.reduce((s, c) => s + c, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    cells[i]! += 1;
    left -= 1;
  }
  return cells;
}

/**
 * Where every ₹100 of revenue goes: a 10 × 10 field of rupees, coloured by the cost that takes them and,
 * at the end, the profit kept. Built from the profit waterfall (revenue, each expense, profit).
 */
export function RupeeGrid({ steps }: { steps: Step[] }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [hover, setHover] = React.useState<string | null>(null);
  const revenue = Number(steps.find((s) => s.kind === "revenue")?.amount ?? 0);
  const profit = Number(steps.find((s) => s.kind === "profit")?.amount ?? 0);
  const costs = steps.filter((s) => s.kind === "expense").map((s) => ({ label: s.label, amount: Number(s.amount) }));

  if (revenue <= 0) return <p className="ds-card-note" data-testid="profit-waterfall">No revenue was posted in this period, so there is nothing to divide.</p>;

  const head = costs.slice(0, MAX_COSTS - 1);
  const rest = costs.slice(MAX_COSTS - 1);
  const shown = rest.length > 1 ? [...head, { label: `${rest.length} other costs`, amount: rest.reduce((s, c) => s + c.amount, 0) }] : costs;
  // A loss: the costs fill the field and the overrun is said in words, not drawn past 100.
  const base = profit < 0 ? shown.reduce((s, c) => s + c.amount, 0) : revenue;
  const values = [...shown.map((c) => c.amount), Math.max(0, profit)];
  const cells = toCells(values, base);
  const parts: Part[] = [
    ...shown.map((c, i) => ({ key: `c${i}`, label: c.label, amount: c.amount, cells: cells[i]!, tone: INK[Math.min(i, INK.length - 1)]! })),
    { key: "profit", label: profit < 0 ? "Loss" : "Profit kept", amount: profit, cells: cells.at(-1)!, tone: "ds-an-cp" },
  ];
  // The field is filled column by column, so each part reads as one block.
  const owner: Part[] = parts.flatMap((p) => Array.from({ length: p.cells }, () => p));

  return (
    <div ref={ref} className="ds-an-rupee" data-testid="profit-waterfall">
      <div className="ds-an-rupee-field" role="img" aria-label={parts.map((p) => `${p.label} ${p.cells} of every 100 rupees`).join(", ")}>
        {owner.map((p, i) => {
          const col = Math.floor(i / 10);
          const row = i % 10;
          return (
            <motion.span
              key={i}
              className={`ds-an-cell ${p.tone}${hover && hover !== p.key ? " is-dim" : ""}${hover === p.key ? " is-on" : ""}`}
              style={{ gridColumn: col + 1, gridRow: 10 - row }}
              initial={{ opacity: reduce ? 1 : 0, scale: reduce ? 1 : 0.4 }}
              animate={{ opacity: seen ? 1 : 0, scale: seen ? 1 : 0.4 }}
              transition={{ duration: 0.32, delay: reduce ? 0 : 0.1 + i * 0.012, ease: EASE }}
              onPointerEnter={() => setHover(p.key)}
              onPointerLeave={() => setHover(null)}
            />
          );
        })}
      </div>
      <ul className="ds-an-rupee-list">
        {parts.map((p) => (
          <li key={p.key}>
            <button
              type="button"
              className={`ds-an-rupee-row${hover === p.key ? " is-on" : ""}`}
              onPointerEnter={() => setHover(p.key)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(p.key)}
              onBlur={() => setHover(null)}
              aria-label={`${p.label}: ₹${p.cells} of every ₹100, ${short(p.amount)}`}
            >
              <i className={`ds-an-swatch ${p.tone}`} aria-hidden="true" />
              <span className="ds-an-rupee-name">{p.label}</span>
              <span className="ds-an-rupee-share ds-num">₹{p.cells}</span>
              <span className="ds-an-rupee-amt ds-num">{short(p.amount)}</span>
            </button>
          </li>
        ))}
      </ul>
      {profit < 0 && <p className="ds-card-note">Costs were {short(-profit)} more than revenue in this period.</p>}
    </div>
  );
}
