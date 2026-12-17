"use client";

import { useReducedMotion } from "framer-motion";
import * as React from "react";

/** Shared pieces of the analytics charts: formats, scales, the card frame and the "seen" trigger. */

export const EASE = [0.22, 1, 0.36, 1] as const;

export const n0 = (v: number) => Math.round(v).toLocaleString("en-IN");
export const rupees = (v: number | string) => `₹${n0(Number(v))}`;
/** ₹ in lakh or crore, the way the office reads money. */
export function short(v: number | string, digits = 1): string {
  const n = Number(v);
  const sign = n < 0 ? "−" : "";
  const a = Math.abs(n);
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(digits)} L`;
  if (a >= 1e3) return `${sign}₹${(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)} k`;
  return `${sign}₹${n0(a)}`;
}
export const monthShort = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" });
export const monthLong = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", timeZone: "UTC" });
export const dayLong = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export const dayShort = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
export const pct = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? "—" : `${v.toFixed(digits)}%`);

/** Round steps from `lo` to at least `hi`: `count` intervals of 1, 2, 2.5 or 5 × 10ⁿ. */
export function niceScale(hi: number, lo = 0, count = 4): { ticks: number[]; lo: number; hi: number } {
  const span = Math.max(hi - lo, 1e-9);
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999)!;
  const start = Math.floor(lo / step) * step;
  const ticks: number[] = [];
  for (let v = start; v < hi + step * 0.999 && ticks.length < count + 3; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  if (ticks.at(-1)! < hi) ticks.push(ticks.at(-1)! + step);
  return { ticks, lo: ticks[0]!, hi: ticks.at(-1)! };
}

/** True once the element has scrolled into view (at once when motion is reduced): charts animate in then. */
export function useSeen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = React.useRef<T>(null);
  const reduce = useReducedMotion();
  const [seen, setSeen] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (reduce || !el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold: 0.2 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [reduce]);
  return [ref, seen || !!reduce || (typeof window !== "undefined" && typeof IntersectionObserver === "undefined")];
}

/** The element's content width, kept current: charts draw in real pixels so text never scales. */
export function useWidth<T extends HTMLElement>(fallback = 600): [React.RefObject<T | null>, number] {
  const ref = React.useRef<T>(null);
  const [w, setW] = React.useState(fallback);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth || fallback);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width) || fallback));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, w];
}

/** A bento card: a small line that says where the figures come from, the title, then the content. */
export function Card({
  eyebrow,
  title,
  actions,
  children,
  className,
  id,
}: {
  eyebrow: React.ReactNode;
  title: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <article className={`ds-card ds-an-card${className ? ` ${className}` : ""}`} aria-labelledby={id ? `${id}-title` : undefined}>
      <header className="ds-card-head">
        <div style={{ minWidth: 0 }}>
          <p className="ds-eyebrow">{eyebrow}</p>
          <h2 className="ds-card-title" id={id ? `${id}-title` : undefined}>
            {title}
          </h2>
        </div>
        {actions && <div className="ds-an-actions">{actions}</div>}
      </header>
      {children}
    </article>
  );
}

/** A floating readout for the point under the pointer or focus. Positioned in the chart's own box. */
export function Readout({ x, y, children, align = "center" }: { x: number; y: number; children: React.ReactNode; align?: "center" | "left" | "right" }) {
  const shift = align === "center" ? "-50%" : align === "left" ? "0%" : "-100%";
  return (
    <div className="ds-an-readout" style={{ left: x, top: y, transform: `translate(${shift}, calc(-100% - 10px))` }} role="status">
      {children}
    </div>
  );
}
