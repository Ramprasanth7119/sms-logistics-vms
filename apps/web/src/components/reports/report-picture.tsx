"use client";

import type { ReportKey, ReportResult } from "@vms/contracts";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Card, dayLong, dayShort, EASE, monthShort, n0, niceScale, pct, Readout, short, useSeen, useWidth } from "@/components/analytics/kit";
import { DriverQuadrant } from "@/components/analytics/driver-quadrant";
import { formatRegistration } from "@/lib/format";

type Row = ReportResult["rows"][number];
const num = (v: Row[string]) => (v === null || v === undefined || v === "" ? 0 : Number(v));
const str = (v: Row[string]) => (v === null || v === undefined ? "" : String(v));
const title = (s: string) => s.split(/\s+/).map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w[0] + w.slice(1).toLowerCase())).join(" ");
/** A share of a whole as a whole percent; a small share that is not zero shows as "<1%". */
const share = (part: number, whole: number) => {
  const v = whole ? (part / whole) * 100 : 0;
  return v > 0 && v < 0.5 ? "<1%" : `${Math.round(v)}%`;
};
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const reg = (s: string) => (/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/.test(s) ? formatRegistration(s) : s);

/** The calendar day of an ISO instant in the tenant's zone, as YYYY-MM-DD. */
function dayIn(iso: string, tz: string | undefined): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/**
 * One picture above a report's table, drawn from the same rows, so the table is the detail and the
 * picture is the answer. Reports without a picture that helps (one row per GPS point, say) get none.
 */
export function ReportPicture({ report, r, tz }: { report: ReportKey; r: ReportResult; tz: string | undefined }) {
  const rows = r.rows.filter((x) => x._kind !== "group");
  const pic = pick(report, r, rows, tz);
  if (!pic) return null;
  return (
    <div className="ds ds-app ds-rp print:hidden">
      <Card id="rp" eyebrow={pic.eyebrow} title={pic.title}>
        {pic.body}
      </Card>
    </div>
  );
}

function pick(report: ReportKey, r: ReportResult, rows: Row[], tz: string | undefined): { eyebrow: string; title: string; body: React.ReactNode } | null {
  switch (report) {
    case "fuel_by_bunk": {
      const bunks = r.rows.filter((x) => x._kind === "group").map((g) => ({ label: str(g.filledAt), value: num(g.cost), note: `${n0(num(g.litres))} L · ${str(g.vehicle)}` }));
      if (bunks.length < 2) return null;
      return { eyebrow: `${bunks.length} bunks · share of the diesel bill`, title: "Where the diesel was bought", body: <Shares items={bunks} unit="of the bill" /> };
    }
    case "expense_summary":
    case "income_summary": {
      const by = new Map<string, { value: number; parts: { label: string; value: number }[] }>();
      for (const x of rows) {
        const k = str(x.category) || "Uncategorised";
        const e = by.get(k) ?? { value: 0, parts: [] };
        e.value += num(x.total);
        e.parts.push({ label: str(x.party) || "No party", value: num(x.total) });
        by.set(k, e);
      }
      const cats = [...by].map(([label, e]) => ({ label, value: e.value, parts: e.parts.sort((a, b) => b.value - a.value) })).filter((i) => i.value > 0);
      if (!cats.length) return null;
      const income = report === "income_summary";
      // One category says nothing as a map: show who is behind it instead.
      if (cats.length === 1) {
        const only = cats[0]!;
        const parties = only.parts.filter((p) => p.value > 0).map((p) => ({ label: p.label, value: p.value, parts: [{ label: only.label, value: p.value }] }));
        if (parties.length < 2) return null;
        return { eyebrow: `${only.label} · ${parties.length} ${income ? "customers" : "parties"} · area is the amount`, title: income ? "Who the money came from" : "Who the money went to", body: <Treemap items={parties} /> };
      }
      return { eyebrow: `${cats.length} categories · area is the amount`, title: income ? "What the money came in for" : "What the money went on", body: <Treemap items={cats} /> };
    }
    case "toll": {
      const by = new Map<string, { toll: number; trips: number; km: number }>();
      for (const x of rows) {
        const k = str(x.route) || "No route";
        const e = by.get(k) ?? { toll: 0, trips: 0, km: 0 };
        e.toll += num(x.toll);
        e.trips += 1;
        e.km += num(x.km);
        by.set(k, e);
      }
      const items = [...by].map(([label, e]) => ({ label: title(label), value: e.toll, note: `${n0(e.trips)} trips · ₹${n0(e.toll / e.trips)} a trip`, href: null })).sort((a, b) => b.value - a.value);
      if (!items.length) return null;
      return { eyebrow: `${by.size} routes · total toll paid`, title: "Toll by route", body: <Ranked items={items} max={10} /> };
    }
    case "fleet_summary": {
      const items = rows.map((x) => ({ label: str(x.vendor), value: num(x.profit), note: `${n0(num(x.trips))} trips · ${pct(num(x.revenue) ? (num(x.profit) / num(x.revenue)) * 100 : null)} margin`, href: r.links[r.rows.indexOf(x)] ?? null })).sort((a, b) => b.value - a.value);
      if (!items.length) return null;
      return { eyebrow: "Profit after posted costs", title: "Which fleets earn", body: <Ranked items={items} max={12} /> };
    }
    case "vehicle_pnl": {
      const dots = rows
        .filter((x) => num(x.revenue) > 0)
        .map((x) => ({ label: reg(str(x.name)), x: num(x.margin), size: num(x.revenue), tone: num(x.profit) < 0 ? "loss" : "base", note: `${short(num(x.profit))} profit on ${short(num(x.revenue))}`, href: r.links[r.rows.indexOf(x)] ?? null }) as SwarmDot);
      if (dots.length < 2) return null;
      const byProfit = rows.filter((x) => num(x.revenue) > 0).map((x, i) => ({ i, p: num(x.profit) })).sort((a, b) => b.p - a.p);
      for (const { i, p } of byProfit.slice(0, 3)) if (p > 0) dots[i]!.tone = "top";
      return { eyebrow: `${dots.length} trucks with revenue · dot size is revenue`, title: "Every truck by margin", body: <Swarm dots={dots} step={5} fmt={(v) => `${v}%`} axis="Margin" lowCap="Loses money" highCap="Keeps the most" /> };
    }
    case "compliance": {
      const dated = rows.filter((x) => x.daysLeft !== null);
      const later = dated.filter((x) => num(x.daysLeft) > 120).length;
      const dots = dated
        .filter((x) => num(x.daysLeft) <= 120)
        .map((x) => ({ label: `${reg(str(x.owner))} · ${str(x.document)}`, x: Math.max(-60, num(x.daysLeft)), tone: num(x.daysLeft) < 0 ? "loss" : num(x.daysLeft) <= 30 ? "top" : "base", note: num(x.daysLeft) < 0 ? `Expired ${n0(-num(x.daysLeft))} days ago` : `Expires in ${n0(num(x.daysLeft))} days, ${dayShort(str(x.expires))}`, href: r.links[r.rows.indexOf(x)] ?? null }) as SwarmDot);
      if (!dots.length) return null;
      const soon = dots.filter((d) => d.tone === "top").length;
      const gone = dots.filter((d) => d.tone === "loss").length;
      return { eyebrow: `${n0(gone)} expired · ${n0(soon)} within 30 days · ${n0(later)} more after 120 days`, title: "Expiry runway: the next 120 days", body: <Swarm dots={dots} step={7} fmt={(v) => (v === 0 ? "Today" : v < 0 ? `${v} d` : `+${v} d`)} axis="Days left" lowCap="Expired" highCap="Later" zero /> };
    }
    case "trip_history": {
      const days = new Map<string, { a: number; b: number }>();
      for (const x of rows) {
        if (!x.departed) continue;
        const d = dayIn(str(x.departed), tz);
        const e = days.get(d) ?? { a: 0, b: 0 };
        e.a += 1;
        if (num(x.delayMin) > 0) e.b += 1;
        days.set(d, e);
      }
      if (days.size < 2) return null;
      const late = [...days.values()].reduce((s, e) => s + e.b, 0);
      return {
        eyebrow: `${n0(rows.length)} trips · ${n0(late)} arrived late`,
        title: "Trips by day",
        body: <Daily days={days} from={r.from} to={r.to} fmt={(v) => n0(v)} unit="trips" partLabel="arrived late" />,
      };
    }
    case "fuel_cost": {
      const days = new Map<string, { a: number; b: number }>();
      for (const x of rows) {
        const d = dayIn(str(x.filledAt), tz);
        const e = days.get(d) ?? { a: 0, b: 0 };
        e.a += num(x.cost);
        if (!x.bill) e.b += num(x.cost);
        days.set(d, e);
      }
      if (days.size < 2) return null;
      return { eyebrow: `${n0(rows.length)} fills · orange is spend with no bill attached`, title: "Diesel spend by day", body: <Daily days={days} from={r.from} to={r.to} fmt={(v) => short(v)} unit="spent" partLabel="without a bill" /> };
    }
    case "driver_performance": {
      const drivers = rows.map((x) => {
        const link = r.links[r.rows.indexOf(x)];
        return { id: link ? (new URLSearchParams(link.split("?")[1]).get("id") ?? null) : null, name: str(x.driver), trips: num(x.trips), onTimePct: x.onTime === null ? null : num(x.onTime), eventsPer1000Km: num(x.per1000), score: num(x.score) };
      });
      if (drivers.filter((d) => d.onTimePct !== null).length < 2) return null;
      return { eyebrow: "On-time arrivals against safety events · dot size is trips", title: "Who drives well", body: <DriverQuadrant drivers={drivers.filter((d) => d.trips >= 2)} hrefFor={(id) => `/drivers/view?id=${id}`} /> };
    }
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ shares: one bar cut by share */

const SHADES = ["ds-an-c1", "ds-an-c2", "ds-an-c3", "ds-an-c4", "ds-an-c5"];

function Shares({ items, unit }: { items: { label: string; value: number; note: string }[]; unit: string }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [on, setOn] = React.useState<number | null>(null);
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const total = sorted.reduce((s, i) => s + i.value, 0) || 1;
  // The biggest five keep their own colour; the rest share the last shade, which is the "others".
  const tone = (i: number) => (i === 0 ? "ds-an-cp" : SHADES[Math.min(i - 1, SHADES.length - 1)]!);
  return (
    <div ref={ref} className="ds-rp-shares">
      <div className="ds-rp-bar" role="img" aria-label={sorted.map((s) => `${s.label} ${share(s.value, total)}`).join(", ")}>
        {sorted.map((s, i) => (
          <motion.span
            key={s.label}
            className={`ds-rp-seg ${tone(i)}${on !== null && on !== i ? " is-dim" : ""}`}
            style={{ flexGrow: s.value, transformOrigin: "left" }}
            initial={{ scaleX: reduce ? 1 : 0 }}
            animate={{ scaleX: seen ? 1 : 0 }}
            transition={{ duration: reduce ? 0 : 0.7, delay: reduce ? 0 : i * 0.05, ease: EASE }}
            onPointerEnter={() => setOn(i)}
            onPointerLeave={() => setOn(null)}
          />
        ))}
      </div>
      <ul className="ds-rp-sharelist">
        {sorted.map((s, i) => (
          <li key={s.label}>
            <button type="button" className={`ds-rp-sharerow${on === i ? " is-on" : ""}`} onPointerEnter={() => setOn(i)} onPointerLeave={() => setOn(null)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}>
              <i className={`ds-an-swatch ${tone(i)}`} aria-hidden="true" />
              <span className="ds-rp-sharename">
                {s.label}
                <small>{s.note}</small>
              </span>
              <span className="ds-rp-sharepct">{share(s.value, total)}</span>
              <span className="ds-rp-shareamt">
                {short(s.value)}
                <small>{unit}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ ranked lollipops */

function Ranked({ items, max }: { items: { label: string; value: number; note: string; href: string | null }[]; max: number }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [all, setAll] = React.useState(false);
  const shown = all ? items : items.slice(0, max);
  const hi = Math.max(0, ...items.map((i) => i.value));
  const lo = Math.min(0, ...items.map((i) => i.value));
  const span = hi - lo || 1;
  const zero = (-lo / span) * 100;
  return (
    <div ref={ref}>
      <ol className="ds-an-pops-list ds-rp-ranked">
        {shown.map((it, i) => {
          const at = ((it.value - lo) / span) * 100;
          const left = Math.min(at, zero);
          const width = Math.abs(at - zero);
          const body = (
            <>
              <span className="ds-an-pop-name">
                {it.label}
                <small>{it.note}</small>
              </span>
              <span className="ds-an-pop-track" aria-hidden="true">
                {lo < 0 && <i className="ds-an-pop-zero" style={{ left: `${zero}%` }} />}
                <motion.i
                  className={`ds-an-pop-stem${it.value < 0 ? " is-loss" : ""}`}
                  style={{ left: `${left}%`, width: `${width}%`, transformOrigin: it.value < 0 ? "100% 50%" : "0% 50%" }}
                  initial={{ scaleX: reduce ? 1 : 0 }}
                  animate={{ scaleX: seen ? 1 : 0 }}
                  transition={{ duration: reduce ? 0 : 0.6, delay: reduce ? 0 : i * 0.04, ease: EASE }}
                />
                <motion.i
                  className={`ds-an-pop-dot${i === 0 && it.value > 0 ? " is-top" : ""}${it.value < 0 ? " is-loss" : ""}`}
                  style={{ left: `${at}%` }}
                  initial={{ scale: reduce ? 1 : 0 }}
                  animate={{ scale: seen ? 1 : 0 }}
                  transition={{ duration: reduce ? 0 : 0.35, delay: reduce ? 0 : 0.4 + i * 0.04, ease: EASE }}
                />
              </span>
              <span className="ds-an-pop-value">{short(it.value)}</span>
            </>
          );
          return (
            <li key={it.label}>
              {it.href ? (
                <Link className="ds-an-pop" href={it.href}>
                  {body}
                </Link>
              ) : (
                <div className="ds-an-pop">{body}</div>
              )}
            </li>
          );
        })}
      </ol>
      {items.length > max && (
        <button type="button" className="ds-rp-more" onClick={() => setAll((v) => !v)}>
          {all ? `Show the top ${max}` : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ treemap */

type Box = { x: number; y: number; w: number; h: number };

/** Squarified treemap: rows of boxes laid along the short side, kept as close to square as the values allow. */
function squarify(values: number[], box: Box): Box[] {
  const out: Box[] = [];
  const total = values.reduce((s, v) => s + v, 0);
  if (!total) return out;
  const areas = values.map((v) => (v / total) * box.w * box.h);
  let { x, y, w, h } = box;
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, b) => a + b, 0);
    return Math.max((side * side * Math.max(...row)) / (s * s), (s * s) / (side * side * Math.min(...row)));
  };
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(w, h);
    const row = [areas[i]!];
    let j = i + 1;
    while (j < areas.length && worst([...row, areas[j]!], side) <= worst(row, side)) row.push(areas[j++]!);
    const thick = row.reduce((a, b) => a + b, 0) / side;
    let off = 0;
    for (const a of row) {
      const len = a / thick;
      out.push(w >= h ? { x, y: y + off, w: thick, h: len } : { x: x + off, y, w: len, h: thick });
      off += len;
    }
    if (w >= h) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    i = j;
  }
  return out;
}

function Treemap({ items }: { items: { label: string; value: number; parts: { label: string; value: number }[] }[] }) {
  const [box, w] = useWidth<HTMLDivElement>(800);
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [on, setOn] = React.useState<number | null>(null);
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const total = sorted.reduce((s, i) => s + i.value, 0);
  const H = w < 560 ? 420 : 340;
  const GAP = 4;
  const rects = squarify(
    sorted.map((s) => s.value),
    { x: 0, y: 0, w, h: H },
  );
  const tone = (i: number) => (i === 0 ? "ds-an-cp" : SHADES[Math.min(i - 1, SHADES.length - 1)]!);
  return (
    <div ref={box}>
      <div ref={ref} className="ds-rp-tree" style={{ height: H }}>
        {rects.map((r, i) => {
          const it = sorted[i]!;
          const big = r.w > 110 && r.h > 54;
          const pctText = share(it.value, total);
          return (
            <motion.button
              type="button"
              key={it.label}
              className={`ds-rp-tile ${tone(i)}${on !== null && on !== i ? " is-dim" : ""}${i >= 1 && i <= 2 ? " is-dark" : ""}`}
              style={{ left: r.x + GAP / 2, top: r.y + GAP / 2, width: Math.max(0, r.w - GAP), height: Math.max(0, r.h - GAP) }}
              initial={{ opacity: reduce ? 1 : 0, scale: reduce ? 1 : 0.92 }}
              animate={{ opacity: seen ? 1 : 0, scale: seen ? 1 : 0.92 }}
              transition={{ duration: reduce ? 0 : 0.5, delay: reduce ? 0 : i * 0.05, ease: EASE }}
              onPointerEnter={() => setOn(i)}
              onPointerLeave={() => setOn(null)}
              onFocus={() => setOn(i)}
              onBlur={() => setOn(null)}
              aria-label={`${it.label}: ${short(it.value)}, ${pctText}`}
            >
              {big && (
                <>
                  <span className="ds-rp-tile-name">{it.label}</span>
                  <span className="ds-rp-tile-value">
                    {short(it.value)} <small>{pctText}</small>
                  </span>
                </>
              )}
            </motion.button>
          );
        })}
        <AnimatePresence>
          {on !== null && rects[on] && (
            <motion.div key="ro" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
              <Readout x={Math.min(Math.max(rects[on].x + rects[on].w / 2, 90), w - 90)} y={Math.max(rects[on].y + 8, 70)}>
                <p className="ds-an-readout-title">{sorted[on]!.label}</p>
                <dl className="ds-an-readout-grid">
                  {sorted[on]!.parts.slice(0, 4).map((p) => (
                    <React.Fragment key={p.label}>
                      <dt>{p.label}</dt>
                      <dd>{short(p.value)}</dd>
                    </React.Fragment>
                  ))}
                  {sorted[on]!.parts.length > 4 && (
                    <>
                      <dt>{sorted[on]!.parts.length - 4} more</dt>
                      <dd>{short(sorted[on]!.parts.slice(4).reduce((s, p) => s + p.value, 0))}</dd>
                    </>
                  )}
                </dl>
              </Readout>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <ul className="ds-rp-sharelist">
        {sorted.map((it, i) => (
          <li key={it.label}>
            <button type="button" className={`ds-rp-sharerow${on === i ? " is-on" : ""}`} onPointerEnter={() => setOn(i)} onPointerLeave={() => setOn(null)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}>
              <i className={`ds-an-swatch ${tone(i)}`} aria-hidden="true" />
              <span className="ds-rp-sharename">
                {it.label}
                <small>{it.parts.length === 1 ? it.parts[0]!.label : `${it.parts.length} parties`}</small>
              </span>
              <span className="ds-rp-sharepct">{share(it.value, total)}</span>
              <span className="ds-rp-shareamt">{short(it.value)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ swarm: every row as a dot on one axis */

type SwarmDot = { label: string; x: number; size?: number; tone: "base" | "top" | "loss"; note: string; href: string | null };

function Swarm({ dots, step, fmt, axis, lowCap, highCap, zero }: { dots: SwarmDot[]; step: number; fmt: (v: number) => string; axis: string; lowCap: string; highCap: string; zero?: boolean }) {
  const router = useRouter();
  const [box, w] = useWidth<HTMLDivElement>(800);
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [on, setOn] = React.useState<number | null>(null);
  const PAD = { l: 16, r: 16, b: 46, t: 16 };
  const lo = Math.floor(Math.min(...dots.map((d) => d.x), zero ? 0 : Infinity) / step) * step;
  const hi = Math.ceil(Math.max(...dots.map((d) => d.x), zero ? 0 : -Infinity) / step) * step + step;
  const bins = Math.max(1, Math.round((hi - lo) / step));
  const plotW = Math.max(200, w - PAD.l - PAD.r);
  const colW = plotW / bins;
  const sizes = dots.map((d) => d.size ?? 1);
  const maxSize = Math.max(...sizes);
  // One radius when sizes are equal; otherwise by area, never wider than the bin.
  const most = Math.max(1, ...[...dots.reduce((m, d) => m.set(Math.floor((d.x - lo) / step), (m.get(Math.floor((d.x - lo) / step)) ?? 0) + 1), new Map<number, number>()).values()]);
  const rMax = Math.max(2.5, Math.min(11, colW / 2 - 1, 260 / most / 2 - 1));
  const radius = (d: SwarmDot) => (d.size === undefined ? Math.min(6, rMax) : Math.max(Math.min(3.5, rMax), rMax * Math.sqrt((d.size ?? 0) / maxSize)));
  // Stack each bin from the axis up, biggest at the bottom.
  const stacks = new Map<number, number>();
  const order = dots.map((d, i) => i).sort((a, b) => (dots[b]!.size ?? 0) - (dots[a]!.size ?? 0));
  const pos: { cx: number; cy: number; r: number }[] = [];
  let top = 0;
  for (const i of order) {
    const d = dots[i]!;
    const bin = Math.min(bins - 1, Math.floor((d.x - lo) / step));
    const r = radius(d);
    const used = stacks.get(bin) ?? 0;
    pos[i] = { cx: PAD.l + (bin + 0.5) * colW, cy: used + r, r };
    stacks.set(bin, used + r * 2 + 2);
    top = Math.max(top, used + r * 2 + 2);
  }
  const H = Math.max(180, top + PAD.t + PAD.b);
  const base = H - PAD.b;
  const ticks = niceScale(hi, lo, Math.max(3, Math.min(8, Math.floor(plotW / 110)))).ticks.filter((t) => t >= lo && t <= hi);
  const xAt = (v: number) => PAD.l + ((v - lo) / (hi - lo)) * plotW;
  const hov = on === null ? null : { d: dots[on]!, p: pos[on]! };
  return (
    <div ref={box} className="ds-rp-swarm">
      <div ref={ref} style={{ position: "relative" }}>
        <svg width={w} height={H} className="ds-an-svg" role="img" aria-label={`${dots.length} dots by ${axis.toLowerCase()}`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={xAt(t)} x2={xAt(t)} y1={PAD.t} y2={base} className="ds-an-grid" />
              <text x={xAt(t)} y={base + 18} textAnchor="middle" className="ds-an-tick">
                {fmt(t)}
              </text>
            </g>
          ))}
          {zero && lo < 0 && <line x1={xAt(0)} x2={xAt(0)} y1={PAD.t} y2={base} className="ds-an-zero" />}
          <line x1={PAD.l} x2={PAD.l + plotW} y1={base} y2={base} className="ds-an-zero" />
          <text x={PAD.l} y={H - 6} className="ds-an-axis-cap">
            ← {lowCap}
          </text>
          <text x={PAD.l + plotW / 2} y={H - 6} textAnchor="middle" className="ds-an-axis-cap">
            {axis}
          </text>
          <text x={PAD.l + plotW} y={H - 6} textAnchor="end" className="ds-an-axis-cap">
            {highCap} →
          </text>
          {dots.map((d, i) => {
            const p = pos[i]!;
            return (
              <motion.circle
                key={`${d.label}-${i}`}
                cx={p.cx}
                cy={base - p.cy}
                r={p.r}
                className={`ds-rp-dot ds-rp-dot--${d.tone}${on !== null && on !== i ? " is-dim" : ""}${on === i ? " is-on" : ""}`}
                style={{ transformOrigin: `${p.cx}px ${base}px` }}
                initial={{ opacity: reduce ? 1 : 0, y: reduce ? 0 : -24 }}
                animate={{ opacity: seen ? 1 : 0, y: seen ? 0 : -24 }}
                transition={{ type: "spring", stiffness: 260, damping: 22, delay: reduce ? 0 : Math.min(0.9, (p.cx / w) * 0.6 + (p.cy / 400) * 0.3) }}
                tabIndex={0}
                role={d.href ? "link" : "img"}
                aria-label={`${d.label}: ${d.note}`}
                onPointerEnter={() => setOn(i)}
                onPointerLeave={() => setOn(null)}
                onFocus={() => setOn(i)}
                onBlur={() => setOn(null)}
                onClick={() => d.href && router.push(d.href)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && d.href) router.push(d.href);
                }}
              />
            );
          })}
        </svg>
        {hov && (
          <Readout x={Math.min(Math.max(hov.p.cx, 100), w - 100)} y={base - hov.p.cy - hov.p.r}>
            <p className="ds-an-readout-title">{hov.d.label}</p>
            <p>{hov.d.note}</p>
            <p className="ds-an-muted">
              {axis}: {fmt(Math.round(hov.d.x))}
            </p>
          </Readout>
        )}
      </div>
      <ul className="ds-rp-swarmkey">
        <li>
          <i className="ds-rp-dot--top" /> {zero ? "Within 30 days" : "Three biggest profits"}
        </li>
        <li>
          <i className="ds-rp-dot--loss" /> {zero ? "Expired" : "Loss"}
        </li>
        <li>
          <i className="ds-rp-dot--base" /> {zero ? "Later" : "Others"}
        </li>
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ daily columns with a marked part */

function Daily({ days, from, to, fmt, unit, partLabel }: { days: Map<string, { a: number; b: number }>; from: string | null; to: string | null; fmt: (v: number) => string; unit: string; partLabel: string }) {
  const [box, w] = useWidth<HTMLDivElement>(800);
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [on, setOn] = React.useState<number | null>(null);
  const keys = [...days.keys()].sort();
  const start = from ?? keys[0]!;
  const end = to ?? keys.at(-1)!;
  const list: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`) && list.length < 400; t += 86_400_000) list.push(new Date(t).toISOString().slice(0, 10));
  const vals = list.map((d) => days.get(d) ?? { a: 0, b: 0 });
  const H = 220;
  const PAD = { t: 12, r: 8, b: 26, l: 52 };
  const plotW = Math.max(200, w - PAD.l - PAD.r);
  const plotH = H - PAD.t - PAD.b;
  const scale = niceScale(Math.max(1, ...vals.map((v) => v.a)), 0, 3);
  const y = (v: number) => PAD.t + plotH - (v / scale.hi) * plotH;
  const colW = plotW / list.length;
  const bar = Math.max(1, colW - (colW > 6 ? 2 : colW > 3 ? 1 : 0));
  const total = vals.reduce((s, v) => s + v.a, 0);
  const avg = total / Math.max(1, vals.length);
  const peak = vals.reduce((b, v, i) => (v.a > vals[b]!.a ? i : b), 0);
  const months = list.map((d, i) => ({ d, i })).filter(({ d, i }) => i === 0 || d.endsWith("-01"));
  return (
    <div ref={box}>
      <p className="ds-rp-daily-head">
        <span className="ds-an-figure">{fmt(avg)}</span>
        <span>
          {unit} on an average day. Busiest: <strong>{dayLong(list[peak]!)}</strong>, {fmt(vals[peak]!.a)}.
        </span>
      </p>
      <div ref={ref} style={{ position: "relative" }}>
        <svg width={w} height={H} className="ds-an-svg" role="img" aria-label={`${unit} per day from ${dayShort(start)} to ${dayShort(end)}`}>
          {scale.ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={y(t)} y2={y(t)} className="ds-an-grid" />
              <text x={PAD.l - 10} y={y(t) + 4} textAnchor="end" className="ds-an-tick">
                {fmt(t)}
              </text>
            </g>
          ))}
          <line x1={PAD.l} x2={PAD.l + plotW} y1={y(avg)} y2={y(avg)} className="ds-an-ref" />
          {vals.map((v, i) => {
            const x = PAD.l + i * colW + (colW - bar) / 2;
            const dim = on !== null && on !== i;
            return (
              <g key={list[i]} className={dim ? "ds-an-dim" : undefined}>
                {v.a > 0 && (
                  <motion.rect
                    x={x}
                    y={y(v.a)}
                    width={bar}
                    height={PAD.t + plotH - y(v.a)}
                    rx={Math.min(2, bar / 2)}
                    className="ds-rp-col"
                    style={{ transformBox: "fill-box", transformOrigin: "50% 100%" }}
                    initial={{ scaleY: reduce ? 1 : 0 }}
                    animate={{ scaleY: seen ? 1 : 0 }}
                    transition={{ duration: reduce ? 0 : 0.5, delay: reduce ? 0 : (i / vals.length) * 0.8, ease: EASE }}
                  />
                )}
                {v.b > 0 && (
                  <motion.rect
                    x={x}
                    y={y(v.b)}
                    width={bar}
                    height={PAD.t + plotH - y(v.b)}
                    rx={Math.min(2, bar / 2)}
                    className="ds-rp-col-part"
                    style={{ transformBox: "fill-box", transformOrigin: "50% 100%" }}
                    initial={{ scaleY: reduce ? 1 : 0 }}
                    animate={{ scaleY: seen ? 1 : 0 }}
                    transition={{ duration: reduce ? 0 : 0.5, delay: reduce ? 0 : 0.3 + (i / vals.length) * 0.8, ease: EASE }}
                  />
                )}
                <rect x={PAD.l + i * colW} y={PAD.t} width={colW} height={plotH} className="ds-an-hit" onPointerEnter={() => setOn(i)} onPointerLeave={() => setOn(null)} />
              </g>
            );
          })}
          {months.map(({ d, i }) => (
            <text key={d} x={PAD.l + i * colW} y={H - 6} className="ds-an-xlab">
              {i === 0 && !d.endsWith("-01") ? dayShort(d) : monthShort(d.slice(0, 7))}
            </text>
          ))}
        </svg>
        {on !== null && (
          <Readout x={Math.min(Math.max(PAD.l + (on + 0.5) * colW, 90), w - 90)} y={y(vals[on]!.a)}>
            <p className="ds-an-readout-title">{dayLong(list[on]!)}</p>
            <dl className="ds-an-readout-grid">
              <dt>
                <i className="ds-an-key ds-an-key--in" />
                {cap(unit)}
              </dt>
              <dd>{fmt(vals[on]!.a)}</dd>
              <dt>
                <i className="ds-an-key ds-rp-key-part" />
                {cap(partLabel)}
              </dt>
              <dd>{fmt(vals[on]!.b)}</dd>
            </dl>
          </Readout>
        )}
      </div>
      <ul className="ds-rp-swarmkey">
        <li>
          <i className="ds-rp-col-key" /> {cap(unit)}
        </li>
        <li>
          <i className="ds-rp-key-part" /> {cap(partLabel)}
        </li>
        <li>
          <i className="ds-rp-ref-key" /> Daily average
        </li>
      </ul>
    </div>
  );
}
