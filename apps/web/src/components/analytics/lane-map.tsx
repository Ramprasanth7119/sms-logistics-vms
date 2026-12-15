"use client";

import type { AnalyticsResponse } from "@vms/contracts";
import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { FIELD, place, x as mx, y as my } from "@/components/dashboard/route-map";
import { EASE, pct, short, useSeen, useWidth } from "./kit";

type Route = AnalyticsResponse["routes"][number];
type Drawn = Route & { i: number; d: string; ax: number; ay: number; bx: number; by: number };

const MAP_H = 400;
/** Margin bands on the dark map: the brighter the lane, the more of its freight it keeps. */
const band = (m: number | null) => (m === null ? "none" : m < 0 ? "loss" : m < 25 ? "lo" : m < 40 ? "mid" : "hi");
const BANDS = [
  { key: "hi", label: "40% and over" },
  { key: "mid", label: "25 to 40%" },
  { key: "lo", label: "Under 25%" },
  { key: "loss", label: "Loss" },
] as const;
const laneName = (r: Route) => `${place(r.from)} → ${place(r.to)}`;

/**
 * The busiest lanes on the map of Tamil Nadu: each lane is a bowed line from loading point to
 * destination, as thick as its trips and as bright as its margin, with the same lanes listed beside
 * it. Pointing at either lights the lane in both.
 */
export function LaneMap({ routes }: { routes: Route[] }) {
  const [box, pw] = useWidth<HTMLDivElement>(520);
  const [seenRef, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [hover, setHover] = React.useState<number | null>(null);
  const maxTrips = Math.max(1, ...routes.map((r) => r.trips));

  const placed = routes.flatMap((r, i) => (r.fromAt && r.toAt ? [{ r, i }] : []));
  const xs = placed.flatMap(({ r }) => [mx(r.fromAt!.lng), mx(r.toAt!.lng)]);
  const ys = placed.flatMap(({ r }) => [my(r.fromAt!.lat), my(r.toAt!.lat)]);
  // Framed on the lanes, padded, and widened to the panel's shape so the map fills it.
  const pad = 34;
  let vw = (xs.length ? Math.max(...xs) - Math.min(...xs) : 200) + pad * 2;
  let vh = (ys.length ? Math.max(...ys) - Math.min(...ys) : 200) + pad * 2;
  const aspect = pw / MAP_H;
  if (vw / vh < aspect) vw = vh * aspect;
  else vh = vw / aspect;
  const cx = xs.length ? (Math.max(...xs) + Math.min(...xs)) / 2 : 150;
  const cy = ys.length ? (Math.max(...ys) + Math.min(...ys)) / 2 : 150;
  const k = vw / pw; // map units per screen pixel: strokes and text stay one size on screen

  const drawn: Drawn[] = placed.map(({ r, i }) => {
    const ax = mx(r.fromAt!.lng);
    const ay = my(r.fromAt!.lat);
    const bx = mx(r.toAt!.lng);
    const by = my(r.toAt!.lat);
    // Bow each lane to the left of its direction, so a lane and its return trip sit apart.
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const bow = Math.min(0.22 * len, 40);
    const qx = (ax + bx) / 2 + ((by - ay) / len) * bow;
    const qy = (ay + by) / 2 - ((bx - ax) / len) * bow;
    return { ...r, i, ax, ay, bx, by, d: `M${ax.toFixed(1)} ${ay.toFixed(1)}Q${qx.toFixed(1)} ${qy.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}` };
  });
  const order = [...drawn].sort((a, b) => a.trips - b.trips); // thin lanes underneath
  const ends = new Map<string, { x: number; y: number; name: string; trips: number }>();
  for (const l of drawn) {
    for (const [px, py, name] of [[l.ax, l.ay, l.from], [l.bx, l.by, l.to]] as const) {
      const key = `${px.toFixed(0)}:${py.toFixed(0)}`;
      const e = ends.get(key) ?? { x: px, y: py, name, trips: 0 };
      e.trips += l.trips;
      ends.set(key, e);
    }
  }
  const named = [...ends.values()].sort((a, b) => b.trips - a.trips).slice(0, 4);
  const lit = hover === null ? null : drawn.find((l) => l.i === hover) ?? null;

  return (
    <div ref={seenRef} className="ds-an-lanes">
      <div ref={box} className="ds-an-lanemap">
        <svg viewBox={`${cx - vw / 2} ${cy - vh / 2} ${vw} ${vh}`} width="100%" height={MAP_H} role="img" aria-label={`Map of the ${drawn.length} busiest lanes in Tamil Nadu, line width by trips and brightness by margin`}>
          <path d={FIELD.sea} className="ds-map-sea" />
          <path d={FIELD.land} className="ds-map-land" />
          {order.map((l, n) => (
            <motion.path
              key={`${l.from}-${l.to}`}
              d={l.d}
              className={`ds-an-lane ds-an-lane--${band(l.marginPct)}${hover !== null && hover !== l.i ? " is-dim" : ""}${hover === l.i ? " is-on" : ""}`}
              style={{ strokeWidth: (1.4 + 6.5 * Math.sqrt(l.trips / maxTrips)) * k }}
              initial={{ pathLength: reduce ? 1 : 0 }}
              animate={{ pathLength: seen ? 1 : 0 }}
              transition={{ duration: 1, delay: reduce ? 0 : 0.15 + (order.length - n) * 0.07, ease: EASE }}
              onPointerEnter={() => setHover(l.i)}
              onPointerLeave={() => setHover(null)}
            />
          ))}
          {!reduce &&
            seen &&
            [...drawn]
              .sort((a, b) => b.trips - a.trips)
              .slice(0, 5)
              .map((l, n) => (
                <circle key={`truck-${l.i}`} r={3.2 * k} className="ds-an-lane-truck">
                  <animateMotion dur={`${5 + n * 1.3}s`} begin={`${1.4 + n * 0.5}s`} repeatCount="indefinite" path={l.d} />
                </circle>
              ))}
          {[...ends.values()].map((e) => (
            <circle key={`${e.x}:${e.y}`} cx={e.x} cy={e.y} r={(2.6 + 2.4 * Math.sqrt(e.trips / (maxTrips * 2))) * k} className="ds-an-lane-end" />
          ))}
          {(lit ? [{ x: lit.ax, y: lit.ay, name: lit.from }, { x: lit.bx, y: lit.by, name: lit.to }] : named).map((e) => {
            const right = e.x < cx + vw * 0.15;
            return (
              <text key={`${e.name}-${e.x}`} x={e.x + (right ? 9 : -9) * k} y={e.y + 4 * k} textAnchor={right ? "start" : "end"} className="ds-map-label ds-an-lane-label" style={{ fontSize: 12 * k }}>
                {place(e.name)}
              </text>
            );
          })}
        </svg>
        <ul className="ds-an-lanekey" aria-label="Margin">
          {BANDS.filter((b) => drawn.some((l) => band(l.marginPct) === b.key)).map((b) => (
            <li key={b.key}>
              <i className={`ds-an-lanekey-mark ds-an-lane--${b.key}`} aria-hidden="true" />
              {b.label}
            </li>
          ))}
        </ul>
      </div>
      <ol className="ds-an-lanelist" data-testid="route-matrix" aria-label="Busiest lanes">
        {routes.map((r, i) => (
          <li key={`${r.from}-${r.to}`}>
            <button
              type="button"
              className={`ds-an-lanerow${hover === i ? " is-on" : ""}`}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              aria-label={`${laneName(r)}: ${r.trips} trips, revenue ${short(r.revenue)}, profit ${short(r.profit)}, margin ${pct(r.marginPct, 1)}`}
            >
              <span className="ds-an-lanerow-name">
                <i className={`ds-an-lanekey-mark ds-an-lane--${band(r.marginPct)}`} aria-hidden="true" />
                {laneName(r)}
              </span>
              <span className="ds-an-lanerow-bar" aria-hidden="true">
                <motion.i
                  initial={{ scaleX: reduce ? 1 : 0 }}
                  animate={{ scaleX: seen ? r.trips / maxTrips : 0 }}
                  transition={{ duration: 0.8, delay: reduce ? 0 : 0.2 + i * 0.04, ease: EASE }}
                />
              </span>
              <span className="ds-an-lanerow-trips ds-num">{r.trips}</span>
              <span className={`ds-an-lanerow-margin ds-num${(r.marginPct ?? 0) < 0 ? " is-loss" : ""}`}>{pct(r.marginPct)}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
