import { z } from "zod";
import { versioned } from "./fleet";

// A trip's payment status (Unbilled / Billed / Partially billed / Paid), shown on the trips list and trip page and
// edited by finance (PUT /trips/:id/billing).

export const TRIP_PAYMENT_STATUSES = ["unbilled", "billed", "part_paid", "paid"] as const;
export type TripPaymentStatus = (typeof TRIP_PAYMENT_STATUSES)[number];

/** Screen label of each status. "part_paid" is shown as "Partially billed": billed, some money received, balance due. */
export const TRIP_PAYMENT_LABELS: Record<TripPaymentStatus, string> = { unbilled: "Unbilled", billed: "Billed", part_paid: "Partially billed", paid: "Paid" };

/** What a Trip Desk login sees under "Partially billed" (it never sees amounts). */
export const PART_PAID_DESK_HINT = "Some payment received, balance due";

export const UNBILLED_REASONS = ["pod_not_received", "rate_not_confirmed", "waiting_for_approval", "documents_pending", "other"] as const;
export type UnbilledReason = (typeof UNBILLED_REASONS)[number];

export const UNBILLED_REASON_LABELS: Record<UnbilledReason, string> = {
  pod_not_received: "POD not received",
  rate_not_confirmed: "Rate not confirmed",
  waiting_for_approval: "Waiting for approval",
  documents_pending: "Documents pending",
  other: "Other",
};

/** Finance picks 0 to 15 credit days on a manual entry. */
export const MAX_CREDIT_DAYS = 15;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-17");

export const tripBilling = z.object({
  status: z.enum(TRIP_PAYMENT_STATUSES),
  unbilledReason: z.enum(UNBILLED_REASONS).nullable(),
  /** Free text, only when the reason is "other". */
  unbilledNote: z.string().nullable(),
  billDate: day.nullable(),
  invoiceNumber: z.string().nullable(),
  creditDays: z.number().int().nullable(),
  dueDate: day.nullable(),
  paidDate: day.nullable(),
  /** Partially billed only: money received so far and the freight it is out of (two decimals). Null for a Trip Desk login. */
  receivedAmount: z.string().nullable().optional(),
  billedAmount: z.string().nullable().optional(),
  /** Whole days from today to the due date (negative: overdue). Only while Billed or Partially billed. */
  daysLeft: z.number().int().nullable(),
  /** "invoice": kept by a VMS invoice (edit it there); "manual": entered by finance. */
  source: z.enum(["manual", "invoice"]),
});
export type TripBilling = z.infer<typeof tripBilling>;

/** The payment filter of the trips list. "billed" is everything not yet paid (Partially billed included); "part_paid" and "overdue" are parts of it. */
export const TRIP_PAYMENT_FILTERS = ["unbilled", "billed", "part_paid", "overdue", "paid"] as const;
export type TripPaymentFilter = (typeof TRIP_PAYMENT_FILTERS)[number];

export interface TripPaymentTotal {
  trips: number;
  /** Summed freight, two decimals, without GST. */
  amount: string;
  /** Trips counted above that have no freight entered, so they add nothing to the amount. */
  withoutFreight: number;
  /** Money already received on these trips (two decimals): the whole amount for Paid, the part received for Partially billed. */
  received: string;
}
/** One customer's totals. `customer` is null for trips without one; `thirdParty` trips are kept apart. */
export interface TripPaymentClient extends Record<TripPaymentFilter, TripPaymentTotal> {
  customer: { id: string; name: string } | null;
  thirdParty: boolean;
}
/** GET /trips/payments: completed trips by payment status, in all and per client. */
export interface TripPaymentSummary extends Record<TripPaymentFilter, TripPaymentTotal> {
  clients: TripPaymentClient[];
}

const billed = z.object({
  status: z.literal("billed"),
  billDate: day,
  invoiceNumber: z.string().trim().min(1).max(60),
  creditDays: z.number().int().min(0).max(MAX_CREDIT_DAYS),
});
/** Some money came in: more than 0 and less than the trip freight (the server checks that against the trip). */
const partPaid = billed.extend({ status: z.literal("part_paid"), receivedAmount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, "Enter an amount like 2500 or 2500.50") });
const paid = billed.extend({ status: z.literal("paid"), paidDate: day });
const unbilled = z.object({
  status: z.literal("unbilled"),
  unbilledReason: z.enum(UNBILLED_REASONS),
  unbilledNote: z.string().trim().max(200).optional(),
});

/** `version` is the trip's version: a stale one is a 409, so two finance users never overwrite each other. */
export const tripBillingUpdate = z
  .discriminatedUnion("status", [unbilled.extend(versioned), billed.extend(versioned), partPaid.extend(versioned), paid.extend(versioned)])
  .superRefine((v, ctx) => {
    if (v.status === "unbilled" && v.unbilledReason === "other" && !v.unbilledNote) ctx.addIssue({ code: "custom", path: ["unbilledNote"], message: "Say what the reason is" });
    if (v.status === "paid" && v.paidDate < v.billDate) ctx.addIssue({ code: "custom", path: ["paidDate"], message: "Paid date is before the bill date" });
  });
export type TripBillingUpdate = z.infer<typeof tripBillingUpdate>;

