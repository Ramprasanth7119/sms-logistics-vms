"use client";

/** Component and foundation sections of the /design-system route. */

import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  Archive, ArrowRight, ChevronDown, Copy, Download, Ellipsis, Pencil, Plus, RefreshCw, Trash2, Wallet, WifiOff,
} from "lucide-react";
import {
  Button, ChoiceGroup, Delta, Dialog, Field, IconButton, Menu, MenuItem, MenuSeparator, Pill, PillTabs, Popover, PopoverClose,
  PopoverTitle, Segmented, Select, Sheet, Slider, Switch, Tip, UnderlineTabs, useAppDark,
} from "./primitives";
import { TRIPS, rupees } from "./data";
import { toast } from "./toast";

const EASE = [0.22, 1, 0.36, 1] as const;

/* ---------------------------------------------------------------- Buttons */

export function ButtonsSection() {
  const [loading, setLoading] = React.useState(false);
  const run = () => {
    setLoading(true);
    window.setTimeout(() => { setLoading(false); toast.saved({ title: "Saved", description: "Rate card updated for 6 lanes" }); }, 1200);
  };
  return (
    <div className="ds-grid ds-cols-12">
      <div className="ds-card ds-span-7">
        <p className="ds-spec-label">Variants · one primary per screen, in ink</p>
        <div className="ds-row">
          <Button><Plus />Create trip</Button>
          <Button variant="accent">Pay advance</Button>
          <Button variant="secondary">Export</Button>
          <Button variant="soft">Filters</Button>
          <Button variant="ghost">Cancel</Button>
          <Button variant="danger"><Trash2 />Delete</Button>
        </div>
        <p className="ds-spec-label">Sizes · 48, 40 and 32 px</p>
        <div className="ds-row">
          <Button>Large</Button>
          <Button size="md">Medium</Button>
          <Button size="sm">Small</Button>
          <Button variant="secondary" size="md">Keyboard <span className="ds-kbd">N</span></Button>
        </div>
        <p className="ds-spec-label">States · press, loading, disabled</p>
        <div className="ds-row">
          <Button loading={loading} onClick={run}>Save rate card</Button>
          <Button disabled>Not allowed</Button>
          <div className="ds-split">
            <Button onClick={() => toast.saved({ title: "Excel exported" })}><Download />Export Excel</Button>
            <Menu trigger={<Button aria-label="More export formats"><ChevronDown /></Button>}>
              <MenuItem icon={<Download />}>Booking sheet layout</MenuItem>
              <MenuItem icon={<Download />}>Indent sheet layout</MenuItem>
              <MenuItem icon={<Download />}>Trip History PDF</MenuItem>
            </Menu>
          </div>
        </div>
      </div>
      <div className="ds-card ds-span-5">
        <p className="ds-spec-label">Icon buttons · always with a tooltip and a name</p>
        <div className="ds-row">
          <Tip content="Request advance"><IconButton label="Request advance"><Wallet /></IconButton></Tip>
          <Tip content="Request advance"><IconButton label="Request advance" tone="white"><Wallet /></IconButton></Tip>
          <Tip content="Edit"><IconButton label="Edit" tone="inset" size="md"><Pencil /></IconButton></Tip>
          <Tip content="Add truck"><IconButton label="Add truck" tone="ink"><Plus /></IconButton></Tip>
          <Tip content="Open finance"><IconButton label="Open finance" tone="accent"><ArrowRight /></IconButton></Tip>
        </div>
        <p className="ds-spec-label">Row actions</p>
        <div className="ds-tile" style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="ds-cab ds-cab--orange" aria-hidden="true" />
          <span style={{ flex: 1 }}><b style={{ display: "block", fontSize: 15 }} className="ds-num">TN36BX4172</b><small className="ds-muted">Tata Signa 4825 · own</small></span>
          <Menu trigger={<IconButton label="Actions for TN36BX4172" tone="white" size="md"><Ellipsis /></IconButton>}>
            <MenuItem icon={<Pencil />} kbd="E">Edit truck</MenuItem>
            <MenuItem icon={<Copy />} kbd="⌘ D">Duplicate</MenuItem>
            <MenuItem icon={<Archive />}>Move to maintenance</MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Trash2 />} danger>Remove from fleet</MenuItem>
          </Menu>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Status and navigation */

export function StatusSection() {
  const [tab, setTab] = React.useState("board");
  const [view, setView] = React.useState("week");
  const [u, setU] = React.useState("overview");
  return (
    <div className="ds-grid ds-cols-12">
      <div className="ds-card ds-span-6">
        <p className="ds-spec-label">Trip and truck status · pale tint, dark text of the same hue</p>
        <div className="ds-row">
          <Pill tone="info">Waiting for loading</Pill>
          <Pill tone="neutral">Assigned</Pill>
          <Pill tone="moving">Moving</Pill>
          <Pill tone="warning">Waiting for unloading</Pill>
          <Pill tone="good">Unloaded</Pill>
          <Pill tone="critical">No driver</Pill>
          <Pill tone="critical">Cancelled</Pill>
        </div>
        <p className="ds-spec-label">Money and alerts</p>
        <div className="ds-row">
          <Pill tone="warning" dot>Requested</Pill>
          <Pill tone="good" dot>Paid</Pill>
          <Pill tone="neutral" dot>Settled</Pill>
          <span className="ds-pill ds-pill--live"><i aria-hidden="true" />Live</span>
        </div>
        <p className="ds-spec-label">Change against last period</p>
        <div className="ds-row">
          <Delta value={4.1} />
          <Delta value={-1.4} />
          <Delta value={0} />
        </div>
      </div>
      <div className="ds-card ds-span-6">
        <p className="ds-spec-label">Main navigation · the indicator slides</p>
        <PillTabs id="demo-nav" label="Sections" size="md" value={tab} onChange={setTab} items={[{ value: "board", label: "Daily board" }, { value: "trips", label: "Trips" }, { value: "fleet", label: "Vehicles" }, { value: "fin", label: "Finance" }]} />
        <p className="ds-spec-label">Segmented control · switches a view in place</p>
        <Segmented id="demo-seg" label="Period" value={view} onChange={setView} items={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "year", label: "Year" }]} />
        <p className="ds-spec-label">Tabs inside a card or sheet</p>
        <UnderlineTabs id="demo-u" label="Truck detail" value={u} onChange={setU} items={[{ value: "overview", label: "Overview" }, { value: "docs", label: "Documents" }, { value: "fuel", label: "Fuel and toll" }, { value: "history", label: "History" }]} />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Forms */

type Purpose = "diesel" | "toll" | "food";

export function FormsSection() {
  const [driver, setDriver] = React.useState<string | null>(null);
  const [amount, setAmount] = React.useState("");
  const [purpose, setPurpose] = React.useState<Purpose>("diesel");
  const [note, setNote] = React.useState("");
  const [notify, setNotify] = React.useState(true);
  const [recover, setRecover] = React.useState(true);
  const [limit, setLimit] = React.useState(10_000);
  const [tried, setTried] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const value = Number(amount.replace(/[^\d]/g, ""));
  const errors = {
    driver: !driver ? "Choose the driver who asked" : null,
    amount: !amount ? "Enter an amount" : value < 100 ? "The smallest advance is ₹100" : value > limit ? `Above the ${rupees(limit)} limit for one advance` : null,
  };
  const valid = !errors.driver && !errors.amount;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!valid) {
      toast.warning({ title: "Check the highlighted fields" });
      return;
    }
    setBusy(true);
    window.setTimeout(() => {
      setBusy(false);
      setTried(false);
      toast.saved({ title: `Advance requested · ${rupees(value)}`, description: `${driver} · ${purpose}`, undo: () => undefined });
      setAmount("");
      setNote("");
    }, 1000);
  };

  return (
    <div className="ds-grid ds-cols-12">
      <form className="ds-card ds-span-7" onSubmit={submit} noValidate>
        <header className="ds-card-head">
          <div>
            <p className="ds-eyebrow">Advances</p>
            <h3 className="ds-card-title">Request an advance</h3>
          </div>
          <Pill tone="neutral">Sample form</Pill>
        </header>
        <div className="ds-form">
          <Field label="Driver" htmlFor="f-driver" error={tried ? errors.driver : null}>
            <Select
              id="f-driver"
              value={driver}
              onChange={setDriver}
              placeholder="Choose a driver"
              invalid={tried && !!errors.driver}
              describedBy="f-driver-msg"
              items={[...new Set(TRIPS.map((t) => t.driver))].sort().map((d) => ({ value: d, label: d }))}
            />
          </Field>
          <Field label="Amount" htmlFor="f-amount" hint={`Up to ${rupees(limit)}`} error={tried ? errors.amount : null}>
            <div className="ds-affix">
              <span aria-hidden="true">₹</span>
              <input
                id="f-amount"
                className="ds-input ds-num"
                inputMode="numeric"
                autoComplete="off"
                placeholder="2,500"
                value={amount}
                aria-invalid={tried && !!errors.amount}
                aria-describedby="f-amount-msg"
                onChange={(e) => {
                  const digits = e.target.value.replace(/[^\d]/g, "").slice(0, 7);
                  setAmount(digits ? Number(digits).toLocaleString("en-IN") : "");
                }}
              />
            </div>
          </Field>
          <div className="ds-field ds-full">
            <span className="ds-field-label">Purpose</span>
            <ChoiceGroup<Purpose>
              label="Purpose"
              value={purpose}
              onChange={setPurpose}
              items={[
                { value: "diesel", title: "Diesel", note: "Fuel on the road" },
                { value: "toll", title: "Toll", note: "FASTag top-up" },
                { value: "food", title: "Food and stay", note: "Batta" },
              ]}
            />
          </div>
          <Field label="Note for finance" optional htmlFor="f-note" className="ds-full" hint={`${note.length} / 160`}>
            <textarea id="f-note" className="ds-textarea" maxLength={160} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Where and why, if it helps finance" aria-describedby="f-note-msg" />
          </Field>
          <Field label="Most for one advance" htmlFor="f-limit" className="ds-full">
            <div className="ds-row" style={{ justifyContent: "space-between", marginTop: -4 }}>
              <span className="ds-muted" style={{ fontSize: 13 }}>Set by the owner</span>
              <b className="ds-num">{rupees(limit)}</b>
            </div>
            <Slider value={limit} onChange={setLimit} min={2000} max={25_000} step={500} label="Most for one advance" format={rupees} />
          </Field>
        </div>
        <div className="ds-form-foot">
          <span className="ds-hint">The driver sees it in their account once finance pays.</span>
          <div className="ds-row" style={{ gap: 8 }}>
            <Button variant="ghost" onClick={() => { setTried(false); setAmount(""); setDriver(null); setNote(""); }}>Reset</Button>
            <Button type="submit" loading={busy}>Request advance</Button>
          </div>
        </div>
      </form>

      <div className="ds-span-5 ds-stack">
        <div className="ds-card">
          <p className="ds-spec-label">Switches · effect is immediate</p>
          <div className="ds-stack" style={{ gap: 8 }}>
            <label className="ds-switch-row">
              <span><b>Tell the driver</b><small>Push message when it is paid</small></span>
              <Switch checked={notify} onChange={setNotify} label="Tell the driver" />
            </label>
            <label className="ds-switch-row">
              <span><b>Recover on settlement</b><small>Taken from the trip balance</small></span>
              <Switch checked={recover} onChange={setRecover} label="Recover on settlement" />
            </label>
          </div>
        </div>
        <div className="ds-card">
          <p className="ds-spec-label">Text fields</p>
          <div className="ds-stack">
            <Field label="Registration" htmlFor="f-reg" hint="As printed on the RC">
              <input id="f-reg" className="ds-input ds-num" defaultValue="TN36BX4172" aria-describedby="f-reg-msg" />
            </Field>
            <Field label="Odometer" htmlFor="f-odo" error="Lower than the last reading, 1,84,220 km">
              <input id="f-odo" className="ds-input ds-num" defaultValue="1,82,900" aria-invalid="true" aria-describedby="f-odo-msg" />
            </Field>
            <Field label="Vendor code" htmlFor="f-ven" hint="Locked after the first trip">
              <input id="f-ven" className="ds-input" defaultValue="MRF-0042" disabled aria-describedby="f-ven-msg" />
            </Field>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Overlays */

export function OverlaysSection() {
  const [dialog, setDialog] = React.useState(false);
  const [sheet, setSheet] = React.useState(false);
  return (
    <div className="ds-grid ds-cols-3">
      <div className="ds-card">
        <h3 style={{ fontSize: 18, fontWeight: 600 }}>Popover</h3>
        <p className="ds-card-note">Light, dismissable, for a quick look or a small edit.</p>
        <div className="ds-row" style={{ marginTop: 18 }}>
          <Popover trigger={<Button variant="secondary" size="md">Quick view</Button>}>
            <div className="ds-quick">
              <div className="ds-quick-head">
                <span className="ds-avatar ds-avatar--soft" aria-hidden="true">MS</span>
                <div>
                  <PopoverTitle className="ds-popup-title">Murugan S</PopoverTitle>
                  <p className="ds-popup-sub">TN36BX4172 · on trip</p>
                </div>
              </div>
              <div className="ds-quick-grid">
                <div><small>Trips this month</small><b className="ds-num">21</b></div>
                <div><small>Advance open</small><b className="ds-num">₹2,500</b></div>
              </div>
              <PopoverClose render={<Button size="sm" variant="soft">Close</Button>} />
            </div>
          </Popover>
          <Popover openOnHover trigger={<button type="button" className="ds-btn ds-btn--ghost ds-btn--md" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>Hover card</button>}>
            <p style={{ maxWidth: 220, fontSize: 14 }}>Opens on hover after 180 ms and on keyboard focus with Enter.</p>
          </Popover>
        </div>
      </div>
      <div className="ds-card">
        <h3 style={{ fontSize: 18, fontWeight: 600 }}>Dialog</h3>
        <p className="ds-card-note">For a decision that needs a stop: money, deletes.</p>
        <div className="ds-row" style={{ marginTop: 18 }}>
          <Button variant="danger" size="md" onClick={() => setDialog(true)}><Trash2 />Delete batch</Button>
        </div>
        <Dialog
          open={dialog}
          onOpenChange={setDialog}
          title="Delete import batch 14?"
          description="Its 38 trips go back to the Excel sheet state. You can import the file again."
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(false)}>Keep</Button>
              <Button variant="danger-solid" onClick={() => { setDialog(false); toast.saved({ title: "Batch 14 deleted", description: "38 trips removed", undo: () => undefined }); }}>Delete batch</Button>
            </>
          }
        />
      </div>
      <div className="ds-card">
        <h3 style={{ fontSize: 18, fontWeight: 600 }}>Sheet and toast</h3>
        <p className="ds-card-note">A sheet keeps the list in view; a toast confirms.</p>
        <div className="ds-row" style={{ marginTop: 18 }}>
          <Button variant="secondary" size="md" onClick={() => setSheet(true)}>Open sheet</Button>
          <Button variant="soft" size="md" onClick={() => toast.failed({ title: "Sync failed", reason: "3 changes wait on the phone", retry: () => toast.saved({ title: "Synced 3 changes" }) })}>Error toast</Button>
        </div>
        <Sheet open={sheet} onOpenChange={setSheet} title="Fuel entry" subtitle="TN52AF1190 · 11 Dec" footer={<Button style={{ flex: 1 }} onClick={() => setSheet(false)}>Done</Button>}>
          <dl className="ds-kv">
            <div><dt>Litres</dt><dd className="ds-num">168 L</dd></div>
            <div><dt>Rate</dt><dd className="ds-num">₹92.40</dd></div>
            <div><dt>Amount</dt><dd className="ds-num">₹15,523</dd></div>
            <div><dt>Bunk</dt><dd>IOCL Perundurai</dd></div>
          </dl>
        </Sheet>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- States */

export function StatesSection() {
  const [loading, setLoading] = React.useState(true);
  React.useEffect(() => {
    if (!loading) return;
    const id = window.setTimeout(() => setLoading(false), 2200);
    return () => window.clearTimeout(id);
  }, [loading]);
  return (
    <div className="ds-grid ds-cols-3">
      <div className="ds-card">
        <div className="ds-row" style={{ justifyContent: "space-between" }}>
          <h3 style={{ fontSize: 18, fontWeight: 600 }}>Loading</h3>
          <Tip content="Load again"><IconButton label="Load again" tone="inset" size="sm" onClick={() => setLoading(true)}><RefreshCw /></IconButton></Tip>
        </div>
        <div style={{ marginTop: 16, display: "grid", gap: 10 }} aria-busy={loading}>
          {loading
            ? [0, 1, 2].map((i) => (
                <div key={i} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <span className="ds-skel" style={{ width: 40, height: 40, borderRadius: 12 }} />
                  <span style={{ flex: 1, display: "grid", gap: 6 }}>
                    <span className="ds-skel" style={{ height: 12, width: "60%" }} />
                    <span className="ds-skel" style={{ height: 10, width: "40%" }} />
                  </span>
                </div>
              ))
            : ["TN36BX4172", "TN52AF1190", "TN30BY4421"].map((v, i) => (
                <motion.div key={v} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06, ease: EASE }} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <span className="ds-cab ds-cab--orange" aria-hidden="true" />
                  <span><b className="ds-num" style={{ display: "block", fontSize: 14 }}>{v}</b><small className="ds-muted">Updated just now</small></span>
                </motion.div>
              ))}
        </div>
      </div>
      <div className="ds-card">
        <h3 style={{ fontSize: 18, fontWeight: 600 }}>Empty</h3>
        <div className="ds-state ds-state--empty" style={{ marginTop: 16, minHeight: 180 }}>
          <b>No advances waiting</b>
          <p>Requests from drivers show up here.</p>
        </div>
      </div>
      <div className="ds-card">
        <h3 style={{ fontSize: 18, fontWeight: 600 }}>Offline or error</h3>
        <div className="ds-state" style={{ marginTop: 16, minHeight: 180 }}>
          <WifiOff size={24} aria-hidden="true" style={{ color: "var(--ds-ink-3)" }} />
          <b>Working offline</b>
          <p>3 changes are saved on this device and go up when the network is back.</p>
          <Button size="sm" variant="secondary" onClick={() => toast.saved({ title: "Synced 3 changes" })}><RefreshCw />Try now</Button>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Foundations */

const COLOURS = [
  { name: "Canvas", token: "--ds-canvas", hex: "#EBEAE8", dark: "#121011", use: "Page ground" },
  { name: "Surface", token: "--ds-surface", hex: "#FFFFFF", dark: "#1C1A1A", use: "Cards" },
  { name: "Inset", token: "--ds-inset", hex: "#F7F7F6", dark: "#242121", use: "Tiles in cards" },
  { name: "Ink", token: "--ds-ink", hex: "#151213", dark: "#F4F1EE", use: "Text, primary button" },
  { name: "Ink 3", token: "--ds-ink-3", hex: "#66625F", dark: "#A29C97", use: "Secondary text" },
  { name: "Brand orange", token: "--ds-o500", hex: "#E8692E", dark: "#ED7339", use: "Data, active tab" },
  { name: "Orange text", token: "--ds-o700", hex: "#B04A17", dark: "#F5A173", use: "Orange on a card" },
  { name: "Good", token: "--ds-g700", hex: "#2F7A33", dark: "#7CC77E", use: "Unloaded, paid" },
  { name: "Warning", token: "--ds-a700", hex: "#8A5A00", dark: "#F0C062", use: "Waiting, requested" },
  { name: "Critical", token: "--ds-r600", hex: "#B93A3F", dark: "#F08A8D", use: "No driver, errors" },
];
const ORANGE = [
  ["50", "#FEF3EC"], ["100", "#FDE4D4"], ["200", "#F9C6A6"], ["300", "#F5A173"], ["400", "#F1854D"],
  ["500", "#E8692E"], ["600", "#D65D22"], ["700", "#B04A17"], ["800", "#8A3A14"],
] as const;

function copy(text: string, what: string) {
  void navigator.clipboard?.writeText(text).then(
    () => toast.copied(what),
    () => toast.failed({ title: "Copy blocked", reason: "The browser did not allow the clipboard. Select the value and copy it by hand." }),
  );
}

export function ColourSection() {
  const dark = useAppDark();
  return (
    <div className="ds-stack">
      <div className="ds-card">
        <p className="ds-spec-label">Roles in the {dark ? "dark" : "light"} theme · click to copy the hex</p>
        <div className="ds-swatches">
          {COLOURS.map((c) => {
            const hex = dark ? c.dark : c.hex;
            return (
            <button key={c.token} type="button" className="ds-swatch" onClick={() => copy(hex, c.name)} aria-label={`Copy ${c.name} ${hex}`}>
              <span className="ds-swatch-chip" style={{ background: hex }}><span>{hex}</span></span>
              <b>{c.name}</b>
              <small>{c.use}</small>
            </button>
            );
          })}
        </div>
      </div>
      <div className="ds-card">
        <p className="ds-spec-label">Orange scale · 500 is the brand, 700 and darker carry text on light cards; on dark cards soft fills are orange mixed into the surface and text is 300</p>
        <div className="ds-scale">
          {ORANGE.map(([step, hex]) => (
            <button key={step} type="button" style={{ background: hex, color: Number(step) >= 500 ? (Number(step) >= 700 ? "#fff" : "#151213") : "#8A3A14" }} onClick={() => copy(hex, `orange ${step}`)} aria-label={`Copy orange ${step} ${hex}`}>
              <b>{step}</b>
              <span className="ds-num">{hex}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const TYPE = [
  { name: "Display", spec: "56 / 1.0 · 400 · −3%", size: 56, weight: 400, ls: "-0.03em", sample: "Fleet Overview" },
  { name: "Page title", spec: "40 / 1.05 · 400", size: 40, weight: 400, ls: "-0.015em", sample: "Trips this week" },
  { name: "Card title", spec: "28 / 1.1 · 400", size: 28, weight: 400, ls: "-0.015em", sample: "Where trucks went" },
  { name: "Figure", spec: "40 · tabular", size: 40, weight: 400, ls: "-0.03em", sample: "₹2.85 Cr · 486" },
  { name: "Body", spec: "15 / 1.45 · 400", size: 15, weight: 400, ls: "0", sample: "Advances are recovered from the trip balance when the trip settles." },
  { name: "Label", spec: "13 · 500", size: 13, weight: 500, ls: "0", sample: "Waiting for unloading · 9 / 28 T" },
];

export function TypeSection() {
  return (
    <div className="ds-card">
      <p className="ds-spec-label">Urbanist, one family, self-hosted with the ₹ sign · figures are tabular everywhere</p>
      {TYPE.map((t) => (
        <div key={t.name} className="ds-type-row">
          <div className="ds-type-meta"><b>{t.name}</b><small>{t.spec}</small></div>
          <p className="ds-type-sample" style={{ fontSize: t.size, fontWeight: t.weight, letterSpacing: t.ls, lineHeight: 1.1 }}>{t.sample}</p>
        </div>
      ))}
    </div>
  );
}

const RADII = [["6", 6], ["10", 10], ["16", 16], ["20", 20], ["24", 24], ["32", 32], ["Pill", 999]] as const;
const SPACE = [4, 8, 12, 16, 24, 32, 48, 64];

export function ShapeSection() {
  const [hover, setHover] = React.useState<string | null>(null);
  return (
    <div className="ds-grid ds-cols-12">
      <div className="ds-card ds-span-7">
        <p className="ds-spec-label">Radius · card 32, panel 24, tile 20, gauge 16, control pill</p>
        <div className="ds-radii">
          {RADII.map(([n, r]) => (
            <div key={n} className="ds-radius-box" style={{ borderRadius: hover === n ? Math.min(r, 48) + 8 : Math.min(r, 48) }} onPointerEnter={() => setHover(n)} onPointerLeave={() => setHover(null)}>
              {n}
            </div>
          ))}
        </div>
      </div>
      <div className="ds-card ds-span-5">
        <p className="ds-spec-label">Spacing · a 4 px base; 12 px between cards</p>
        <div className="ds-space">
          {SPACE.map((s) => (
            <div key={s} className="ds-space-row">
              <span className="ds-num">{s}px</span>
              <i style={{ width: s * 3 }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function MotionSection() {
  const reduce = useReducedMotion();
  const [go, setGo] = React.useState(false);
  return (
    <div className="ds-grid ds-cols-12">
      <div className="ds-card ds-span-7">
        <p className="ds-spec-label">One curve: cubic-bezier(0.22, 1, 0.36, 1) · fast out, soft landing</p>
        <button type="button" className="ds-ease-track" style={{ width: "100%", border: 0, cursor: "pointer" }} onClick={() => setGo((g) => !g)} aria-label="Play the easing curve">
          <motion.span
            className="ds-ease-dot"
            style={{ display: "block" }}
            animate={{ left: go ? "calc(100% - 48px)" : "8px" }}
            transition={reduce ? { duration: 0 } : { duration: 0.9, ease: EASE }}
          />
        </button>
        <p className="ds-hint" style={{ marginTop: 10 }}>Click the track to play it. With reduced motion the dot jumps.</p>
      </div>
      <div className="ds-card ds-span-5">
        <p className="ds-spec-label">Three durations · hover each</p>
        <div className="ds-dur">
          {([["120 ms", "Hover, press", 120], ["180 ms", "Popovers, tabs", 180], ["320 ms", "Sheets, dialogs", 320]] as const).map(([n, use, ms]) => (
            <button key={n} type="button">
              <i style={{ transitionDuration: `${ms * 2}ms` }} />
              <b>{n}</b>
              <small>{use}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

