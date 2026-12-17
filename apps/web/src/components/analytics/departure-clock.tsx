"use client";

import type { AnalyticsResponse } from "@vms/contracts";
import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { Segmented } from "@/components/ds/primitives";
import { EASE, n0, useSeen } from "./kit";

type Departure = AnalyticsResponse["departures"][number];
type Days = "all" | "weekdays" | "weekend";

const SIZE = 300;
const C = SIZE / 2;
const R0 = 62; // inner ring
const R1 = 132; // longest spoke
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** Polar point: hour 0 at the top, clockwise like a clock face. */
function at(hour: number, r: number): [number, number] {
  const a = (hour / 24) * Math.PI * 2 - Math.PI / 2;
  return [C + Math.cos(a) * r, C + Math.sin(a) * r];
}

/** One wedge of the ring, from hour h to h + 1, between two radii, with a small gap either side. */
function wedge(h: number, r0: number, r1: number): string {
  const g = 0.09;
  const [ax, ay] = at(h + g, r0);
  const [bx, by] = at(h + g, r1);
  const [cx, cy] = at(h + 1 - g, r1);
  const [dx, dy] = at(h + 1 - g, r0);
  return `M${ax} ${ay}L${bx} ${by}A${r1} ${r1} 0 0 1 ${cx} ${cy}L${dx} ${dy}A${r0} ${r0} 0 0 0 ${ax} ${ay}Z`;
}

/** A band of the ring from hour h0 to h1 (h1 may pass midnight: 20 → 30 is 20:00 to 06:00). */
function arcBand(h0: number, h1: number, r0: number, r1: number): string {
  const large = h1 - h0 > 12 ? 1 : 0;
  const [ax, ay] = at(h0, r0);
  const [bx, by] = at(h0, r1);
  const [cx, cy] = at(h1, r1);
  const [dx, dy] = at(h1, r0);
  return `M${ax} ${ay}L${bx} ${by}A${r1} ${r1} 0 ${large} 1 ${cx} ${cy}L${dx} ${dy}A${r0} ${r0} 0 ${large} 0 ${ax} ${ay}Z`;
}

/**
 * When the trucks set off, as a 24-hour clock: each hour's wedge reaches out as far as the trips that
 * started in it. The night hours sit on a darker ring. Weekdays and the weekend can be told apart.
 */
export function DepartureClock({ departures }: { departures: Departure[] }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [days, setDays] = React.useState<Days>("all");
  const [hover, setHover] = React.useState<number | null>(null);
  const keep = (d: Departure) => (days === "all" ? true : days === "weekend" ? d.dow >= 5 : d.dow < 5);
  const byHour = Array.from({ length: 24 }, (_, h) => departures.filter((d) => d.hour === h && keep(d)).reduce((s, d) => s + d.trips, 0));
  const total = byHour.reduce((s, n) => s + n, 0);
  const max = Math.max(1, ...byHour);
  const peak = byHour.indexOf(Math.max(...byHour));
  const night = byHour.filter((_, h) => h >= 20 || h < 6).reduce((s, n) => s + n, 0);
  const shown = hover ?? peak;

  return (
    <div ref={ref} className="ds-an-clock">
      <Segmented
        id="departure-days"
        label="Days"
        value={days}
        onChange={setDays}
        items={[
          { value: "all", label: "Every day" },
          { value: "weekdays", label: "Mon to Fri" },
          { value: "weekend", label: "Sat, Sun" },
        ]}
      />
      {total === 0 ? (
        <p className="ds-card-note" style={{ marginTop: 18 }}>No trips set off on these days in this period.</p>
      ) : (
        <div className="ds-an-clock-body">
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="ds-an-clock-svg" role="img" aria-label={`Trips by departure hour: most leave at ${hh(peak)}, ${byHour[peak]} trips; ${Math.round((night / total) * 100)} percent leave between 20:00 and 06:00`}>
            <circle cx={C} cy={C} r={R1 + 6} className="ds-an-clock-face" />
            {/* Night, 20:00 to 06:00, on a darker band */}
            <path d={arcBand(20, 30, R0 - 10, R1 + 6)} className="ds-an-clock-night" />
            {byHour.map((n, h) => {
              const r = R0 + (R1 - R0) * Math.sqrt(n / max);
              return (
                <motion.path
                  key={`${days}-${h}`}
                  d={wedge(h, R0, n ? Math.max(r, R0 + 3) : R0 + 1.5)}
                  className={`ds-an-spoke${h === peak ? " is-peak" : ""}${hover === h ? " is-on" : ""}${n === 0 ? " is-empty" : ""}`}
                  initial={{ opacity: reduce ? 1 : 0, scale: reduce ? 1 : 0.6 }}
                  animate={{ opacity: seen ? 1 : 0, scale: seen ? 1 : 0.6 }}
                  transition={{ duration: 0.5, delay: reduce ? 0 : 0.05 + h * 0.03, ease: EASE }}
                  style={{ transformOrigin: `${C}px ${C}px` }}
                  tabIndex={0}
                  aria-label={`${hh(h)} to ${hh((h + 1) % 24)}: ${n} trips`}
                  onPointerEnter={() => setHover(h)}
                  onPointerLeave={() => setHover(null)}
                  onFocus={() => setHover(h)}
                  onBlur={() => setHover(null)}
                />
              );
            })}
            {[0, 6, 12, 18].map((h) => {
              const [x, y] = at(h, R1 + 20);
              return (
                <text key={h} x={x} y={y + 4} textAnchor="middle" className="ds-an-clock-hour">
                  {hh(h)}
                </text>
              );
            })}
            <text x={C} y={C - 6} textAnchor="middle" className="ds-an-clock-big">
              {hh(shown)}
            </text>
            <text x={C} y={C + 16} textAnchor="middle" className="ds-an-clock-small">
              {n0(byHour[shown]!)} {byHour[shown] === 1 ? "trip" : "trips"}
            </text>
          </svg>
          <dl className="ds-an-clock-facts">
            <div>
              <dt>Busiest hour</dt>
              <dd className="ds-num">
                {hh(peak)} <span className="ds-an-muted">{Math.round((byHour[peak]! / total) * 100)}% of trips</span>
              </dd>
            </div>
            <div>
              <dt>Leave at night</dt>
              <dd className="ds-num">
                {Math.round((night / total) * 100)}% <span className="ds-an-muted">20:00 to 06:00</span>
              </dd>
            </div>
            <div>
              <dt>Trips counted</dt>
              <dd className="ds-num">{n0(total)}</dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}
