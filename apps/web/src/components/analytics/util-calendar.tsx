"use client";

import type { AnalyticsResponse } from "@vms/contracts";
import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { dayLong, EASE, monthShort, useSeen, useWidth } from "./kit";

type Day = AnalyticsResponse["utilization"][number];
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Monday-based weekday of a YYYY-MM-DD date (0 = Monday). */
const dowOf = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * Fleet utilisation as a calendar: one square per day, weeks across, the share of trucks on a trip as
 * five steps of the brand orange. Steps are cut at round shares of the period's own busiest day.
 */
export function UtilCalendar({ days }: { days: Day[] }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const [box, w] = useWidth<HTMLDivElement>(520);
  const reduce = useReducedMotion();
  const [hover, setHover] = React.useState<Day | null>(null);
  if (!days.length) return <p className="ds-card-note">No days in this period.</p>;

  const max = Math.max(...days.map((d) => d.pct));
  const step = max <= 25 ? 5 : max <= 50 ? 10 : 20;
  const cuts = [1, 2, 3, 4].map((i) => i * step);
  const level = (p: number) => (p <= 0 ? 0 : 1 + cuts.filter((c) => p >= c).length);
  const lead = dowOf(days[0]!.date);
  const weeks = Math.ceil((lead + days.length) / 7);
  // Squares sized to fill the card's width: 4px gaps, a 28px weekday column, 9 to 18px a square.
  const size = Math.max(9, Math.min(18, Math.floor((w - 28 - 4 * weeks) / weeks)));
  const cell = (i: number) => ({ col: Math.floor((lead + i) / 7), row: (lead + i) % 7 });
  // A month label over the first week that holds that month's 1st (or the first week shown).
  const labels = days.flatMap((d, i) => (i === 0 || d.date.endsWith("-01") ? [{ col: cell(i).col, text: monthShort(d.date.slice(0, 7)) }] : []));
  const avg = days.reduce((s, d) => s + d.pct, 0) / days.length;
  const busiest = days.reduce((b, d) => (d.pct > b.pct ? d : b), days[0]!);

  return (
    <div ref={ref} className="ds-an-cal">
      <div className="ds-an-cal-head">
        <p className="ds-an-figure ds-num">
          {avg.toFixed(0)}
          <span>%</span>
        </p>
        <p className="ds-an-cal-note">
          {hover ? (
            <>
              <strong>{dayLong(hover.date)}</strong>: {hover.pct.toFixed(1)}% of trucks on a trip
            </>
          ) : (
            <>
              of trucks on a trip on an average day. Busiest: <strong>{dayLong(busiest.date)}</strong>, {busiest.pct.toFixed(0)}%.
            </>
          )}
        </p>
      </div>
      <div ref={box} className="ds-an-cal-scroll">
        <div className="ds-an-cal-grid" style={{ gridTemplateColumns: `28px repeat(${weeks}, ${size}px)`, gridTemplateRows: `18px repeat(7, ${size}px)` }}>
          {labels.map((l) => (
            <span key={`${l.col}-${l.text}`} className="ds-an-cal-month" style={{ gridColumn: l.col + 2, gridRow: 1 }}>
              {l.text}
            </span>
          ))}
          {DOW.map((d, r) => (
            <span key={d} className="ds-an-cal-dow" style={{ gridColumn: 1, gridRow: r + 2 }}>
              {r % 2 === 0 ? d : ""}
            </span>
          ))}
          {days.map((d, i) => {
            const { col, row } = cell(i);
            return (
              <motion.span
                key={d.date}
                className={`ds-an-cal-cell ds-an-l${level(d.pct)}${hover?.date === d.date ? " is-on" : ""}`}
                style={{ gridColumn: col + 2, gridRow: row + 2 }}
                initial={{ opacity: reduce ? 1 : 0, scale: reduce ? 1 : 0.5 }}
                animate={{ opacity: seen ? 1 : 0, scale: seen ? 1 : 0.5 }}
                transition={{ duration: 0.3, delay: reduce ? 0 : (col + row) * 0.018, ease: EASE }}
                tabIndex={0}
                aria-label={`${dayLong(d.date)}: ${d.pct.toFixed(1)} percent of trucks on a trip`}
                onPointerEnter={() => setHover(d)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(d)}
                onBlur={() => setHover(null)}
              />
            );
          })}
        </div>
      </div>
      <ul className="ds-an-cal-key" aria-label="Share of trucks on a trip">
        <li><i className="ds-an-cal-cell ds-an-l0" aria-hidden="true" />None</li>
        {[1, 2, 3, 4, 5].map((l) => (
          <li key={l}>
            <i className={`ds-an-cal-cell ds-an-l${l}`} aria-hidden="true" />
            {l === 1 ? `Under ${cuts[0]}%` : l === 5 ? `${cuts[3]}% and over` : `${cuts[l - 2]}–${cuts[l - 1]}%`}
          </li>
        ))}
      </ul>
    </div>
  );
}
