"use client";

import { motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { niceScale, pct, Readout, useSeen, useWidth } from "./kit";

export type DriverPoint = { id: string | null; name: string; trips: number; onTimePct: number | null; eventsPer1000Km: number; score: number };

const H = 400;
const PAD = { t: 30, r: 16, b: 36, l: 44 };
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const title = (name: string) => name.split(/\s+/).map((w) => (w.length <= 2 ? w : w[0] + w.slice(1).toLowerCase())).join(" ");

/**
 * Drivers on two axes that matter to the office: on-time arrivals across, safety events per 1,000 km
 * down (fewer is higher), each dot as big as the driver's trips. The dashed lines are the medians, so
 * the four corners read as kinds of driver. The best five by score are listed beside it.
 */
export function DriverQuadrant({ drivers, hrefFor }: { drivers: DriverPoint[]; hrefFor: (id: string) => string }) {
  const router = useRouter();
  const [box, w] = useWidth<HTMLDivElement>(520);
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [hover, setHover] = React.useState<number | null>(null);
  const pts = drivers.filter((d) => d.onTimePct !== null);
  if (!pts.length) return <p className="ds-card-note" data-testid="driver-ranking">No driver has two completed trips with arrival times in this period.</p>;

  const xLo = Math.min(80, Math.floor(Math.min(...pts.map((d) => d.onTimePct!)) / 10) * 10);
  const xs = niceScale(100, xLo, 4);
  const ys = niceScale(Math.max(0.5, ...pts.map((d) => d.eventsPer1000Km)), 0, 3);
  const plotW = Math.max(140, w - PAD.l - PAD.r);
  const plotH = H - PAD.t - PAD.b;
  // 16px inside the frame on every side, so a dot on a limit (100%, 0 events) is not cut by the edge.
  const IN = 16;
  const x = (v: number) => PAD.l + IN + ((v - xs.lo) / (xs.hi - xs.lo)) * (plotW - IN * 2);
  const y = (v: number) => PAD.t + IN + (v / ys.hi) * (plotH - IN * 2); // 0 events at the top
  const maxTrips = Math.max(1, ...pts.map((d) => d.trips));
  const r = (t: number) => 4 + 8 * Math.sqrt(t / maxTrips);
  const mx = median(pts.map((d) => d.onTimePct!));
  const my = median(pts.map((d) => d.eventsPer1000Km));
  const ranked = [...drivers].sort((a, b) => b.score - a.score || b.trips - a.trips);
  const top = new Set(ranked.slice(0, 3).map((d) => d.name));
  const h = hover === null ? null : pts[hover]!;

  return (
    <div ref={ref} className="ds-an-drivers">
      <div ref={box} style={{ position: "relative", minWidth: 0 }}>
        <svg width={w} height={H} className="ds-an-svg" role="img" aria-label={`${pts.length} drivers by on-time arrivals and safety events per 1,000 km`}>
          {xs.ticks.map((t) => (
            <g key={`x${t}`}>
              <line x1={x(t)} x2={x(t)} y1={PAD.t} y2={PAD.t + plotH} className="ds-an-grid" />
              <text x={x(t)} y={H - 14} textAnchor={t === xs.lo ? "start" : t === xs.hi ? "end" : "middle"} className="ds-an-tick">
                {t}%
              </text>
            </g>
          ))}
          {ys.ticks.map((t) => (
            <g key={`y${t}`}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={y(t)} y2={y(t)} className="ds-an-grid" />
              <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="ds-an-tick">
                {t}
              </text>
            </g>
          ))}
          <line x1={x(mx)} x2={x(mx)} y1={PAD.t} y2={PAD.t + plotH} className="ds-an-ref" />
          <line x1={PAD.l} x2={PAD.l + plotW} y1={y(my)} y2={y(my)} className="ds-an-ref" />
          <text x={PAD.l + plotW} y={PAD.t - 10} textAnchor="end" className="ds-an-corner">On time, careful</text>
          <text x={PAD.l} y={PAD.t - 10} className="ds-an-corner">Late, careful</text>
          <text x={PAD.l + plotW - 4} y={PAD.t + plotH - 6} textAnchor="end" className="ds-an-corner">On time, harsh</text>
          <text x={PAD.l + 4} y={PAD.t + plotH - 6} className="ds-an-corner">Late and harsh</text>
          <text x={PAD.l + plotW / 2} y={H - 1} textAnchor="middle" className="ds-an-axis-cap">On-time arrivals</text>
          <text x={12} y={PAD.t + plotH / 2} textAnchor="middle" className="ds-an-axis-cap" transform={`rotate(-90 12 ${PAD.t + plotH / 2})`}>
            Events per 1,000 km
          </text>
          {pts
            .map((d, i) => ({ d, i }))
            .sort((a, b) => b.d.trips - a.d.trips)
            .map(({ d, i }, n) => (
              <motion.circle
                key={d.id ?? d.name}
                cx={x(d.onTimePct!)}
                cy={y(d.eventsPer1000Km)}
                r={r(d.trips)}
                className={`ds-an-driver${top.has(d.name) ? " is-top" : ""}${hover === i ? " is-on" : ""}${hover !== null && hover !== i ? " is-dim" : ""}`}
                initial={{ scale: reduce ? 1 : 0 }}
                animate={{ scale: seen ? 1 : 0 }}
                transition={{ type: reduce ? "tween" : "spring", stiffness: 380, damping: 22, delay: reduce ? 0 : 0.1 + n * 0.035 }}
                style={{ transformBox: "fill-box", originX: 0.5, originY: 0.5, cursor: d.id ? "pointer" : undefined }}
                tabIndex={0}
                role={d.id ? "link" : undefined}
                aria-label={`${title(d.name)}: ${d.trips} trips, ${pct(d.onTimePct)} on time, ${d.eventsPer1000Km} events per 1,000 km, score ${d.score}`}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onClick={() => d.id && router.push(hrefFor(d.id))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && d.id) router.push(hrefFor(d.id));
                }}
              />
            ))}
        </svg>
        {h && (
          <Readout x={Math.min(Math.max(x(h.onTimePct!), 90), w - 90)} y={y(h.eventsPer1000Km) - r(h.trips)}>
            <p className="ds-an-readout-title">{title(h.name)}</p>
            <dl className="ds-an-readout-grid">
              <dt>Trips</dt>
              <dd>{h.trips}</dd>
              <dt>On time</dt>
              <dd>{pct(h.onTimePct)}</dd>
              <dt>Events / 1,000 km</dt>
              <dd>{h.eventsPer1000Km}</dd>
              <dt>Score</dt>
              <dd>{h.score}</dd>
            </dl>
          </Readout>
        )}
      </div>
      <ol className="ds-an-podium" data-testid="driver-ranking" aria-label="Best drivers by score">
        {ranked.slice(0, 5).map((d) => {
          const i = pts.findIndex((p) => p.name === d.name);
          const body = (
            <>
              <span className="ds-an-podium-name">{title(d.name)}</span>
              <span className="ds-an-podium-meta">
                {d.trips} trips · {pct(d.onTimePct)} on time
              </span>
              <span className="ds-an-podium-score ds-num">{d.score}</span>
            </>
          );
          return (
            <li key={d.id ?? d.name} onPointerEnter={() => i >= 0 && setHover(i)} onPointerLeave={() => setHover(null)}>
              {d.id ? (
                <Link href={hrefFor(d.id)} className="ds-an-podium-row" onFocus={() => i >= 0 && setHover(i)} onBlur={() => setHover(null)}>
                  {body}
                </Link>
              ) : (
                <span className="ds-an-podium-row">{body}</span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
