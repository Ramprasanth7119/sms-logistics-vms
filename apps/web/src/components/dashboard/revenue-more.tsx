"use client";

import type { DashboardOverview } from "@vms/contracts";
import { motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { EASE, short, useSeen } from "@/components/analytics/kit";

type Finance = NonNullable<DashboardOverview["finance"]>;
const monthName = (m: string, style: "long" | "short" = "long") => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: style, timeZone: "UTC" });

/**
 * Where this month's income has gone so far, per ₹100 earned: the costs posted against it and what is
 * left. Shown in the Revenue card's info tooltip.
 */
export function RevenueSplit({ f }: { f: Finance }) {
  return <MoneyWent f={f} />;
}

/** The legend's short name for a cost line ("Toll / FASTag" is "Toll"); the full name is in its title. */
const brief = (label: string) => (/^\d+ other costs?$/.test(label) ? "Other" : label === "Driver advances" ? "Advances" : label.split(/ [/&] /)[0]!);

const SHADES = ["var(--ds-ink)", "var(--ds-ink-3)", "var(--ds-ink-4)", "var(--ds-line-strong)", "var(--ds-hatch)"];

function MoneyWent({ f }: { f: Finance }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [on, setOn] = React.useState<string | null>(null);
  const income = Number(f.monthToDate);
  const kept = Number(f.spent.kept);
  const parts = [...f.spent.categories.map((c, i) => ({ key: c.label, label: c.label, value: Number(c.amount), color: SHADES[Math.min(i, SHADES.length - 1)]! })), ...(kept > 0 ? [{ key: "kept", label: "Kept", value: kept, color: "var(--ds-accent)" }] : [])];
  const whole = parts.reduce((s, p) => s + p.value, 0);
  if (!whole) return null;
  const share = (v: number) => (income > 0 ? `₹${Math.round((v / income) * 100)}` : "");
  return (
    <section aria-labelledby="rev-went" ref={ref} className="ds-rev-split">
      <h3 id="rev-went" className="ds-rev-sub">
        {kept >= 0 ? `Where every ₹100 of ${monthName(f.month)} went` : `${monthName(f.month)} is spending more than it earns`}
      </h3>
      <div className="ds-rev-bar" aria-hidden="true">
        {parts.map((p, i) => (
          <motion.i
            key={p.key}
            style={{ flexGrow: p.value, background: p.color, transformOrigin: "left" }}
            className={on && on !== p.key ? "is-dim" : undefined}
            initial={{ scaleX: reduce ? 1 : 0 }}
            animate={{ scaleX: seen ? 1 : 0 }}
            transition={{ duration: reduce ? 0 : 0.6, delay: reduce ? 0 : 0.2 + i * 0.06, ease: EASE }}
          />
        ))}
      </div>
      <p className="ds-rev-legend">
        {parts.map((p) => (
          <span key={p.key} className={p.key === "kept" ? "is-kept" : undefined} title={`${p.label}: ${short(p.value)}`} onPointerEnter={() => setOn(p.key)} onPointerLeave={() => setOn(null)}>
            <i style={{ background: p.color }} aria-hidden="true" />
            {brief(p.label)} <b className="ds-num">{income > 0 ? share(p.value) : short(p.value)}</b>
          </span>
        ))}
        {kept < 0 && (
          <span className="is-loss">
            <i aria-hidden="true" />
            Short so far <b className="ds-num">{short(kept)}</b>
          </span>
        )}
      </p>
    </section>
  );
}
