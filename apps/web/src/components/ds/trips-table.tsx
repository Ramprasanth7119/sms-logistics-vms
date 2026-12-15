"use client";

/**
 * Trips table: debounced search, status / lane / vendor / date / advance filters, sortable columns,
 * column visibility, density, row selection with a bulk bar, paging, and a detail sheet.
 * Totals in the summary line are computed from the filtered rows.
 */

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowUp, Check, ChevronLeft, ChevronRight, Columns3, Download, FileText, ListFilter, MapPin, Search, SearchX, Wallet, X,
} from "lucide-react";
import {
  Button, Checkbox, IconButton, Menu, MenuCheck, MenuLabel, Pill, Popover, PopoverTitle, Segmented, Sheet, Tip, type Tone,
} from "./primitives";
import { toast } from "./toast";
import { LANES, TRIPS, TRIP_STATUS_LABEL, laneById, laneName, num, rupees, shortDay, type Trip, type TripStatus } from "./data";

const EASE = [0.22, 1, 0.36, 1] as const;
const TODAY = "2026-12-12";
const PAGE = 12;

const STATUS_TONE: Record<TripStatus, Tone> = {
  planned: "info",
  assigned: "neutral",
  moving: "moving",
  unloading: "warning",
  unloaded: "good",
  cancelled: "critical",
};
const STATUSES = Object.keys(TRIP_STATUS_LABEL) as TripStatus[];

type SortKey = "date" | "freight" | "km" | "advance";
type Range = "today" | "7d" | "month" | "all";
type Vendor = "all" | "own" | "market";
type Col = "driver" | "lane" | "km" | "advance" | "transporter";
const COLS: { key: Col; label: string }[] = [
  { key: "driver", label: "Driver" },
  { key: "lane", label: "Lane" },
  { key: "transporter", label: "Transporter" },
  { key: "km", label: "Distance" },
  { key: "advance", label: "Advance" },
];

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

const daysBefore = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

function SortHead({
  k, right, sort, onSort, children,
}: {
  k: SortKey;
  right?: boolean;
  sort: { key: SortKey; dir: "asc" | "desc" };
  onSort: (k: SortKey) => void;
  children: React.ReactNode;
}) {
  return (
    <th className={right ? "ds-r" : undefined} aria-sort={sort.key === k ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="ds-sort" data-active={sort.key === k} data-dir={sort.dir} onClick={() => onSort(k)}>
        {right && <ArrowUp aria-hidden="true" />}
        {children}
        {!right && <ArrowUp aria-hidden="true" />}
      </button>
    </th>
  );
}

export function TripsTable() {
  const reduce = useReducedMotion();
  const [query, setQuery] = React.useState("");
  const q = useDebounced(query.trim().toLowerCase(), 180);
  const [statuses, setStatuses] = React.useState<TripStatus[]>([]);
  const [lanes, setLanes] = React.useState<string[]>([]);
  const [vendor, setVendor] = React.useState<Vendor>("all");
  const [range, setRange] = React.useState<Range>("all");
  const [advanceOnly, setAdvanceOnly] = React.useState(false);
  const [sort, setSort] = React.useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "date", dir: "desc" });
  const [cols, setCols] = React.useState<Record<Col, boolean>>({ driver: true, lane: true, transporter: false, km: true, advance: true });
  const [density, setDensity] = React.useState<"comfortable" | "compact">("comfortable");
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [detail, setDetail] = React.useState<Trip | null>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);

  // "/" focuses search, the way most data tools do; ignored while typing in a field.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Rows matching everything except the status filter: the status popover counts come from these,
  // so each count says how many rows that status would add.
  const base = React.useMemo(() => {
    const from = range === "today" ? TODAY : range === "7d" ? daysBefore(TODAY, 6) : range === "month" ? "2026-12-01" : "";
    return TRIPS.filter((t) => {
      if (from && t.date < from) return false;
      if (vendor !== "all" && t.vendor !== vendor) return false;
      if (lanes.length && !lanes.includes(t.laneId)) return false;
      if (advanceOnly && t.advanceStatus !== "requested") return false;
      if (q) {
        const hay = `${t.id} ${t.vehicle} ${t.driver} ${laneName(t.laneId)} ${t.transporter}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [q, range, vendor, lanes, advanceOnly]);

  const rows = React.useMemo(() => {
    const f = statuses.length ? base.filter((t) => statuses.includes(t.status)) : base;
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...f].sort((a, b) => {
      const av = sort.key === "date" ? a.date : a[sort.key];
      const bv = sort.key === "date" ? b.date : b[sort.key];
      if (av === bv) return a.id < b.id ? dir : -dir;
      return av < bv ? -dir : dir;
    });
  }, [base, statuses, sort]);

  const counts = React.useMemo(() => {
    const c = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<TripStatus, number>;
    base.forEach((t) => { c[t.status] += 1; });
    return c;
  }, [base]);

  // The page belongs to one filter set: any change of filters or sort starts again at page 1.
  const filterKey = JSON.stringify([q, statuses, lanes, vendor, range, advanceOnly, sort]);
  const [paging, setPaging] = React.useState({ key: filterKey, page: 0 });
  const page = paging.key === filterKey ? paging.page : 0;
  const setPage = (p: number) => setPaging({ key: filterKey, page: p });
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const safePage = Math.min(page, pages - 1);
  const view = rows.slice(safePage * PAGE, safePage * PAGE + PAGE);

  const totals = React.useMemo(
    () => rows.reduce((s, t) => ({ freight: s.freight + (t.status === "cancelled" ? 0 : t.freight), km: s.km + t.km, adv: s.adv + t.advance }), { freight: 0, km: 0, adv: 0 }),
    [rows],
  );

  const chips: { key: string; label: string; clear: () => void }[] = [
    ...statuses.map((s) => ({ key: `s-${s}`, label: TRIP_STATUS_LABEL[s], clear: () => setStatuses((x) => x.filter((v) => v !== s)) })),
    ...lanes.map((l) => ({ key: `l-${l}`, label: laneName(l), clear: () => setLanes((x) => x.filter((v) => v !== l)) })),
    ...(vendor !== "all" ? [{ key: "v", label: vendor === "own" ? "Own trucks" : "Market trucks", clear: () => setVendor("all") }] : []),
    ...(range !== "all" ? [{ key: "r", label: range === "today" ? "Today" : range === "7d" ? "Last 7 days" : "December", clear: () => setRange("all") }] : []),
    ...(advanceOnly ? [{ key: "a", label: "Advance requested", clear: () => setAdvanceOnly(false) }] : []),
  ];
  const clearAll = () => {
    setStatuses([]); setLanes([]); setVendor("all"); setRange("all"); setAdvanceOnly(false); setQuery("");
  };

  const pageIds = view.map((t) => t.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someOnPage = pageIds.some((id) => selected.has(id));
  const toggleRow = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const togglePage = () => setSelected((s) => { const n = new Set(s); pageIds.forEach((id) => (allOnPage ? n.delete(id) : n.add(id))); return n; });

  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));

  return (
    <div className="ds-card ds-table-card">
      <div className="ds-toolbar">
        <label className="ds-search ds-search--white">
          <Search aria-hidden="true" />
          <input ref={searchRef} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search trips, trucks, drivers" aria-label="Search trips" />
          {query ? (
            <IconButton label="Clear search" size="sm" tone="inset" onClick={() => setQuery("")}><X /></IconButton>
          ) : (
            <span className="ds-kbd" aria-hidden="true">/</span>
          )}
        </label>

        <Popover
          pad={false}
          trigger={
            <button type="button" className="ds-filter-btn" data-active={statuses.length > 0}>
              <ListFilter aria-hidden="true" />Status
              {statuses.length > 0 && <span className="ds-count">{statuses.length}</span>}
            </button>
          }
        >
          <div style={{ width: 280, padding: 8 }} role="group" aria-label="Filter by status">
            <div style={{ padding: "8px 12px 6px", display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <PopoverTitle className="ds-popup-title" style={{ fontSize: 14 }}>Status</PopoverTitle>
              {statuses.length > 0 && <button type="button" className="ds-btn ds-btn--ghost ds-btn--sm" style={{ height: 26 }} onClick={() => setStatuses([])}>Clear</button>}
            </div>
            {STATUSES.map((s) => {
              const on = statuses.includes(s);
              return (
                <button
                  key={s}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  className="ds-menu-item"
                  style={{ width: "100%", border: 0, background: on ? "var(--ds-inset)" : "none", textAlign: "left" }}
                  onClick={() => setStatuses((x) => (on ? x.filter((v) => v !== s) : [...x, s]))}
                >
                  <span className="ds-check" data-checked={on || undefined} aria-hidden="true">{on && <Check strokeWidth={3} />}</span>
                  <Pill tone={STATUS_TONE[s]}>{TRIP_STATUS_LABEL[s]}</Pill>
                  <span className="ds-num ds-muted" style={{ marginLeft: "auto", fontSize: 13 }}>{counts[s]}</span>
                </button>
              );
            })}
          </div>
        </Popover>

        <Menu
          align="start"
          trigger={
            <button type="button" className="ds-filter-btn" data-active={lanes.length > 0}>
              <MapPin aria-hidden="true" />Lane
              {lanes.length > 0 && <span className="ds-count">{lanes.length}</span>}
            </button>
          }
        >
          <MenuLabel>Lanes on the rate card</MenuLabel>
          {LANES.map((l) => (
            <MenuCheck key={l.id} checked={lanes.includes(l.id)} onChange={(v) => setLanes((x) => (v ? [...x, l.id] : x.filter((i) => i !== l.id)))}>
              {l.from} → {l.to}
            </MenuCheck>
          ))}
        </Menu>

        <button type="button" className="ds-filter-btn" data-active={advanceOnly} aria-pressed={advanceOnly} onClick={() => setAdvanceOnly((v) => !v)}>
          <Wallet aria-hidden="true" />Advance requested
        </button>

        <div style={{ marginLeft: "auto" }} className="ds-row">
          <Segmented<Range>
            id="trip-range"
            label="Date range"
            value={range}
            onChange={setRange}
            items={[{ value: "today", label: "Today" }, { value: "7d", label: "7 days" }, { value: "month", label: "Month" }, { value: "all", label: "All" }]}
          />
        </div>
      </div>

      <div className="ds-row" style={{ marginTop: 12, justifyContent: "space-between" }}>
        <Segmented<Vendor>
          id="trip-vendor"
          label="Truck owner"
          value={vendor}
          onChange={setVendor}
          items={[{ value: "all", label: "All trucks" }, { value: "own", label: "Own" }, { value: "market", label: "Market" }]}
        />
        <div className="ds-row" style={{ gap: 8 }}>
          <Tip content={density === "compact" ? "Comfortable rows" : "Compact rows"}>
            <IconButton label="Row density" tone="inset" size="md" onClick={() => setDensity((d) => (d === "compact" ? "comfortable" : "compact"))}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                {density === "compact" ? <path d="M4 6h16M4 10h16M4 14h16M4 18h16" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
              </svg>
            </IconButton>
          </Tip>
          <Menu trigger={<IconButton label="Columns" tone="inset" size="md"><Columns3 /></IconButton>}>
            <MenuLabel>Show columns</MenuLabel>
            {COLS.map((c) => (
              <MenuCheck key={c.key} checked={cols[c.key]} onChange={(v) => setCols((x) => ({ ...x, [c.key]: v }))}>{c.label}</MenuCheck>
            ))}
          </Menu>
          <Button variant="secondary" size="md" onClick={() => void toast.running(new Promise((done) => window.setTimeout(done, 1600)), { title: `Exporting ${rows.length} trips`, done: "Booking sheet ready", failed: "Export failed" })}>
            <Download />Export
          </Button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {chips.length > 0 && (
          <motion.div
            className="ds-chips"
            initial={reduce ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1, marginTop: 14 }}
            exit={{ height: 0, opacity: 0, marginTop: 0 }}
            transition={{ duration: 0.24, ease: EASE }}
          >
            <AnimatePresence initial={false} mode="popLayout">
              {chips.map((c) => (
                <motion.span
                  key={c.key}
                  layout
                  className="ds-fchip"
                  initial={{ opacity: 0, scale: 0.85 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.85 }}
                  transition={{ duration: 0.18, ease: EASE }}
                >
                  {c.label}
                  <button type="button" aria-label={`Remove filter ${c.label}`} onClick={c.clear}><X /></button>
                </motion.span>
              ))}
            </AnimatePresence>
            <button type="button" className="ds-btn ds-btn--ghost ds-btn--sm" style={{ height: 30 }} onClick={clearAll}>Clear all</button>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="ds-table-summary" aria-live="polite">
        <span><b className="ds-num">{num(rows.length)}</b> of {num(TRIPS.length)} trips</span>
        <span>
          Freight <b className="ds-num">{rupees(totals.freight)}</b> · Distance <b className="ds-num">{num(totals.km)} km</b> · Advances <b className="ds-num">{rupees(totals.adv)}</b>
        </span>
      </div>

      {rows.length === 0 ? (
        <motion.div className="ds-state ds-state--empty" initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }}>
          <SearchX size={28} aria-hidden="true" style={{ color: "var(--ds-ink-3)" }} />
          <b>No trips match these filters</b>
          <p>{query ? `Nothing found for “${query}”.` : "Try a wider date range or fewer statuses."}</p>
          <Button variant="secondary" size="md" onClick={clearAll}>Clear filters</Button>
        </motion.div>
      ) : (
        <>
          <div className="ds-table-scroll">
            <table className="ds-table" data-density={density}>
              <thead>
                <tr>
                  <th style={{ width: 44 }}>
                    <Checkbox checked={allOnPage} indeterminate={!allOnPage && someOnPage} onChange={togglePage} label="Select all trips on this page" />
                  </th>
                  <SortHead k="date" sort={sort} onSort={sortBy}>Date</SortHead>
                  <th>Trip · truck</th>
                  {cols.driver && <th>Driver</th>}
                  {cols.lane && <th>Lane</th>}
                  {cols.transporter && <th>Transporter</th>}
                  <th>Status</th>
                  {cols.km && <SortHead k="km" right sort={sort} onSort={sortBy}>Distance</SortHead>}
                  {cols.advance && <SortHead k="advance" right sort={sort} onSort={sortBy}>Advance</SortHead>}
                  <SortHead k="freight" right sort={sort} onSort={sortBy}>Freight</SortHead>
                </tr>
              </thead>
              <tbody>
                {view.map((t) => {
                  const sel = selected.has(t.id);
                  const lane = laneById(t.laneId);
                  return (
                    <tr
                      key={t.id}
                      data-selected={sel}
                      tabIndex={0}
                      onClick={() => setDetail(t)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setDetail(t);
                        if (e.key === " ") { e.preventDefault(); toggleRow(t.id); }
                      }}
                      aria-label={`${t.id}, ${t.vehicle}, ${TRIP_STATUS_LABEL[t.status]}`}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <Checkbox checked={sel} onChange={() => toggleRow(t.id)} label={`Select ${t.id}`} />
                      </td>
                      <td className="ds-num">{shortDay(t.date)}</td>
                      <td><b className="ds-num">{t.vehicle}</b><small className="ds-num">{t.id}</small></td>
                      {cols.driver && <td>{t.driver}</td>}
                      {cols.lane && <td>{lane.from} → {lane.to}</td>}
                      {cols.transporter && <td>{t.transporter}</td>}
                      <td><Pill tone={STATUS_TONE[t.status]}>{TRIP_STATUS_LABEL[t.status]}</Pill></td>
                      {cols.km && <td className="ds-r ds-num">{num(t.km)} km</td>}
                      {cols.advance && (
                        <td className="ds-r ds-num">
                          {t.advance ? rupees(t.advance) : <span className="ds-dash-mark">—</span>}
                          {t.advanceStatus === "requested" && <small>Requested</small>}
                        </td>
                      )}
                      <td className="ds-r ds-num">
                        <b style={{ textDecoration: t.status === "cancelled" ? "line-through" : undefined }}>{rupees(t.freight)}</b>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="ds-list">
            {view.map((t) => (
              <li key={t.id}>
                <button type="button" className="ds-list-row" onClick={() => setDetail(t)}>
                  <b className="ds-num">{t.vehicle}</b>
                  <b className="ds-num" style={{ textAlign: "right" }}>{rupees(t.freight)}</b>
                  <small>{shortDay(t.date)} · {laneName(t.laneId)}</small>
                  <span style={{ justifySelf: "end" }}><Pill tone={STATUS_TONE[t.status]}>{TRIP_STATUS_LABEL[t.status]}</Pill></span>
                </button>
              </li>
            ))}
          </ul>

          <div className="ds-table-foot">
            <span className="ds-num">Rows {safePage * PAGE + 1}–{Math.min(rows.length, (safePage + 1) * PAGE)} of {rows.length}</span>
            <nav className="ds-pager" aria-label="Pages">
              <button type="button" aria-label="Previous page" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}><ChevronLeft size={16} /></button>
              {Array.from({ length: pages }, (_, i) => i)
                .filter((i) => i === 0 || i === pages - 1 || Math.abs(i - safePage) <= 1)
                .map((i, k, arr) => (
                  <React.Fragment key={i}>
                    {k > 0 && i - arr[k - 1]! > 1 && <span className="ds-muted" aria-hidden="true">…</span>}
                    <button type="button" aria-current={i === safePage ? "page" : undefined} onClick={() => setPage(i)} className="ds-num">{i + 1}</button>
                  </React.Fragment>
                ))}
              <button type="button" aria-label="Next page" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)}><ChevronRight size={16} /></button>
            </nav>
          </div>
        </>
      )}

      <AnimatePresence>
        {selected.size > 0 && (
          <motion.div
            className="ds-bulk"
            role="region"
            aria-label="Bulk actions"
            initial={reduce ? false : { opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
          >
            <span className="ds-num"><b>{selected.size}</b> selected</span>
            <Button variant="soft" size="sm" onClick={() => toast.note({ title: `${selected.size} trips added to Trip History PDF` })}><FileText />Trip History PDF</Button>
            <Button variant="accent" size="sm" onClick={() => { const n = selected.size; setSelected(new Set()); toast.saved({ title: `${n} trips marked unloaded` }); }}>Mark unloaded</Button>
            <IconButton label="Clear selection" size="sm" tone="ink" onClick={() => setSelected(new Set())}><X /></IconButton>
          </motion.div>
        )}
      </AnimatePresence>

      <TripSheet trip={detail} onClose={() => setDetail(null)} />
    </div>
  );
}

function TripSheet({ trip, onClose }: { trip: Trip | null; onClose: () => void }) {
  // Keep the last trip while the sheet animates out.
  const [last, setLast] = React.useState<Trip | null>(trip);
  if (trip && trip !== last) setLast(trip);
  const t = trip ?? last;
  if (!t) return null;
  const lane = laneById(t.laneId);
  const steps: { label: string; done: boolean }[] = [
    { label: "Indent received", done: true },
    { label: "Truck assigned", done: t.status !== "planned" },
    { label: "Loaded and moving", done: ["moving", "unloading", "unloaded"].includes(t.status) },
    { label: "Reached destination", done: ["unloading", "unloaded"].includes(t.status) },
    { label: "Unloaded", done: t.status === "unloaded" },
  ];
  const nowIdx = steps.findIndex((s) => !s.done);

  return (
    <Sheet
      open={trip !== null}
      onOpenChange={(o) => !o && onClose()}
      title={<span className="ds-num">{t.vehicle}</span>}
      subtitle={<span className="ds-num">{t.id} · {shortDay(t.date)} · {lane.from} → {lane.to}</span>}
      footer={
        <>
          <Button variant="secondary" size="md" style={{ flex: 1 }} onClick={onClose}>Close</Button>
          <Button size="md" style={{ flex: 1 }} disabled={t.status === "unloaded" || t.status === "cancelled"} onClick={() => { onClose(); toast.saved({ title: "Status updated", description: `${t.vehicle} moved to the next step` }); }}>
            Next step
          </Button>
        </>
      }
    >
      <div style={{ display: "grid", gap: 18 }}>
        <span style={{ justifySelf: "start" }}><Pill tone={STATUS_TONE[t.status]} dot>{TRIP_STATUS_LABEL[t.status]}</Pill></span>
        <dl className="ds-kv">
          <div><dt>Driver</dt><dd>{t.driver}</dd></div>
          <div><dt>Transporter</dt><dd>{t.transporter}</dd></div>
          <div><dt>Distance</dt><dd className="ds-num">{num(t.km)} km</dd></div>
          <div><dt>Freight</dt><dd className="ds-num">{rupees(t.freight)}</dd></div>
          <div><dt>Advance</dt><dd className="ds-num">{t.advance ? `${rupees(t.advance)} · ${t.advanceStatus}` : "None"}</dd></div>
          <div><dt>Balance due</dt><dd className="ds-num">{rupees(Math.max(0, t.freight - t.advance))}</dd></div>
        </dl>
        <div>
          <p className="ds-label">Progress</p>
          <ol className="ds-timeline">
            {steps.map((s, i) => (
              <li key={s.label} data-done={s.done} data-now={i === nowIdx && t.status !== "cancelled"}>
                <span className="ds-timeline-dot" aria-hidden="true">{s.done ? <Check strokeWidth={3} /> : null}</span>
                <span>{s.label}</span>
                <small>{s.done ? "Done" : i === nowIdx ? "Next" : ""}</small>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </Sheet>
  );
}
