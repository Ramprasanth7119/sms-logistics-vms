"use client";

import Link from "next/link";
import type * as React from "react";
import { Delta } from "./primitives";

/** A row of big-number cards: as many equal columns as there are numbers (two on a phone). */
export function KpiRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="ds-stats" role="group" aria-label={label}>
      {children}
    </div>
  );
}

/** One number that speaks for itself: a label, the figure in large type, an optional change chip and a note. */
export function Kpi({
  label,
  value,
  unit,
  note,
  delta,
  deltaTitle,
  icon,
  href,
  hero,
}: {
  label: string;
  value: React.ReactNode;
  unit?: string;
  note?: React.ReactNode;
  delta?: number | null;
  deltaTitle?: string;
  icon?: React.ReactNode;
  href?: string;
  hero?: boolean;
}) {
  const body = (
    <>
      <p className="ds-stat-head">
        {icon && <span className="ds-stat-icon" aria-hidden="true">{icon}</span>}
        <span>{label}</span>
      </p>
      <p className="ds-stat-value">
        <span className="ds-num">{value}</span>
        {unit && <small>{unit}</small>}
        {delta !== undefined && delta !== null && <Delta value={delta} title={deltaTitle} />}
      </p>
      {note && <p className="ds-stat-note">{note}</p>}
    </>
  );
  const cls = `ds-card ds-stat${hero ? " ds-stat--hero" : ""}`;
  return href ? (
    <Link href={href} className={cls}>
      {body}
    </Link>
  ) : (
    <section className={cls}>{body}</section>
  );
}
