"use client";

/** The approved Fleet Overview (showcase/sms.html), rebuilt with live interactions. Sample data only. */

import * as React from "react";
import Image from "next/image";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Bell, ChevronRight, Expand, FileUp, LineChart, LogOut, Plus, Route, Search, Settings, TrendingUp, Truck, UserRound, Wallet,
} from "lucide-react";
import {
  Button, CountUp, Delta, Dialog, Field, IconButton, Menu, MenuItem, MenuSeparator, Pill, PillTabs, Popover, PopoverTitle,
  Select, Tip,
} from "./primitives";
import { toast } from "./toast";
import { AreaChart, Dial, Gauges, Matrix, Ruler, SegBar, Spark, Ticks } from "./charts";
import {
  BOARD, LANES, MONTHLY_TRIPS, NOV_KM, NOV_LANES, REVENUE, TRACKED, crore, hm, lakh, laneName, num, rupees,
} from "./data";

const EASE = [0.22, 1, 0.36, 1] as const;
const NAV = ["Dashboard", "Daily board", "Trips", "Live tracking", "Finance"] as const;
type Nav = (typeof NAV)[number];

const ALERTS = [
  { title: "TN30BY4421 has no driver", note: "At TCR yard since 06:10", tone: "critical" as const },
  { title: "Advance requested · ₹8,500", note: "TN52AF1190 · Karthikeyan R", tone: "warning" as const },
  { title: "Insurance renews in 9 days", note: "TN36CA2087", tone: "info" as const },
];

export function Dashboard() {
  const [nav, setNav] = React.useState<Nav>("Dashboard");
  const [createOpen, setCreateOpen] = React.useState(false);
  const total = MONTHLY_TRIPS.at(-1)!.trips;
  const avgChange =
    MONTHLY_TRIPS.slice(1).reduce((s, m, i) => s + ((m.trips - MONTHLY_TRIPS[i]!.trips) / MONTHLY_TRIPS[i]!.trips) * 100, 0) /
    (MONTHLY_TRIPS.length - 1);

  return (
    <div className="ds-dash-frame">
      <div className="ds-dash">
        <header className="ds-dash-top">
          <span className="ds-wordmark">SMS<span>Logistics</span></span>
          <div className="ds-dash-tabs">
            <PillTabs id="dash-nav" label="Dashboard sections" items={NAV.map((n) => ({ value: n, label: n }))} value={nav} onChange={setNav} />
          </div>
          <label className="ds-search ds-dash-search">
            <Search aria-hidden="true" />
            <input type="search" placeholder="Search ..." aria-label="Search vehicles, trips, drivers" />
          </label>
          <Popover
            align="end"
            pad={false}
            trigger={<IconButton label="Alerts" count={ALERTS.length}><Bell /></IconButton>}
          >
            <div style={{ width: 320, padding: 8 }}>
              <div style={{ padding: "10px 12px 6px" }}>
                <PopoverTitle className="ds-popup-title">Alerts</PopoverTitle>
                <p className="ds-popup-sub">{ALERTS.length} need someone today</p>
              </div>
              {ALERTS.map((a) => (
                <button key={a.title} type="button" className="ds-menu-item" style={{ width: "100%", border: 0, background: "none", textAlign: "left", minHeight: 58, alignItems: "center" }}>
                  <Pill tone={a.tone} dot>{a.tone === "critical" ? "Now" : a.tone === "warning" ? "Today" : "Soon"}</Pill>
                  <span style={{ display: "grid" }}>
                    <b style={{ fontSize: 14, color: "var(--ds-ink)" }}>{a.title}</b>
                    <small className="ds-muted" style={{ fontSize: 12 }}>{a.note}</small>
                  </span>
                </button>
              ))}
            </div>
          </Popover>
          <Menu trigger={<button type="button" className="ds-avatar" aria-label="Account: Kavitha S">KS</button>}>
            <div style={{ padding: "10px 12px 8px" }}>
              <b style={{ display: "block", fontSize: 14 }}>Kavitha S</b>
              <small className="ds-muted">Operations · SMS Logistics</small>
            </div>
            <MenuSeparator />
            <MenuItem icon={<UserRound />}>Profile</MenuItem>
            <MenuItem icon={<Settings />} kbd="⌘ ,">Settings</MenuItem>
            <MenuSeparator />
            <MenuItem icon={<LogOut />} danger>Sign out</MenuItem>
          </Menu>
        </header>

        <section className="ds-dash-head">
          <div>
            <p className="ds-eyebrow">Saturday 12 December · 26 trucks on the road</p>
            <h3 className="ds-dash-title">Fleet Overview</h3>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 14 }}>
            <p className="ds-dash-meta">Updated 12 seconds ago</p>
            <div className="ds-row" style={{ gap: 8 }}>
              <Tip content="Request advance"><IconButton label="Request advance" tone="white"><Wallet /></IconButton></Tip>
              <Tip content="Import Excel"><IconButton label="Import Excel" tone="white"><FileUp /></IconButton></Tip>
              <Tip content="Reports"><IconButton label="Reports" tone="white"><LineChart /></IconButton></Tip>
              <Button onClick={() => setCreateOpen(true)}><Plus />Create trip</Button>
            </div>
          </div>
        </section>

        <div className="ds-bento">
          <div className="ds-bento-main">
            <article className="ds-card ds-hcard">
              <div className="ds-delivery">
                <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                  <header className="ds-card-head">
                    <div>
                      <p className="ds-eyebrow">Trips completed</p>
                      <h4 className="ds-card-title">Monthly trips</h4>
                    </div>
                    <Delta value={avgChange} title="Average month-on-month change, June to November" />
                  </header>
                  <div style={{ marginTop: "auto", paddingTop: 30 }}>
                    <AreaChart data={MONTHLY_TRIPS} label="Completed trips per month" unit="trips" />
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateRows: "1fr 1fr", gap: 12 }}>
                  <section className="ds-tile ds-kpi">
                    <p className="ds-label" style={{ color: "var(--ds-ink-2)", fontSize: 14 }}>Trips in November</p>
                    <p className="ds-kpi-row">
                      <span className="ds-kpi-icon"><Route /></span>
                      <span className="ds-kpi-value"><CountUp value={total} /></span>
                      <span className="ds-kpi-unit">trips</span>
                    </p>
                  </section>
                  <section className="ds-tile ds-kpi">
                    <p className="ds-label" style={{ color: "var(--ds-ink-2)", fontSize: 14 }}>Distance run</p>
                    <p className="ds-kpi-row">
                      <span className="ds-kpi-icon"><Truck /></span>
                      <span className="ds-kpi-value"><CountUp value={NOV_KM / 100_000} format={(n) => n.toFixed(2)} /></span>
                      <span className="ds-kpi-unit">lakh km</span>
                    </p>
                  </section>
                </div>
              </div>
            </article>

            <article className="ds-card ds-hcard">
              <header className="ds-card-head">
                <div>
                  <p className="ds-eyebrow">Top lanes · November</p>
                  <h4 className="ds-card-title">Where trucks went</h4>
                </div>
                <Tip content="All lanes"><IconButton label="All lanes" tone="inset" size="md"><ChevronRight /></IconButton></Tip>
              </header>
              <ul style={{ marginTop: 26 }}>
                {NOV_LANES.map((l) => {
                  const pct = Math.round((l.trips / total) * 100);
                  return (
                    <li key={l.laneId} className="ds-lane">
                      <div className="ds-lane-row">
                        <span className="ds-lane-badge" aria-hidden="true">{l.badge}</span>
                        <span className="ds-lane-name">{laneName(l.laneId)}</span>
                        <span className="ds-lane-pct ds-num">{l.trips} · {pct}%</span>
                      </div>
                      <SegBar value={pct} label={`${l.trips} of ${total} trips, ${pct} percent`} />
                    </li>
                  );
                })}
              </ul>
            </article>

            <TrackingCard />
          </div>

          <div className="ds-bento-side">
            <BoardCard />
            <RevenueCard />
          </div>
        </div>
      </div>
      <CreateTripDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}

/* ---------------------------------------------------------------- Tracking */

function TrackingCard() {
  const [vehicle, setVehicle] = React.useState(TRACKED[0]!.vehicle);
  const t = TRACKED.find((x) => x.vehicle === vehicle)!;
  const [bar, setBar] = React.useState<number | null>(null);
  const kmpl = bar === null ? t.kmpl : t.stretches[bar]! / 10 + 2;
  const payloadPct = Math.round((t.payloadKg / t.capacityKg) * 100);

  return (
    <article className="ds-card ds-track ds-hcard">
      <figure className="ds-live">
        <Image src="/design-system/truck-highway.jpg" alt="A tanker truck on a hill highway" fill sizes="(max-width: 1024px) 100vw, 300px" />
        <span className="ds-pill ds-pill--live"><i aria-hidden="true" />{t.speed > 0 ? "Live" : "Parked"}</span>
        <div className="ds-live-tools">
          <Tip content="Open in Live tracking"><IconButton label="Open in Live tracking" tone="white" size="md"><Expand /></IconButton></Tip>
        </div>
        <Dial speed={t.speed} />
        <figcaption className="ds-live-read">
          <span>01 : 38 PM</span>
          <b className="ds-num">{t.speed} KM/H</b>
          <span>{t.kmLeft > 0 ? `${t.kmLeft} km left` : "Arrived"}</span>
        </figcaption>
      </figure>

      <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <header className="ds-card-head">
          <div>
            <p className="ds-eyebrow">Live tracking · {t.vehicle}</p>
            <AnimatePresence mode="wait" initial={false}>
              <motion.h4
                key={t.laneId}
                className="ds-card-title"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22, ease: EASE }}
              >
                {laneName(t.laneId)}
              </motion.h4>
            </AnimatePresence>
          </div>
          <div className="ds-track-select">
            <Select
              id="track-vehicle"
              value={vehicle}
              onChange={setVehicle}
              placeholder="Choose a truck"
              items={TRACKED.map((x) => ({ value: x.vehicle, label: x.vehicle, note: x.speed > 0 ? `${x.speed} km/h` : "Parked" }))}
            />
          </div>
        </header>

        <div className="ds-track-grid">
          <div style={{ display: "grid", gap: 12 }}>
            <section className="ds-tile">
              <div className="ds-person">
                <span className="ds-avatar ds-avatar--soft" aria-hidden="true">{t.initials}</span>
                <div><b>{t.driver}</b><small>{t.model}</small></div>
              </div>
              <div className="ds-prog-head"><span>Driving today</span><b className="ds-num">{hm(t.drivingMin)}</b></div>
              <Ruler value={(t.drivingMin / 600) * 100} label={`${hm(t.drivingMin)} of a 10 hour day`} />
              <div className="ds-ruler-scale"><span>0 h</span><span>10 h</span></div>
            </section>
            <section className="ds-tile" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 16 }}>
              <div className="ds-prog-head" style={{ margin: 0 }}><span>Payload</span><b className="ds-num">{num(t.payloadKg)} kg</b></div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
                <div>
                  <p className="ds-big"><CountUp value={payloadPct} duration={0.6} /><small>%</small></p>
                  <p className="ds-label" style={{ marginTop: 8 }}>of {t.capacityKg / 1000} T capacity</p>
                </div>
                <Matrix cells="..a.a...b..c.aacabab" />
              </div>
            </section>
          </div>

          <section className="ds-tile" style={{ display: "flex", flexDirection: "column" }}>
            <div className="ds-prog-head" style={{ marginTop: 0 }}>
              <span>Vehicle health</span>
              <Pill tone={Math.min(...Object.values(t.health)) < 50 ? "warning" : "good"}>
                {Math.min(...Object.values(t.health)) < 50 ? "Check diesel" : "Healthy"}
              </Pill>
            </div>
            <Gauges values={t.health} />
            <div className="ds-prog-head" style={{ marginTop: 18 }}>
              <span>{bar === null ? "Mileage this trip" : `Stretch ${bar + 1} of ${t.stretches.length}`}</span>
              <b className="ds-num">{t.dieselL} L diesel</b>
            </div>
            <Spark values={t.stretches} label="Kilometres per litre for each stretch of the trip" onHover={setBar} />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginTop: "auto", paddingTop: 12 }}>
              <p className="ds-big ds-num">{kmpl.toFixed(1)}<small>km/L</small></p>
              <p className="ds-label">{laneName(t.laneId)}</p>
            </div>
          </section>
        </div>
      </div>
    </article>
  );
}

/* ---------------------------------------------------------------- Daily board */

function BoardCard() {
  const reduce = useReducedMotion();
  const [open, setOpen] = React.useState<string | null>("TN52AF1190");
  const [paid, setPaid] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const tone = { moving: "moving", unloading: "warning", nodriver: "critical", planned: "info" } as const;
  const label = { moving: "Moving", unloading: "Waiting for unloading", nodriver: "No driver", planned: "Waiting for loading" } as const;

  const pay = () => {
    setBusy(true);
    window.setTimeout(() => {
      setBusy(false);
      setConfirm(false);
      setPaid(true);
      toast.saved({ title: "Advance paid · ₹8,500", description: "TN52AF1190 · Karthikeyan R", undo: () => setPaid(false) });
    }, 900);
  };

  return (
    <article className="ds-card ds-hcard">
      <header className="ds-card-head">
        <div>
          <p className="ds-eyebrow">Daily board</p>
          <h4 className="ds-card-title">Trucks right now</h4>
        </div>
      </header>
      <ul className="ds-truck-list">
        {BOARD.map((b) => {
          const isOpen = open === b.vehicle && "laneId" in b;
          return (
            <li key={b.vehicle} style={{ borderRadius: 20, background: isOpen ? "var(--ds-inset)" : undefined, transition: "background-color 180ms" }}>
              <button
                type="button"
                className="ds-truck"
                aria-expanded={"laneId" in b ? isOpen : undefined}
                onClick={() => "laneId" in b && setOpen(isOpen ? null : b.vehicle)}
                style={{ background: isOpen ? "transparent" : undefined, cursor: "laneId" in b ? "pointer" : "default" }}
              >
                <span className={`ds-cab ds-cab--${b.tone}`} aria-hidden="true" />
                <span><b className="ds-num">{b.vehicle}</b><small>{b.place}</small></span>
                <Pill tone={tone[b.status]}>{label[b.status]}</Pill>
              </button>
              <AnimatePresence initial={false}>
                {isOpen && "laneId" in b && (
                  <motion.div
                    className="ds-truck-detail"
                    initial={reduce ? false : { height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.32, ease: EASE }}
                  >
                    <div className="ds-truck-detail-inner" style={{ paddingLeft: 12 }}>
                      <div className="ds-prog-head" style={{ marginTop: 4 }}>
                        <span>{laneName(b.laneId!)}</span>
                        <b className="ds-num">{b.unloadedT} / {b.loadT} T · {Math.round((b.unloadedT! / b.loadT!) * 100)}%</b>
                      </div>
                      <Ticks value={(b.unloadedT! / b.loadT!) * 100} label={`${b.unloadedT} of ${b.loadT} tonnes unloaded`} />
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 12 }}>
                        <p className="ds-row" style={{ gap: 8, fontSize: 13 }}>
                          <Wallet size={18} aria-hidden="true" />
                          <b className="ds-num">{rupees(b.advance!)}</b>
                          <AnimatePresence mode="wait" initial={false}>
                            <motion.span key={String(paid)} initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }} transition={{ duration: 0.18 }}>
                              <Pill tone={paid ? "good" : "warning"}>{paid ? "Paid" : "Requested"}</Pill>
                            </motion.span>
                          </AnimatePresence>
                        </p>
                        <Button size="sm" disabled={paid} onClick={() => setConfirm(true)}>{paid ? "Paid" : "Pay advance"}</Button>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </li>
          );
        })}
      </ul>
      <p className="ds-board-foot"><a href="#trips">View all 26</a> · 6 waiting for loading · 1 maintenance</p>

      <Dialog
        open={confirm}
        onOpenChange={(o) => !busy && setConfirm(o)}
        title="Pay ₹8,500 to Karthikeyan R?"
        description="The advance moves from requested to paid on trip TN52AF1190 · Perundurai → Cochin Port. It is recovered when the trip settles."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>Cancel</Button>
            <Button variant="accent" loading={busy} onClick={pay}>Pay ₹8,500</Button>
          </>
        }
      />
    </article>
  );
}

/* ---------------------------------------------------------------- Revenue */

function RevenueCard() {
  const reduce = useReducedMotion();
  const change = ((REVENUE.current - REVENUE.previous) / REVENUE.previous) * 100;
  const target = 32_000_000;
  return (
    <article className="ds-card ds-hcard" style={{ display: "flex", flexDirection: "column" }}>
      <header className="ds-card-head">
        <div>
          <p className="ds-eyebrow">Finance · {REVENUE.month}</p>
          <h4 className="ds-card-title">Revenue</h4>
        </div>
        <Tip content="Open finance"><IconButton label="Open finance" tone="accent"><TrendingUp /></IconButton></Tip>
      </header>
      <Popover
        openOnHover
        align="center"
        trigger={
          <button type="button" className="ds-revenue-track" style={{ border: 0, width: "100%", cursor: "default" }} aria-label={`Revenue ${crore(REVENUE.current)} of ${crore(target)} target`}>
            <motion.span
              className="ds-revenue-pill ds-num"
              initial={reduce ? false : { width: "34%" }}
              whileInView={{ width: `${(REVENUE.current / target) * 100 * 0.78}%` }}
              viewport={{ once: true }}
              transition={{ duration: 1, ease: EASE }}
            >
              {crore(REVENUE.current)}
            </motion.span>
            <Pill tone="good">On track</Pill>
          </button>
        }
      >
        <div className="ds-quick">
          <div>
            <PopoverTitle className="ds-popup-title">November against target</PopoverTitle>
            <p className="ds-popup-sub">Invoiced freight, before advances</p>
          </div>
          <div className="ds-quick-grid">
            <div><small>Invoiced</small><b className="ds-num">{crore(REVENUE.current)}</b></div>
            <div><small>Target</small><b className="ds-num">{crore(target)}</b></div>
            <div><small>October</small><b className="ds-num">{crore(REVENUE.previous)}</b></div>
            <div><small>To go</small><b className="ds-num">{crore(target - REVENUE.current)}</b></div>
          </div>
        </div>
      </Popover>
      <div className="ds-revenue-foot">
        <div>
          <p className="ds-big ds-num">+<CountUp value={change} format={(n) => n.toFixed(1)} /><small>%</small></p>
          <p className="ds-label" style={{ marginTop: 8 }}>vs October {crore(REVENUE.previous)}</p>
        </div>
        <p style={{ width: 140, color: "var(--ds-ink-2)", fontSize: 15, lineHeight: 1.35 }}>
          Advances: {lakh(REVENUE.advancesPaid)} paid, {REVENUE.advancesRequested} requested
        </p>
      </div>
    </article>
  );
}

/* ---------------------------------------------------------------- Create trip */

function CreateTripDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [vehicle, setVehicle] = React.useState<string | null>(null);
  const [lane, setLane] = React.useState<string | null>(null);
  const [tried, setTried] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const ready = vehicle && lane;

  const submit = () => {
    setTried(true);
    if (!ready) return;
    setBusy(true);
    window.setTimeout(() => {
      setBusy(false);
      onOpenChange(false);
      toast.saved({ title: "Trip created", description: `${vehicle} · ${laneName(lane!)}` });
      setVehicle(null);
      setLane(null);
      setTried(false);
    }, 800);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { if (!busy) { onOpenChange(o); if (!o) setTried(false); } }}
      title="Create trip"
      description="Freight is filled from the lane rate card."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button loading={busy} onClick={submit}>Create trip</Button>
        </>
      }
    >
      <div style={{ display: "grid", gap: 16, marginTop: 20 }}>
        <Field label="Truck" htmlFor="ct-vehicle" error={tried && !vehicle ? "Choose a truck" : null}>
          <Select
            id="ct-vehicle"
            value={vehicle}
            onChange={setVehicle}
            placeholder="Choose a truck"
            invalid={tried && !vehicle}
            describedBy="ct-vehicle-msg"
            items={["TN36BX4172", "TN36CC7702", "TN30BY4421", "TN52AH3316"].map((v) => ({ value: v, label: v }))}
          />
        </Field>
        <Field label="Lane" htmlFor="ct-lane" error={tried && !lane ? "Choose a lane" : null} hint={lane ? `Freight ${rupees(LANES.find((l) => l.id === lane)!.freight)}` : undefined}>
          <Select
            id="ct-lane"
            value={lane}
            onChange={setLane}
            placeholder="Choose a lane"
            invalid={tried && !lane}
            describedBy="ct-lane-msg"
            items={LANES.map((l) => ({ value: l.id, label: `${l.from} → ${l.to}`, note: `${l.km} km` }))}
          />
        </Field>
      </div>
    </Dialog>
  );
}
