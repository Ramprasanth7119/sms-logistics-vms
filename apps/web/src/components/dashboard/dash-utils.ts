"use client";

import { useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";

// ── periods ──

export const PRESETS = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "this_month", label: "This month" },
  { key: "prev_month", label: "Previous month" },
  { key: "this_quarter", label: "This quarter" },
  { key: "fy", label: "Financial year" },
  { key: "custom", label: "Custom range" },
] as const;
export type PresetKey = (typeof PRESETS)[number]["key"];

const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The dates a preset covers, ending today at the latest (India financial year starts in April). */
export function presetRange(key: PresetKey, today: string): { from: string; to: string } {
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const first = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, "0")}-01`;
  switch (key) {
    case "today":
      return { from: today, to: today };
    case "yesterday":
      return { from: shift(today, -1), to: shift(today, -1) };
    case "7d":
      return { from: shift(today, -6), to: today };
    case "30d":
      return { from: shift(today, -29), to: today };
    case "prev_month": {
      const start = m === 1 ? first(y - 1, 12) : first(y, m - 1);
      return { from: start, to: shift(first(y, m), -1) };
    }
    case "this_quarter":
      return { from: first(y, Math.floor((m - 1) / 3) * 3 + 1), to: today };
    case "fy":
      return { from: m >= 4 ? first(y, 4) : first(y - 1, 4), to: today };
    default:
      return { from: first(y, m), to: today };
  }
}

export function daysIn(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

const DAY_FMT = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const MONTH_FMT = new Intl.DateTimeFormat("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
export const shortDay = (d: string) => DAY_FMT.format(new Date(`${d}T00:00:00Z`));

export function periodLabel(from: string, to: string): string {
  if (from === to) return shortDay(from);
  const y = (d: string) => d.slice(0, 4);
  return `${shortDay(from)} – ${shortDay(to)}${y(from) !== y(to) ? "" : ` ${y(to)}`}`;
}

// ── bucketing for charts (the server sends days; weeks and months are summed here) ──

export type Grain = "day" | "week" | "month";

export function autoGrain(days: number): Grain {
  return days <= 31 ? "day" : days <= 120 ? "week" : "month";
}

function bucketKey(day: string, grain: Grain): string {
  if (grain === "day") return day;
  if (grain === "month") return day.slice(0, 7);
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return shift(day, -((dow + 6) % 7)); // Monday
}

export function bucketLabel(key: string, grain: Grain): string {
  if (grain === "month") return MONTH_FMT.format(new Date(`${key}-01T00:00:00Z`));
  return grain === "week" ? `Wk ${shortDay(key)}` : shortDay(key);
}

/** Sums each numeric field per bucket, keeping the bucket order. */
export function bucketize<T extends { date: string }>(rows: T[], grain: Grain, fields: (keyof T)[]): ({ key: string; label: string } & Record<string, string | number>)[] {
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const k = bucketKey(r.date, grain);
    const acc = out.get(k) ?? {};
    for (const f of fields) acc[f as string] = (acc[f as string] ?? 0) + Number(r[f] ?? 0);
    out.set(k, acc);
  }
  return [...out.entries()].map(([key, v]) => ({ key, label: bucketLabel(key, grain), ...v }));
}

// ── numbers ──

/** ₹ in lakh / crore shorthand: ₹13.96L, ₹1.2Cr, ₹48.5K. */
export function compactINR(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2)}Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(2)}L`;
  if (a >= 1e3) return `${sign}₹${(a / 1e3).toFixed(1)}K`;
  return `${sign}₹${Math.round(a)}`;
}

export const fullINR = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/** Change against the previous period in %, or null when there is nothing to compare with. */
export function change(now: number | null | undefined, before: number | null | undefined): number | null {
  if (now === null || now === undefined || before === null || before === undefined || before === 0) return null;
  return Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
}

// ── motion ──

export function useMotionOk(): boolean {
  return !useReducedMotion();
}

/** Counts up to the value when it first appears and eases to new values; instant with reduced motion. */
export function useCountUp(target: number, duration = 700): number {
  const motion = useMotionOk();
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (!motion) return;
    const start = performance.now();
    const origin = from.current;
    let raf = requestAnimationFrame(function step(t) {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - (1 - p) ** 3;
      const v = origin + (target - origin) * eased;
      from.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf);
  }, [target, duration, motion]);
  return motion ? shown : target;
}
