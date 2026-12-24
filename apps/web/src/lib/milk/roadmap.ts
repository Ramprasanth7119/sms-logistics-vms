/**
 * Milk roadmap and add-ons: what the Milk pages already show (on demo data), what comes next without
 * a paid service, and the paid add-ons that need the owner's approval. Ported from the Fleet
 * Intelligence demo and adjusted for SMS VMS, which already has a server, a database and logins.
 * Costs are INDICATIVE (checked 2026-12-18). Verify before quoting.
 */
export type RoadmapTier = "built" | "next" | "paid";
export type RoadmapStatus = "done" | "planned" | "needs-approval";

export interface RoadmapItem {
  id: string;
  module: string;
  name: string;
  description: string;
  tier: RoadmapTier;
  status: RoadmapStatus;
  /** 0-100 */
  progress: number;
  /** Build effort for one developer, in working days. 0 = built. */
  effortDays: number;
  needs: string;
  /** Paid add-ons only, ₹. */
  monthlyInr?: { low: number; high: number };
  oneTimeInr?: { low: number; high: number };
  pricingBasis?: string;
}

export const CHECKED_ON = "2026-12-18";

export const TIER_LABEL: Record<RoadmapTier, string> = { built: "Built, on demo data", next: "Next, no paid service", paid: "Paid add-ons" };
export const STATUS_LABEL: Record<RoadmapStatus, string> = { done: "Built", planned: "Planned", "needs-approval": "Needs approval" };
export const STATUS_TONE: Record<RoadmapStatus, string> = { done: "tone-good", planned: "tone-info", "needs-approval": "tone-warning" };

const built = (id: string, module: string, name: string, description: string): RoadmapItem => ({
  id,
  module,
  name,
  description,
  tier: "built",
  status: "done",
  progress: 100,
  effortDays: 0,
  needs: "Nothing more for the demo. Real figures need the feeds below.",
});

const next = (id: string, module: string, name: string, description: string, effortDays: number, needs: string, progress = 0): RoadmapItem => ({
  id,
  module,
  name,
  description,
  tier: "next",
  status: "planned",
  progress,
  effortDays,
  needs,
});

export const ROADMAP: RoadmapItem[] = [
  built("b-cc", "Operations", "Command Center", "The day at a glance: vehicles on the road, open alerts, cold-chain state and the map."),
  built("b-track", "Tracking", "Live tracking", "Vehicles, routes and plants on a free map (OpenFreeMap, no key)."),
  built("b-temp", "Cold chain", "Temperature rule and breach response", "A loaded container above 5 °C for 25 minutes is an incident. The office acknowledges it, hands it to a person, writes notes and closes it."),
  built("b-fuel", "Fuel", "Fuel and mileage checks", "Loaded and empty km, full-to-full mileage and fuel entry checks."),
  built("b-entry", "Entries", "Diesel, reefer and odometer entry", "Forms with checks for typing slips. Kept in the browser for the demo."),
  built("b-alerts", "Alerts", "Alert centre", "Every alert with severity and acknowledgement."),
  built("b-report", "Intelligence", "Daily report and questions", "Rule-based findings with proof and Approve / Dismiss. Records are never changed. No paid AI."),
  built("b-reports", "Reports", "Milk reports, Excel and PDF", "Day, week and month tables, downloaded as Excel or printed to PDF."),
  built("b-money", "Money", "Profitability and reconciliation", "Admin only. Cost per km, margin and statement against GPS trips, on assumed rates."),
  built("b-scen", "Platform", "Demo scenarios and role preview", "Switch the demo day, and see which Milk pages each login gets."),

  next("n-gps", "Integration", "Real GPS feed", "Read positions from the client's GPS vendors through their APIs.", 15, "API access and documents from each GPS vendor"),
  next("n-temp", "Integration", "Real reefer temperature feed", "Read the sensors already fitted, in place of generated readings.", 10, "Sensor or telematics API with temperature; sample payloads"),
  next("n-save", "Entries", "Save Milk entries and responses", "Store diesel, reefer and odometer entries and breach responses in the SMS VMS database, with the activity log.", 6, "Owner's approval of the fields; uses the existing server and logins", 30),
  next("n-email", "Alerts", "Email alerts", "Critical alerts by email within free sending limits.", 4, "A sender address"),
  next("n-sched", "Intelligence", "8 AM report by email", "A server job builds the daily report and sends a PDF or link.", 5, "Email alerts"),
  next("n-import", "Money", "Real statement import", "Map the client's real statement format to the reconciliation and keep monthly history.", 6, "2 or 3 real statements", 15),

  {
    id: "p-llm",
    module: "Intelligence",
    name: "Written daily summary and free questions (AI model)",
    description: "A language model writes the summary and answers free questions, only from the fleet facts. It still never edits records.",
    tier: "paid",
    status: "needs-approval",
    progress: 0,
    effortDays: 10,
    needs: "An API key from the chosen provider",
    monthlyInr: { low: 60, high: 1200 },
    pricingBasis: "About 50 vehicles: one report a day and about 40 questions a day. Depends on the model chosen; check the provider's current price.",
  },
  {
    id: "p-sms",
    module: "Alerts",
    name: "SMS alerts (DLT)",
    description: "Critical alerts by SMS through a DLT-registered Indian gateway.",
    tier: "paid",
    status: "needs-approval",
    progress: 0,
    effortDays: 5,
    needs: "DLT entity, sender ID and template registration",
    monthlyInr: { low: 500, high: 1500 },
    oneTimeInr: { low: 5900, high: 5900 },
    pricingBasis: "About 150 SMS a day at ₹0.11 to ₹0.25 each before GST, plus DLT registration about ₹5,900 a year.",
  },
  {
    id: "p-wa",
    module: "Alerts",
    name: "WhatsApp Business alerts",
    description: "Alerts and the daily summary on WhatsApp with approved templates.",
    tier: "paid",
    status: "needs-approval",
    progress: 0,
    effortDays: 7,
    needs: "Meta business verification, approved templates, a provider",
    monthlyInr: { low: 1000, high: 2500 },
    pricingBasis: "About 300 utility messages a day, plus the provider's charge. Confirm Meta's India rate card.",
  },
  {
    id: "p-hw",
    module: "Hardware",
    name: "GPS and temperature hardware (only if needed)",
    description: "New trackers or reefer probes for vehicles without working ones.",
    tier: "paid",
    status: "needs-approval",
    progress: 0,
    effortDays: 4,
    needs: "Vendor quote and fitting visit",
    oneTimeInr: { low: 6000, high: 15000 },
    pricingBasis: "Per vehicle, one time, market estimate only. Ask the existing vendors first.",
  },
];

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
export const byTier = (t: RoadmapTier) => ROADMAP.filter((f) => f.tier === t);
/** Progress of the free scope (built + next); paid add-ons wait for approval. */
export const overallProgress = () => {
  const fs = ROADMAP.filter((f) => f.tier !== "paid");
  return Math.round(sum(fs.map((f) => f.progress)) / fs.length);
};
export const nextDays = () => sum(byTier("next").map((f) => f.effortDays));
export const paidMonthly = () => ({ low: sum(byTier("paid").map((f) => f.monthlyInr?.low ?? 0)), high: sum(byTier("paid").map((f) => f.monthlyInr?.high ?? 0)) });
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
export const range = (r?: { low: number; high: number }) => (r ? (r.low === r.high ? rupees(r.low) : `${rupees(r.low)} to ${rupees(r.high)}`) : "");
