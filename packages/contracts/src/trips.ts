import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { optionalText, versioned } from "./fleet";
import { decimalString } from "./master-data";
import { tripPaymentQuestion } from "./payment-questions";
import { TRIP_PAYMENT_FILTERS, tripBilling } from "./trip-billing";

export const TRIP_STATUSES = ["draft", "scheduled", "assigned", "dispatched", "running", "arrived", "completed", "cancelled", "aborted", "on_hold"] as const;
export type TripStatusValue = (typeof TRIP_STATUSES)[number];

export const TRIP_STATUS_LABELS: Record<TripStatusValue, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  assigned: "Assigned",
  dispatched: "Dispatched",
  running: "In transit",
  arrived: "Arrived",
  completed: "Completed",
  cancelled: "Cancelled",
  aborted: "Aborted",
  on_hold: "On hold",
};

/** Lifecycle actions taken with POST /trips/:id/actions. Assignment and vehicle swap have their own endpoints. */
export const TRIP_ACTION_NAMES = ["schedule", "unassign", "dispatch", "start", "arrive", "complete", "cancel", "abort", "hold", "resume"] as const;
export type TripActionName = (typeof TRIP_ACTION_NAMES)[number];

export const STOP_KINDS = ["pickup", "waypoint", "drop"] as const;
export const RATE_TYPES = ["fixed", "per_km", "per_tonne"] as const;
export const RATE_TYPE_LABELS: Record<(typeof RATE_TYPES)[number], string> = { fixed: "Fixed amount", per_km: "Per km", per_tonne: "Per tonne" };

/** Indent type of a trip: a planned (actual) load, or an extra one on top of the plan. Old trips count as actual. */
export const INDENT_TYPES = ["actual", "additional"] as const;
export type IndentType = (typeof INDENT_TYPES)[number];
export const INDENT_TYPE_LABELS: Record<IndentType, string> = { actual: "Actual", additional: "Additional" };

/** Board views: what dispatchers look at. */
export const TRIP_VIEWS = ["active", "upcoming", "history", "all"] as const;

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);

export const tripStopInput = z
  .object({
    kind: z.enum(STOP_KINDS),
    name: z.string().trim().min(2).max(120),
    address: optionalText(300),
    latitude: latitude.nullable().optional(),
    longitude: longitude.nullable().optional(),
    customerSiteId: uuid.nullable().optional(),
    geofenceId: uuid.nullable().optional(),
    radiusM: z.number().int().min(50).max(20000).optional(),
    plannedAt: isoDateTime.nullable().optional(),
  })
  .refine((s) => (s.latitude == null) === (s.longitude == null), { message: "Give both latitude and longitude", path: ["latitude"] });
export type TripStopInput = z.infer<typeof tripStopInput>;

// ── Optional fields: extra name/value details the office keeps per trip (Shipment ID, Reference No., …) ──

export const TRIP_FIELD_TYPES = ["text", "number", "date"] as const;
export type TripFieldType = (typeof TRIP_FIELD_TYPES)[number];
export const TRIP_FIELD_LIMIT = 20;

/**
 * One extra detail of a trip. Stored as a bounded list on the trip (never as new columns), typed so
 * that numbers and dates are checked on the way in. Core facts (LR number, freight, e-way bill)
 * have their own fields and are not entered here.
 */
export const tripCustomField = z
  .object({
    label: z.string().trim().min(1, "Name the field").max(40),
    type: z.enum(TRIP_FIELD_TYPES).default("text"),
    value: z.string().trim().min(1, "Enter a value").max(200),
  })
  .superRefine((f, ctx) => {
    if (f.type === "number" && !/^-?\d+(\.\d+)?$/.test(f.value)) ctx.addIssue({ code: "custom", message: "Enter a number, e.g. 78.1234", path: ["value"] });
    if (f.type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(f.value) || Number.isNaN(Date.parse(`${f.value}T00:00:00Z`))))
      ctx.addIssue({ code: "custom", message: "Enter a date", path: ["value"] });
  });
export type TripCustomField = z.infer<typeof tripCustomField>;

const RESERVED_FIELD_LABELS: Record<string, string> = {
  lr: "LR number",
  lrno: "LR number",
  lrnumber: "LR number",
  ewaybill: "E-way bill",
  ewaybillnumber: "E-way bill",
  freight: "Freight",
  freightamount: "Freight",
};
const labelKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export const tripCustomFields = z
  .array(tripCustomField)
  .max(TRIP_FIELD_LIMIT, `Up to ${TRIP_FIELD_LIMIT} extra fields`)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((f, i) => {
      const k = labelKey(f.label);
      const own = RESERVED_FIELD_LABELS[k];
      if (own) ctx.addIssue({ code: "custom", message: `${own} has its own box`, path: [i, "label"] });
      else if (seen.has(k)) ctx.addIssue({ code: "custom", message: "This field is already added", path: [i, "label"] });
      seen.add(k);
    });
  });

const tripFields = {
  vendorId: uuid,
  branchId: uuid.nullable().optional(),
  customerId: uuid.nullable().optional(),
  lrNumber: optionalText(40),
  ewayBillNumber: z
    .string()
    .trim()
    .regex(/^\d{12}$/, "An e-way bill number has 12 digits")
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  plannedDepartureAt: isoDateTime.nullable().optional(),
  expectedArrivalAt: isoDateTime.nullable().optional(),
  stops: z.array(tripStopInput).min(2).max(25),
  cargoDescription: optionalText(300),
  cargoWeightTonnes: decimalString(2).nullable().optional(),
  packages: z.number().int().min(0).max(1_000_000).nullable().optional(),
  estimatedDistanceKm: decimalString(1).nullable().optional(),
  rateType: z.enum(RATE_TYPES).nullable().optional(),
  rateAmount: decimalString(2).nullable().optional(),
  notes: optionalText(2000),
  customFields: tripCustomFields.optional(),
  indentType: z.enum(INDENT_TYPES).optional(),
  /** A 3PL load: the trip is for an external client's account (marked by whoever creates the trip). */
  thirdParty: z.boolean().optional(),
};

function checkTrip(t: { stops?: TripStopInput[]; plannedDepartureAt?: string | null; expectedArrivalAt?: string | null; rateType?: string | null; rateAmount?: string | null }, ctx: z.RefinementCtx) {
  if (t.stops) {
    if (t.stops[0]?.kind !== "pickup") ctx.addIssue({ code: "custom", message: "The first stop is the pickup", path: ["stops", 0, "kind"] });
    if (t.stops[t.stops.length - 1]?.kind !== "drop") ctx.addIssue({ code: "custom", message: "The last stop is the drop", path: ["stops", t.stops.length - 1, "kind"] });
    t.stops.slice(1, -1).forEach((s, i) => {
      if (s.kind !== "waypoint") ctx.addIssue({ code: "custom", message: "Stops between pickup and drop are waypoints", path: ["stops", i + 1, "kind"] });
    });
  }
  // Compared as instants: "…+05:30" and "…Z" strings do not sort in time order.
  if (t.plannedDepartureAt && t.expectedArrivalAt && Date.parse(t.expectedArrivalAt) <= Date.parse(t.plannedDepartureAt)) {
    ctx.addIssue({ code: "custom", message: "Arrival must be after departure", path: ["expectedArrivalAt"] });
  }
  if (t.rateType && !t.rateAmount) ctx.addIssue({ code: "custom", message: "Enter the rate", path: ["rateAmount"] });
}

export const tripInput = z
  .object({
    /** Client-generated id (trips created offline). */
    id: uuid.optional(),
    ...tripFields,
    /** The truck owner. A Trip Desk login does not send it: the server takes it from the chosen truck. */
    vendorId: uuid.optional(),
    vehicleId: uuid.nullable().optional(),
    driverId: uuid.nullable().optional(),
    /** Keep as a draft instead of scheduling (scheduling needs a planned departure). */
    draft: z.boolean().optional(),
  })
  .superRefine(checkTrip);
export type TripInput = z.infer<typeof tripInput>;

/** Plan changes; route and vendor can change until the trip is dispatched. */
export const tripUpdate = z.object(tripFields).partial().extend(versioned).superRefine(checkTrip);
export type TripUpdate = z.infer<typeof tripUpdate>;

export const tripActionRequest = z.object({
  action: z.enum(TRIP_ACTION_NAMES),
  reason: optionalText(300),
  /** When it happened (offline actions); defaults to now. */
  at: isoDateTime.optional(),
  /** Odometer reading entered by the driver (start / complete), when GPS has none. */
  odometerKm: decimalString(1).nullable().optional(),
  ...versioned,
});
export type TripActionRequest = z.infer<typeof tripActionRequest>;

export const assignTripRequest = z.object({
  vehicleId: uuid,
  /** Defaults to the vehicle's current driver. */
  driverId: uuid.nullable().optional(),
  ...versioned,
});
export type AssignTripRequest = z.infer<typeof assignTripRequest>;

export const swapVehicleRequest = z.object({
  vehicleId: uuid,
  driverId: uuid.nullable().optional(),
  reason: z.string().trim().min(3).max(300),
  /** Odometer of the vehicle being replaced, when GPS has none. */
  odometerKm: decimalString(1).nullable().optional(),
  /** Send the replaced vehicle to maintenance (breakdown). */
  sendToMaintenance: z.boolean().default(false),
  at: isoDateTime.optional(),
  ...versioned,
});
export type SwapVehicleRequest = z.infer<typeof swapVehicleRequest>;

export const stopActionRequest = z.object({ action: z.enum(["arrive", "depart", "unload_start", "unload_end"]), at: isoDateTime.optional() });
export type StopActionRequest = z.infer<typeof stopActionRequest>;

export const tripListQuery = cursorPageQuery.extend({
  view: z.enum(TRIP_VIEWS).default("active"),
  status: z.enum(TRIP_STATUSES).optional(),
  vendorId: uuid.optional(),
  vehicleId: uuid.optional(),
  driverId: uuid.optional(),
  customerId: uuid.optional(),
  search: z.string().trim().max(60).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  delayed: z.enum(["true", "false"]).optional(),
  /** "true": only 3PL (external client) trips; "false": only the company's own. */
  thirdParty: z.enum(["true", "false"]).optional(),
  indentType: z.enum(INDENT_TYPES).optional(),
  /** Completed trips with this payment status. */
  payment: z.enum(TRIP_PAYMENT_FILTERS).optional(),
});
export type TripListQuery = z.infer<typeof tripListQuery>;
export const tripPaymentsQuery = tripListQuery.pick({ customerId: true, thirdParty: true });
export type TripPaymentsQuery = z.infer<typeof tripPaymentsQuery>;

const ref = z.object({ id: uuid, name: z.string() });
/** `short`: the city or locality for boards ("Pune"); `name` is the full site name. */
const place = z.object({ name: z.string(), short: z.string(), latitude: z.number().nullable(), longitude: z.number().nullable() });

export const tripJourney = z.object({
  source: z.enum(["gps", "estimated"]),
  headline: z.string(),
  near: z.string().nullable(),
  nextTown: z.string().nullable(),
  nextKm: z.number().nullable(),
  passed: z.array(z.string()),
  ahead: z.array(z.string()),
  latitude: z.number(),
  longitude: z.number(),
  progressPct: z.number(),
  remainingKm: z.number(),
  totalKm: z.number(),
  /** From the truck's GPS only: without a position there is no estimate, just the planned arrival. */
  etaAt: isoDateTime.nullable(),
  /** Minutes past the planned arrival (0 until it passes, or without a plan). */
  behindMinutes: z.number().int(),
  /** Measured by GPS; null without a position. */
  averageKph: z.number().nullable(),
});
export type TripJourney = z.infer<typeof tripJourney>;

export const tripListItem = z.object({
  id: uuid,
  code: z.string(),
  lrNumber: z.string().nullable(),
  /** A photo or PDF of the LR copy is on file (the history is on the trip page). */
  hasLrCopy: z.boolean(),
  indentType: z.enum(INDENT_TYPES),
  thirdParty: z.boolean(),
  status: z.enum(TRIP_STATUSES),
  heldFromStatus: z.enum(TRIP_STATUSES).nullable(),
  vendor: ref,
  customer: ref.nullable(),
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }).nullable(),
  driver: z.object({ id: uuid, name: z.string(), phone: z.string().nullable() }).nullable(),
  origin: place,
  destination: place,
  stopCount: z.number().int(),
  plannedDepartureAt: isoDateTime.nullable(),
  expectedArrivalAt: isoDateTime.nullable(),
  startedAt: isoDateTime.nullable(),
  arrivedAt: isoDateTime.nullable(),
  /** Unloading times of the destination (drop) stop. */
  unloadStartedAt: isoDateTime.nullable().optional(),
  unloadFinishedAt: isoDateTime.nullable().optional(),
  completedAt: isoDateTime.nullable(),
  /** Running trips with GPS: share of the route covered, estimated arrival, kilometres to go. */
  progressPct: z.number().nullable(),
  etaAt: isoDateTime.nullable(),
  remainingKm: z.number().nullable(),
  delayMinutes: z.number().int(),
  /** Where a running truck is now and what is ahead: from GPS, or worked out automatically from time and distance. */
  journey: tripJourney.nullable(),
  estimatedDistanceKm: z.string().nullable(),
  actualDistanceKm: z.string().nullable(),
  cargoDescription: z.string().nullable(),
  incomeAmount: z.string().nullable(),
  currency: z.string(),
  swapped: z.boolean(),
  /** Alerts on this trip not yet resolved. */
  openAlerts: z.number().int(),
  /** Payment status (Unbilled / Billed / Paid); absent from older offline copies. */
  billing: tripBilling.optional(),
  /** Latest question to finance about this trip: only on the payment lists, for the office and finance. */
  paymentQuestion: tripPaymentQuestion.optional(),
  version: z.number().int(),
});
export type TripListItem = z.infer<typeof tripListItem>;

export const tripStopItem = z.object({
  id: uuid,
  seq: z.number().int(),
  kind: z.enum(STOP_KINDS),
  name: z.string(),
  address: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  customerSiteId: uuid.nullable(),
  geofenceId: uuid.nullable(),
  radiusM: z.number().int(),
  plannedAt: isoDateTime.nullable(),
  arrivedAt: isoDateTime.nullable(),
  departedAt: isoDateTime.nullable(),
  arrivalSource: z.enum(["manual", "gps"]).nullable(),
  /** Unloading at a drop stop; absent on trips cached before these fields existed. */
  unloadStartedAt: isoDateTime.nullable().optional(),
  unloadFinishedAt: isoDateTime.nullable().optional(),
});
export type TripStopItem = z.infer<typeof tripStopItem>;

export const tripSegmentItem = z.object({
  id: uuid,
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }),
  driver: ref.nullable(),
  startsAt: isoDateTime,
  endsAt: isoDateTime.nullable(),
  startOdometerKm: z.string().nullable(),
  endOdometerKm: z.string().nullable(),
  gpsDistanceKm: z.string().nullable(),
  endReason: z.string().nullable(),
});
export type TripSegmentItem = z.infer<typeof tripSegmentItem>;

export const tripEventItem = z.object({
  id: uuid,
  type: z.string(),
  at: isoDateTime,
  source: z.enum(["user", "gps", "system"]),
  actorName: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
});
export type TripEventItem = z.infer<typeof tripEventItem>;

export const tripDetail = tripListItem.extend({
  branch: ref.nullable(),
  customFields: z.array(z.object({ label: z.string(), type: z.enum(TRIP_FIELD_TYPES), value: z.string() })),
  ewayBillNumber: z.string().nullable(),
  cargoWeightTonnes: z.string().nullable(),
  packages: z.number().int().nullable(),
  rateType: z.enum(RATE_TYPES).nullable(),
  rateAmount: z.string().nullable(),
  distanceSource: z.enum(["gps", "odometer"]).nullable(),
  startOdometerKm: z.string().nullable(),
  endOdometerKm: z.string().nullable(),
  closeReason: z.string().nullable(),
  notes: z.string().nullable(),
  stops: z.array(tripStopItem),
  segments: z.array(tripSegmentItem),
  events: z.array(tripEventItem),
  /** Current position of the trip's vehicle (running trips). */
  live: z
    .object({
      latitude: z.number(),
      longitude: z.number(),
      speedKph: z.number().nullable(),
      heading: z.number().nullable(),
      lastAt: isoDateTime,
      connectivity: z.enum(["online", "stale", "offline"]),
    })
    .nullable(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type TripDetail = z.infer<typeof tripDetail>;

export const tripStats = z.object({
  draft: z.number().int(),
  scheduled: z.number().int(),
  assigned: z.number().int(),
  dispatched: z.number().int(),
  running: z.number().int(),
  arrived: z.number().int(),
  onHold: z.number().int(),
  delayed: z.number().int(),
  completedToday: z.number().int(),
  /** Completed today: total income (null for a Trip Desk login) and distance. */
  incomeToday: z.string().nullable(),
  distanceTodayKm: z.string(),
});
export type TripStats = z.infer<typeof tripStats>;

export const trackPoint = z.object({
  ts: isoDateTime,
  latitude: z.number(),
  longitude: z.number(),
  speedKph: z.number().nullable(),
  ignition: z.boolean().nullable(),
});
export type TrackPoint = z.infer<typeof trackPoint>;

export const trackResponse = z.object({
  points: z.array(trackPoint),
  /** Validated driven distance over the returned period. */
  distanceKm: z.number(),
  /** Points were thinned to keep the response small. */
  sampled: z.boolean(),
});
export type TrackResponse = z.infer<typeof trackResponse>;

// ── Lane charges: what a trip on this route usually costs (Create trip form) ──

export const laneCostsQuery = z.object({
  origin: z.string().trim().min(2).max(120),
  destination: z.string().trim().min(2).max(120),
  customerId: uuid.optional(),
});
export type LaneCostsQuery = z.infer<typeof laneCostsQuery>;

export const LANE_CHARGE_KEYS = ["tripAdvance", "loading", "unloading", "commission", "freight"] as const;
export type LaneChargeKey = (typeof LANE_CHARGE_KEYS)[number];
export const LANE_CHARGE_LABELS: Record<LaneChargeKey, string> = {
  tripAdvance: "Trip advance",
  loading: "Loading",
  unloading: "Unloading",
  commission: "Commission",
  freight: "Freight",
};

/** One charge on the lane: the usual amount on earlier trips (most frequent), with the range seen. */
export interface LaneCharge {
  key: LaneChargeKey;
  amount: string;
  min: string;
  max: string;
  /** Earlier trips that had this charge. */
  trips: number;
  source: "trips" | "rate_card" | "all_trips";
}

/**
 * Charges for a lane, taken from earlier trips on it (the booking sheet's Trip Advance, Loading,
 * Unloading, Commission and Freight columns, as imported) and from the rate card when it has the
 * lane. Plant codes count as the same place (AKM = ARAKKONAM).
 */
export interface LaneCosts {
  origin: string;
  destination: string;
  /** Earlier trips on this lane. */
  trips: number;
  lastTripAt: string | null;
  charges: LaneCharge[];
  /** The trip advance limit set for the organization (Advances → limits). */
  advanceLimit: { min: string; max: string } | null;
}
