import { z } from "zod";
import { calendarDay, calendarMonth, cursorPageQuery, uuid } from "./common";
import { INDENT_TYPES, tripCustomFields, type TripJourney } from "./trips";

/**
 * Daily operations for a dedicated fleet (the MRF board): one row per vehicle with its current
 * trip, driver and position in the day, driver advances (operations request → accounts pay), and
 * the Excel uploads that feed bookings, indents and the truck list.
 */

const day = calendarDay;

// ── Board ────────────────────────────────────────────────────────────────────────────────────

/**
 * Where each vehicle is in the day. Derived on the server from the vehicle, its driver assignment
 * and its current trip, so the board can never disagree with Trips or Vehicles:
 *   maintenance        vehicle marked in maintenance
 *   no_driver          no driver assigned
 *   waiting_unloading  current trip arrived (reached destination)
 *   in_transit         current trip running
 *   waiting_loading    trip assigned / dispatched (placed at the plant, load allotted)
 *   available          no current trip ("no load")
 */
export const BOARD_STATUSES = ["waiting_loading", "in_transit", "waiting_unloading", "available", "no_driver", "maintenance"] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];

export const BOARD_STATUS_LABELS: Record<BoardStatus, string> = {
  waiting_loading: "Waiting for loading",
  in_transit: "In transit",
  waiting_unloading: "Waiting for unloading",
  available: "No load",
  no_driver: "No driver",
  maintenance: "Maintenance",
};

export const boardQuery = z.object({
  vendorId: uuid.optional(),
  status: z.enum(BOARD_STATUSES).optional(),
  search: z.string().trim().max(60).optional(),
});
export type BoardQuery = z.infer<typeof boardQuery>;

export interface BoardTrip {
  id: string;
  code: string;
  status: string;
  version: number;
  lrNumber: string | null;
  /** A photo or PDF of the LR copy is on file (completing the trip needs it). */
  hasLrCopy: boolean;
  customerName: string | null;
  origin: string | null;
  destination: string | null;
  /** Placed / loading date (dispatch, else planned departure). */
  loadingAt: string | null;
  startedAt: string | null;
  reachedAt: string | null;
  startOdometerKm: number | null;
  incomeAmount: string | null;
  /** Lifecycle actions allowed from the trip's status, in the order shown. */
  nextActions: string[];
  /** Moving trips: where the truck is now and what is ahead (automatic, no manual update). */
  journey?: TripJourney | null;
  /** Planned arrival, for showing the plan beside the ETA. */
  expectedArrivalAt?: string | null;
}

export interface BoardRow {
  vehicleId: string;
  registrationNumber: string;
  vehicleVersion: number;
  vendorId: string;
  vendorName: string;
  ownership: string;
  operationalStatus: string;
  status: BoardStatus;
  driver: { id: string; name: string; phone: string } | null;
  trip: BoardTrip | null;
  location: string | null;
  locationAt: string | null;
  odometerKm: number | null;
  odometerUpdatedAt: string | null;
  /** Advances paid to this vehicle's current driver this month (₹, decimal string). */
  advancesThisMonth: string;
  /** Advances requested for that driver this month and not paid yet (status "requested"). */
  advancesPending: string;
  advancesPendingCount: number;
  advancesPaidCount: number;
}

export interface BoardResponse {
  rows: BoardRow[];
  counts: Record<BoardStatus, number>;
  total: number;
  /** More vehicles match than the board shows (it lists the first 2,000 by registration). */
  truncated?: boolean;
  generatedAt: string;
}

export const boardPositionRequest = z
  .object({
    location: z.string().trim().min(2, "Enter a place").max(120).optional(),
    odometerKm: z.number().int().min(0).max(5_000_000).optional(),
    /** Optimistic concurrency on the vehicle. */
    version: z.number().int().min(1),
  })
  .refine((v) => v.location !== undefined || v.odometerKm !== undefined, { message: "Enter a location or a KM reading" });
export type BoardPositionRequest = z.infer<typeof boardPositionRequest>;

/** Load a free vehicle: creates a trip with the vehicle's current driver (the driver is the default). */
/** "site:<uuid>" or "fence:<uuid>". */
const placeRef = z.string().regex(/^(site|fence):[0-9a-f-]{36}$/i, "Choose a place from the list");

/**
 * A place for the trip form, as the sheets and earlier trips write it ("TVT", "PERAMBALUR TCR",
 * "SALEM FDC"). `code` is the MRF plant code when the bookings tie one to it ("Plant / billing:
 * MRF AKM" on loads from ARAKKONAM); `aliases` are the other spellings of the same plant.
 */
export interface TripPlace {
  name: string;
  code: string | null;
  aliases: string[];
  /** Times used as a pickup / a drop on recorded trips. */
  pickups: number;
  drops: number;
  /** Customer sites and geofences: picked by reference so arrival is detected. */
  ref: string | null;
  source: "trips" | "site" | "geofence" | "rate";
}

export const boardLoadRequest = z.object({
  vehicleId: uuid,
  customerId: uuid.optional(),
  origin: z.string().trim().min(2).max(120),
  destination: z.string().trim().min(2).max(120),
  lrNumber: z.string().trim().max(40).optional(),
  freightAmount: z.number().positive().max(10_000_000).optional(),
  loadingDate: day.optional(),
  /** A replacement driver for this trip only (default: the vehicle's default driver, which stays unchanged). */
  driverId: uuid.optional(),
  /** Also start the trip (truck already left). */
  start: z.boolean().default(false),
  /** The place picked from the list when it is a customer site or a geofence (arrival detection). */
  originRef: placeRef.optional(),
  destinationRef: placeRef.optional(),
  customFields: tripCustomFields.optional(),
  indentType: z.enum(INDENT_TYPES).optional(),
  thirdParty: z.boolean().optional(),
}).refine((r) => r.origin.toUpperCase().replace(/[^A-Z0-9]/g, "") !== r.destination.toUpperCase().replace(/[^A-Z0-9]/g, ""), {
  message: "Source and destination are the same place",
  path: ["destination"],
});
export type BoardLoadRequest = z.infer<typeof boardLoadRequest>;

// ── Operations dashboard ─────────────────────────────────────────────────────────────────────

export const operationsOverviewQuery = z.object({ vendorId: uuid.optional() });

export interface AttentionItem {
  key: string;
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string;
  href: string;
  count: number;
}

/** What the fleet looks like right now and what needs someone's attention (dashboard). */
export interface OperationsOverview {
  vendorId: string | null;
  board: { counts: Record<BoardStatus, number>; total: number };
  /** Movements today (India time). */
  today: { date: string; loaded: number; started: number; reached: number; completed: number; freight: string };
  /** Loads (indents) still waiting for a vehicle, planned up to today. */
  pendingLoads: number;
  advances: { toPay: number; toPayAmount: string; paidToday: number; paidTodayAmount: string } | null;
  attention: AttentionItem[];
}

// ── Vehicle 360: control centre ──────────────────────────────────────────────────────────────

export interface VehicleTimelineItem {
  at: string;
  kind: "trip" | "advance" | "driver" | "fuel" | "maintenance" | "place";
  title: string;
  detail: string | null;
  href: string | null;
}

/** One vehicle right now: its place in the day, this month's money, what needs attention, what happened. */
export interface VehicleOverview {
  vehicleId: string;
  board: BoardRow | null;
  /** This month (India time); null without finance access. */
  month: {
    month: string;
    tripsCompleted: number;
    income: string;
    expenses: string;
    profit: string;
    advancesPaid: string;
    topExpenses: { name: string; amount: string }[];
    distanceKm: number | null;
    costPerKm: string | null;
  } | null;
  attention: AttentionItem[];
  timeline: VehicleTimelineItem[];
}

// ── Driver advances ──────────────────────────────────────────────────────────────────────────

export const ADVANCE_TYPES = ["trip", "food", "loading", "unloading", "salary", "maintenance", "other"] as const;
export type AdvanceType = (typeof ADVANCE_TYPES)[number];
export const ADVANCE_TYPE_LABELS: Record<AdvanceType, string> = {
  trip: "Trip",
  food: "Food",
  loading: "Loading",
  unloading: "Unloading",
  salary: "Salary",
  maintenance: "Maintenance",
  other: "Other",
};

export const ADVANCE_STATUSES = ["requested", "paid", "rejected", "cancelled"] as const;
export type AdvanceStatus = (typeof ADVANCE_STATUSES)[number];

export const ADVANCE_PAYMENT_MODES = ["bank_transfer", "upi", "cash"] as const;
export type AdvancePaymentMode = (typeof ADVANCE_PAYMENT_MODES)[number];

/** What a settled part of an advance was spent on (shown on the settlement; the advance itself stays one driver expense). */
export const SETTLEMENT_CATEGORIES = ["diesel", "toll", "loading", "unloading", "food", "repair", "other"] as const;
export type SettlementCategory = (typeof SETTLEMENT_CATEGORIES)[number];
export const SETTLEMENT_CATEGORY_LABELS: Record<SettlementCategory, string> = {
  diesel: "Diesel",
  toll: "Toll / FASTag",
  loading: "Loading charges",
  unloading: "Unloading charges",
  food: "Food",
  repair: "Repair / spares",
  other: "Other",
};

/** How unspent money came back. Cash, bank and UPI returns reduce the driver expense; a salary deduction does not (the lower salary payment already does). */
export const RECOVERY_MODES = ["cash", "bank_transfer", "upi", "salary_deduction", "advance_deduction", "write_off"] as const;
export type RecoveryMode = (typeof RECOVERY_MODES)[number];
export const RECOVERY_MODE_LABELS: Record<RecoveryMode, string> = {
  cash: "Cash returned",
  bank_transfer: "Bank transfer back",
  upi: "UPI back",
  salary_deduction: "Deducted from salary",
  advance_deduction: "Deducted from the next advance",
  write_off: "Written off (company loss)",
};

/** Optional payment recorded with the request, when accounts have already paid it. */
const advancePaymentInput = z.object({
  paymentReference: z.string().trim().min(4, "Enter the UTR / payment reference").max(60),
  paymentMode: z.enum(ADVANCE_PAYMENT_MODES).default("bank_transfer"),
  paidOn: day.optional(),
  /** Recover this much of the driver's unsettled advances from this payment (the driver receives amount less this). */
  deduct: z.number().min(0).max(10_000_000).optional(),
});

/** Rupees and paise: 1200.555 is refused instead of being rounded after the user confirmed it. */
const rupees = z
  .number()
  .positive("Enter an amount")
  .max(1_000_000)
  .refine((v) => Math.round(v * 100) / 100 === v, "Enter an amount with up to 2 decimals");

export const advanceInput = z
  .object({
    driverId: uuid.optional(),
    /** For people who are not drivers in the system (clerk, maintenance team). */
    payeeName: z.string().trim().min(2).max(80).optional(),
    vehicleId: uuid.optional(),
    tripId: uuid.optional(),
    type: z.enum(ADVANCE_TYPES),
    amount: rupees,
    requestDate: day.optional(),
    narration: z.string().trim().max(300).optional(),
    /** Accounts only: the money was already sent; record the payment in the same step. */
    payment: advancePaymentInput.optional(),
  })
  .refine((v) => v.driverId || v.payeeName, { message: "Choose a driver or enter the payee", path: ["driverId"] });
export type AdvanceInput = z.infer<typeof advanceInput>;

export const payAdvanceRequest = advancePaymentInput;
export type PayAdvanceRequest = z.infer<typeof payAdvanceRequest>;

export const rejectAdvanceRequest = z.object({ reason: z.string().trim().min(3, "Give a reason").max(200) });
export type RejectAdvanceRequest = z.infer<typeof rejectAdvanceRequest>;

export const advanceListQuery = cursorPageQuery.extend({
  status: z.enum(ADVANCE_STATUSES).optional(),
  type: z.enum(ADVANCE_TYPES).optional(),
  driverId: uuid.optional(),
  vehicleId: uuid.optional(),
  vendorId: uuid.optional(),
  tripId: uuid.optional(),
  from: day.optional(),
  to: day.optional(),
  search: z.string().trim().max(60).optional(),
  /** outstanding: paid, needs settlement and money still with the payee; settled: fully accounted for. */
  balance: z.enum(["outstanding", "settled"]).optional(),
  /** Has a settlement waiting for approval or an open query. */
  review: z.enum(["true"]).optional(),
});
export type AdvanceListQuery = z.infer<typeof advanceListQuery>;

/**
 * Where an advance stands after payment. `untracked`: its type needs no settlement, or it was paid
 * before settlement tracking started. Outstanding = amount − approved settlements − recoveries.
 */
export interface AdvanceBalance {
  tracked: boolean;
  state: "untracked" | "open" | "partly_settled" | "settled";
  settled: string;
  recovered: string;
  /** Closed by an admin as a company loss (never automatic). Missing on older rows means 0. */
  writtenOff?: string;
  /** Submitted settlements waiting for accounts (not yet deducted). */
  pending: string;
  outstanding: string;
}

export interface AdvanceQuery {
  text: string;
  raisedAt: string;
  reply: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface AdvanceItem {
  id: string;
  code: string;
  status: AdvanceStatus;
  type: AdvanceType;
  amount: string;
  requestDate: string;
  narration: string | null;
  driver: { id: string; name: string; phone: string } | null;
  payeeName: string | null;
  vehicle: { id: string; registrationNumber: string } | null;
  trip: { id: string; code: string } | null;
  vendorId: string | null;
  requestedBy: string | null;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  paymentReference: string | null;
  paymentMode: AdvancePaymentMode | null;
  paidOn: string | null;
  rejectReason: string | null;
  bank: DriverBankAccount | null;
  /** Paid to the same payee this month, this request excluded (₹). */
  payeeMonthTotal: string;
  /** Null until paid. */
  balance: AdvanceBalance | null;
  acknowledgedAt: string | null;
  query: AdvanceQuery | null;
  version: number;
}

export const settlementInput = z
  .object({
    kind: z.enum(["expense", "recovery"]),
    amount: rupees,
    category: z.enum(SETTLEMENT_CATEGORIES).optional(),
    mode: z.enum(RECOVERY_MODES).optional(),
    reference: z.string().trim().max(60).optional(),
    date: day.optional(),
    note: z.string().trim().max(300).optional(),
  })
  .refine((v) => v.kind !== "expense" || v.category, { message: "Choose what it was spent on", path: ["category"] })
  .refine((v) => v.kind !== "recovery" || v.mode, { message: "Choose how the money came back", path: ["mode"] })
  .refine((v) => !(v.kind === "recovery" && v.mode === "write_off") || (v.note?.length ?? 0) >= 5, { message: "Give the reason for the write-off", path: ["note"] })
  .refine((v) => !(v.kind === "recovery" && v.mode === "advance_deduction"), { message: "A deduction is made when the next advance is paid", path: ["mode"] })
  .refine((v) => !(v.kind === "recovery" && (v.mode === "bank_transfer" || v.mode === "upi")) || (v.reference?.length ?? 0) >= 4, {
    message: "Enter the UTR / reference of the money received",
    path: ["reference"],
  });
export type SettlementInput = z.infer<typeof settlementInput>;

export const decideSettlementRequest = z.object({ version: z.number().int().min(1), reason: z.string().trim().max(200).optional() });
export const advanceQueryInput = z.object({ text: z.string().trim().min(3, "Say what is wrong").max(300) });
export const resolveQueryInput = z.object({ reply: z.string().trim().min(2, "Write a reply").max(300), version: z.number().int().min(1) });

export interface AdvanceSettlementItem {
  id: string;
  kind: "expense" | "recovery";
  status: "submitted" | "approved" | "rejected";
  amount: string;
  category: SettlementCategory | null;
  mode: RecoveryMode | null;
  reference: string | null;
  date: string;
  note: string | null;
  /** Submitted by the payee from their account (otherwise by office staff). */
  byRecipient: boolean;
  submittedBy: string | null;
  submittedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  rejectReason: string | null;
  /** The driver expense adjustment this recovery posted (cash, bank and UPI returns). */
  financeEntryId: string | null;
  version: number;
}

export interface AdvanceHistoryItem {
  at: string;
  label: string;
  detail: string | null;
  actor: string | null;
}

export interface AdvanceDetail {
  advance: AdvanceItem;
  settlements: AdvanceSettlementItem[];
  history: AdvanceHistoryItem[];
}

/** A payee's own account: what they received, what is settled and what is still with them. */
export interface AdvanceAccount {
  driver: { id: string; name: string; phone: string; vehicle: string | null };
  /** received = settled + recovered + outstanding + untracked (types or dates that need no settlement). */
  totals: { received: string; receivedCount: number; settled: string; recovered: string; writtenOff?: string; outstanding: string; untracked: string; pending: string; pendingCount: number };
  /** Paid advances that still have money outstanding, oldest first. */
  open: AdvanceItem[];
  /** Latest advances, any status. */
  recent: AdvanceItem[];
  /** Latest money movements: payments to the driver, settlements, recoveries. */
  movements: { at: string; kind: "paid" | "settled" | "recovered" | "submitted" | "rejected"; amount: string; advanceId: string; code: string; label: string }[];
  settleFrom: string;
}

export interface AdvanceSummary {
  requested: { count: number; amount: string };
  paidToday: { count: number; amount: string };
  paidThisMonth: { count: number; amount: string };
  rejectedThisMonth: number;
  /** Paid advances that need settlement and still have money with the payee. */
  outstanding: { count: number; amount: string };
  /** Settlements waiting for approval plus open queries from payees. */
  toReview: number;
}

export interface AdvanceLimit {
  min: number;
  max: number;
  /** Paid advances of this type carry a balance until settled or recovered. */
  settle: boolean;
}
export const advanceLimitsInput = z.object({
  limits: z
    .partialRecord(z.enum(ADVANCE_TYPES), z.object({ min: z.number().min(0), max: z.number().positive(), settle: z.boolean().optional() }))
    .refine((l) => Object.values(l).every((x) => x && x.min <= x.max), { message: "Each lower limit must be at most the upper limit" }),
  /** Advances paid before this day are treated as settled (history from before settlement tracking). */
  settleFrom: day.optional(),
});
export type AdvanceLimitsInput = z.infer<typeof advanceLimitsInput>;
export type AdvanceLimits = Record<AdvanceType, AdvanceLimit>;
export interface AdvanceSettings {
  limits: AdvanceLimits;
  settleFrom: string;
}

export interface DriverBankAccount {
  accountName: string;
  accountNumber: string;
  ifsc: string;
  bankName: string | null;
  /** Set for 7 days after the account was replaced, so the payer can confirm it with the driver. */
  recentChange: { at: string; by: string | null; previousLast4: string } | null;
}
export const driverBankInput = z.object({
  accountName: z.string().trim().min(2).max(80),
  accountNumber: z.string().trim().regex(/^\d{6,18}$/, "Account number: 6–18 digits"),
  ifsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "IFSC looks like SBIN0001234"),
  bankName: z.string().trim().max(80).optional(),
});
export type DriverBankInput = z.infer<typeof driverBankInput>;

export interface DriverAdvanceStatement {
  driver: { id: string; name: string; phone: string };
  month: string;
  items: AdvanceItem[];
  totalsByType: Partial<Record<AdvanceType, string>>;
  total: string;
  months: { month: string; total: string; count: number }[];
}

// ── Excel uploads ────────────────────────────────────────────────────────────────────────────

export const IMPORT_SHEETS = ["bookings", "indents", "trucks", "rates"] as const;
export type ImportSheet = (typeof IMPORT_SHEETS)[number];
export const IMPORT_SHEET_LABELS: Record<ImportSheet, string> = {
  bookings: "Today Booking",
  indents: "Indent sheet",
  trucks: "Truck list (vehicle · driver · mobile)",
  rates: "Freight rate card",
};

export const importRequest = z.object({
  sheet: z.enum(IMPORT_SHEETS),
  fileName: z.string().trim().min(1).max(200),
  /** The .xlsx file, base64 encoded (≤ 3 MB). */
  contentBase64: z.string().min(1).max(4_300_000),
  /** Preview only: nothing is saved. */
  dryRun: z.boolean().default(true),
  /** Rate card only: the customer the rates are agreed with, and the date they apply from when the sheet does not say. */
  customerId: uuid.optional(),
  effectiveFrom: day.optional(),
});
export type ImportRequest = z.infer<typeof importRequest>;

export interface ImportRowResult {
  sheet: ImportSheet;
  row: number;
  outcome: "created" | "updated" | "unchanged" | "skipped" | "changed" | "conflict" | "review";
  message: string;
}

export interface ImportResult {
  sheet: ImportSheet;
  fileName: string;
  dryRun: boolean;
  referenceDate: string;
  counts: { created: number; updated: number; unchanged: number; skipped: number; changed: number; conflict: number; review: number };
  rows: ImportRowResult[];
}

// ── Lane rate card (the "FG Freight" sheet) ──────────────────────────────────────────────────

const money = z.number().min(0).max(10_000_000);

/**
 * Agreed freight for a lane (origin → destination) from a date: what the customer pays, the
 * loading / unloading charges inside it, and what a market truck is paid. The newest rate whose
 * date is on or before the trip date applies. Origin "TCR" also matches trips from "PERAMBALUR TCR"
 * or "MRF TCR" (every word of the rate's place must appear in the trip's place).
 */
export const laneRateInput = z.object({
  customerId: uuid.nullable().optional(),
  origin: z.string().trim().min(2).max(80),
  destination: z.string().trim().min(2).max(80),
  vehicleType: z.string().trim().max(40).optional(),
  cluster: z.string().trim().max(40).optional(),
  effectiveFrom: day,
  freight: money,
  loading: money.default(0),
  unloading: money.default(0),
  marketFreight: money.nullable().optional(),
  /** Usual trip advance for the lane (it differs by route); pre-fills a trip advance request. */
  tripAdvance: money.nullable().optional(),
  transitDays: z.number().int().min(0).max(30).nullable().optional(),
  notes: z.string().trim().max(300).optional(),
});
export type LaneRateInput = z.infer<typeof laneRateInput>;
export const laneRateUpdate = laneRateInput.partial().extend({
  /** null (or "") clears the field. */
  vehicleType: z.string().trim().max(40).nullable().optional(),
  cluster: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  version: z.number().int().min(1),
});
export type LaneRateUpdate = z.infer<typeof laneRateUpdate>;

export interface LaneRate {
  id: string;
  customer: { id: string; name: string } | null;
  origin: string;
  destination: string;
  vehicleType: string | null;
  cluster: string | null;
  effectiveFrom: string;
  freight: string;
  loading: string;
  unloading: string;
  /** freight − loading − unloading */
  netFreight: string;
  marketFreight: string | null;
  tripAdvance: string | null;
  transitDays: number | null;
  notes: string | null;
  version: number;
}

export const laneRateListQuery = cursorPageQuery.extend({
  search: z.string().trim().max(60).optional(),
  customerId: uuid.optional(),
  /** Only the rates in force on this date (one per lane). */
  on: day.optional(),
});

export const laneRateLookupQuery = z.object({
  origin: z.string().trim().min(1).max(120),
  destination: z.string().trim().min(1).max(120),
  customerId: uuid.optional(),
  on: day.optional(),
});

/** A trip whose freight differs from the rate card (or whose lane has no rate). */
export interface FreightCheckItem {
  tripId: string;
  code: string;
  lrNumber: string | null;
  date: string;
  vehicle: string | null;
  customerName: string | null;
  origin: string;
  destination: string;
  freight: string | null;
  rate: string | null;
  difference: string | null;
  issue: "above_rate" | "below_rate" | "no_freight" | "no_rate";
}

export interface FreightCheck {
  month: string;
  checked: number;
  matched: number;
  items: FreightCheckItem[];
}

// ── Driver month-end ─────────────────────────────────────────────────────────────────────────

/** One driver's month: trips run, advances paid (by type) and other costs booked to them. */
export interface DriverMonthRow {
  driver: { id: string; name: string; phone: string; code: string };
  vehicle: string | null;
  vendorName: string | null;
  trips: number;
  freight: string;
  advances: Partial<Record<AdvanceType, string>>;
  advanceTotal: string;
  advanceCount: number;
  otherExpenses: string;
  lastAdvanceOn: string | null;
  bankOnFile: boolean;
}

export interface DriverMonthSummary {
  month: string;
  rows: DriverMonthRow[];
  totals: { trips: number; freight: string; advanceTotal: string; advances: Partial<Record<AdvanceType, string>>; otherExpenses: string };
}

export interface DriverMonthStatement {
  month: string;
  row: DriverMonthRow;
  trips: { id: string; code: string; lrNumber: string | null; date: string; origin: string | null; destination: string | null; vehicle: string | null; status: string; freight: string | null }[];
  advances: AdvanceItem[];
  expenses: { id: string; date: string; category: string; amount: string; description: string | null }[];
  /** Advances paid per month, last six months. */
  history: { month: string; total: string; count: number }[];
}

export const driverMonthQuery = z.object({ month: calendarMonth.optional(), vendorId: uuid.optional() });

/** Money still with drivers after their trips were settled, per driver (the "Recoverable from drivers" list). */
export interface RecoverableDriver {
  driverId: string;
  name: string;
  phone: string | null;
  active: boolean;
  trips: number;
  advances: number;
  amount: string;
  /** Days since the oldest open advance was paid. */
  ageDays: number;
}
export interface RecoverableReport {
  items: RecoverableDriver[];
  total: string;
  /** Written off by an admin since settlement tracking began: shown as a loss line. */
  writtenOff: { count: number; amount: string };
}
