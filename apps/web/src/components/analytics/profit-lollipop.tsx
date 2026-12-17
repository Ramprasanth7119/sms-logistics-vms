"use client";

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import * as React from "react";
import { Segmented } from "@/components/ds/primitives";
import { EASE, pct, short, useSeen } from "./kit";

export type ProfitRow = { id: string; label: string; sub?: string | null; profit: number; marginPct: number | null; href: string };
type View = "best" | "weakest" | "fleets";

/**
 * Profit per truck or per fleet as lollipops: a stem from zero to the profit and a dot at its end,
 * losses to the left in red. Three views of the same question: who earns most, who least, which fleet.
 */
export function ProfitLollipop({ best, weakest, fleets }: { best: ProfitRow[]; weakest: ProfitRow[]; fleets: ProfitRow[] }) {
  const [view, setView] = React.useState<View>("best");
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const rows = view === "best" ? best : view === "weakest" ? weakest : fleets;
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.profit)));
  const neg = rows.some((r) => r.profit < 0);
  // With losses the zero sits a third of the way in; otherwise every stem starts at the left.
  const zero = neg ? 34 : 0;
  const scale = (v: number) => (v / max) * (v < 0 ? zero : 100 - zero);

  return (
    <div ref={ref} className="ds-an-pops">
      <Segmented
        id="profit-view"
        label="Show"
        value={view}
        onChange={setView}
        items={[
          { value: "best", label: "Best trucks" },
          { value: "weakest", label: "Weakest trucks" },
          { value: "fleets", label: "Fleets" },
        ]}
      />
      <AnimatePresence mode="wait" initial={false}>
        <motion.ol
          key={view}
          className="ds-an-pops-list"
          initial={{ opacity: 0, y: reduce ? 0 : 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: reduce ? 0 : -6 }}
          transition={{ duration: reduce ? 0 : 0.22, ease: EASE }}
        >
          {rows.length === 0 && <li className="ds-card-note">Nothing to rank in this period.</li>}
          {rows.map((r, i) => {
            const len = scale(r.profit);
            return (
              <li key={r.id}>
                <Link href={r.href} className="ds-an-pop" aria-label={`${r.label}${r.sub ? `, ${r.sub}` : ""}: profit ${short(r.profit)}${r.marginPct === null ? "" : `, margin ${pct(r.marginPct)}`}`}>
                  <span className="ds-an-pop-name">
                    {r.label}
                    {r.sub && <small>{r.sub}</small>}
                  </span>
                  <span className="ds-an-pop-track" aria-hidden="true">
                    {neg && <i className="ds-an-pop-zero" style={{ left: `${zero}%` }} />}
                    <motion.i
                      className={`ds-an-pop-stem${r.profit < 0 ? " is-loss" : ""}`}
                      style={{ left: `${r.profit < 0 ? zero + len : zero}%`, width: `${Math.abs(len)}%`, originX: r.profit < 0 ? 1 : 0 }}
                      initial={{ scaleX: reduce ? 1 : 0 }}
                      animate={{ scaleX: seen ? 1 : 0 }}
                      transition={{ duration: 0.7, delay: reduce ? 0 : 0.05 + i * 0.05, ease: EASE }}
                    />
                    <motion.i
                      className={`ds-an-pop-dot${r.profit < 0 ? " is-loss" : ""}${i === 0 && view !== "weakest" && r.profit > 0 ? " is-top" : ""}`}
                      style={{ left: `${zero + len}%` }}
                      initial={{ scale: reduce ? 1 : 0 }}
                      animate={{ scale: seen ? 1 : 0 }}
                      transition={{ duration: 0.3, delay: reduce ? 0 : 0.55 + i * 0.05, ease: EASE }}
                    />
                  </span>
                  <span className="ds-an-pop-value ds-num">
                    {short(r.profit)}
                    <small>{pct(r.marginPct)}</small>
                  </span>
                </Link>
              </li>
            );
          })}
        </motion.ol>
      </AnimatePresence>
    </div>
  );
}
