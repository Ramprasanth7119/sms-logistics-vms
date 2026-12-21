"use client";

import { CalendarDays, Check, SlidersHorizontal, X } from "lucide-react";
import * as React from "react";
import { Field, Popover, PopoverTitle, Sheet } from "@/components/ds/primitives";
import { localDay } from "@/components/finance/finance-ui";

export type FilterChip = { key: string; label: string; clear: () => void };

const DAY = 86_400_000;
const shift = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const fmt = (d: string, year = false) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });

/** The quick periods, worked out from today in the tenant's calendar. */
function presets(today: string) {
  const month = today.slice(0, 7);
  const lastMonthEnd = shift(`${month}-01`, -1);
  return [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: shift(today, -1), to: shift(today, -1) },
    { label: "Last 7 days", from: shift(today, -6), to: today },
    { label: "Last 30 days", from: shift(today, -29), to: today },
    { label: "Last 90 days", from: shift(today, -89), to: today },
    { label: "This month", from: `${month}-01`, to: today },
    { label: "Last month", from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
  ];
}

/**
 * One row of filters over a report: the period as a button that opens quick periods and exact dates,
 * every other filter in a side panel, and each filter in use as a chip that clears it. A report keeps
 * the same filters as before; only where they live changed.
 */
export function ReportFilterBar({
  period,
  onPeriod,
  chips,
  fields,
  fieldCount,
  attention,
  onClearAll,
}: {
  /** Null for reports without a period (compliance). */
  period: { from: string; to: string } | null;
  onPeriod: (from: string, to: string) => void;
  chips: FilterChip[];
  /** The filter fields, shown in the side panel. */
  fields: React.ReactNode;
  fieldCount: number;
  /** Set when the report cannot run until a filter is chosen (GPS history needs a vehicle). */
  attention?: string;
  onClearAll: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [dates, setDates] = React.useState(false);
  const today = localDay();
  const quick = presets(today);
  const named = period ? quick.find((p) => p.from === period.from && p.to === period.to)?.label : undefined;
  const range = period ? (period.from === period.to ? fmt(period.from, true) : `${fmt(period.from)} – ${fmt(period.to, true)}`) : "";

  return (
    <div className="ds ds-app ds-rp-filters print:hidden" data-testid="report-filters">
      <div className="ds-toolbar">
        {period && (
          <Popover
            pad={false}
            open={dates}
            onOpenChange={setDates}
            trigger={
              <button type="button" className="ds-filter-btn ds-rp-range" aria-label={`Period: ${named ? `${named}, ` : ""}${range}. Change`}>
                <CalendarDays aria-hidden="true" />
                {named && <span className="ds-rp-range-name">{named}</span>}
                <span>{range}</span>
              </button>
            }
          >
            <div className="ds-rp-datepop">
              <div className="ds-rp-presets" role="group" aria-label="Quick periods">
                {quick.map((p) => {
                  const on = p.label === named;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      className="ds-menu-item"
                      aria-pressed={on}
                      onClick={() => {
                        onPeriod(p.from, p.to);
                        setDates(false);
                      }}
                    >
                      <span>{p.label}</span>
                      {on && <Check aria-hidden="true" className="ds-rp-tick" />}
                    </button>
                  );
                })}
              </div>
              <div className="ds-rp-exact">
                <PopoverTitle className="ds-popup-title" style={{ fontSize: "0.875rem" }}>
                  Exact dates
                </PopoverTitle>
                <Field label="From" htmlFor="rp-from">
                  <input id="rp-from" className="ds-input" type="date" value={period.from} max={period.to} onChange={(e) => e.target.value && onPeriod(e.target.value, period.to)} />
                </Field>
                <Field label="To" htmlFor="rp-to">
                  <input id="rp-to" className="ds-input" type="date" value={period.to} min={period.from} onChange={(e) => e.target.value && onPeriod(period.from, e.target.value)} />
                </Field>
              </div>
            </div>
          </Popover>
        )}

        {fieldCount > 0 && (
          <button type="button" className="ds-filter-btn" data-active={chips.length > 0 || undefined} data-attention={attention ? true : undefined} onClick={() => setOpen(true)} aria-haspopup="dialog">
            <SlidersHorizontal aria-hidden="true" />
            Filters
            {chips.length > 0 && <span className="ds-count">{chips.length}</span>}
          </button>
        )}

        {chips.map((c) => (
          <span key={c.key} className="ds-fchip">
            {c.label}
            <button type="button" aria-label={`Remove filter: ${c.label}`} onClick={c.clear}>
              <X aria-hidden="true" size={14} />
            </button>
          </span>
        ))}
        {chips.length > 1 && (
          <button type="button" className="ds-btn ds-btn--ghost ds-btn--sm" onClick={onClearAll}>
            Clear all
          </button>
        )}
        {attention && <span className="ds-rp-attention">{attention}</span>}
      </div>

      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Filters"
        subtitle="The report and its picture update as you choose."
        footer={
          <div className="ds-row" style={{ justifyContent: "space-between", width: "100%" }}>
            <button type="button" className="ds-btn ds-btn--ghost ds-btn--md" onClick={onClearAll} disabled={!chips.length}>
              Clear filters
            </button>
            <button type="button" className="ds-btn ds-btn--primary ds-btn--md" onClick={() => setOpen(false)}>
              Done
            </button>
          </div>
        }
      >
        <div className="ds-rp-fields">{fields}</div>
      </Sheet>
    </div>
  );
}
