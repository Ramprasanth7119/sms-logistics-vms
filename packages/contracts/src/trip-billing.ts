import { z } from "zod";
import { versioned } from "./fleet";

// A trip's payment status (Unbilled / Billed / Paid), shown on the trips list and trip page and
// edited by finance (PUT /trips/:id/billing).

export const TRIP_PAYMENT_STATUSES = ["unbilled", "billed", "paid"] as const;
export type TripPaymentStatus = (typeof TRIP_PAYMENT_STATUSES)[number];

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
  /** Whole days from today to the due date (negative: overdue). Only while Billed. */
  daysLeft: z.number().int().nullable(),
  /** "invoice": kept by a VMS invoice (edit it there); "manual": entered by finance. */
  source: z.enum(["manual", "invoice"]),
});
export type TripBilling = z.infer<typeof tripBilling>;

/** The payment filter of the trips list. "billed" is everything not yet paid; "overdue" is the part of it past its due date. */
export const TRIP_PAYMENT_FILTERS = ["unbilled", "billed", "overdue", "paid"] as const;
export type TripPaymentFilter = (typeof TRIP_PAYMENT_FILTERS)[number];

export interface TripPaymentTotal {
  trips: number;
  /** Summed freight, two decimals, without GST. */
  amount: string;
  /** Trips counted above that have no freight entered, so they add nothing to the amount. */
  withoutFreight: number;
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
const paid = billed.extend({ status: z.literal("paid"), paidDate: day });
const unbilled = z.object({
  status: z.literal("unbilled"),
  unbilledReason: z.enum(UNBILLED_REASONS),
  unbilledNote: z.string().trim().max(200).optional(),
});

/** `version` is the trip's version: a stale one is a 409, so two finance users never overwrite each other. */
export const tripBillingUpdate = z
  .discriminatedUnion("status", [unbilled.extend(versioned), billed.extend(versioned), paid.extend(versioned)])
  .superRefine((v, ctx) => {
    if (v.status === "unbilled" && v.unbilledReason === "other" && !v.unbilledNote) ctx.addIssue({ code: "custom", path: ["unbilledNote"], message: "Say what the reason is" });
    if (v.status === "paid" && v.paidDate < v.billDate) ctx.addIssue({ code: "custom", path: ["paidDate"], message: "Paid date is before the bill date" });
  });
export type TripBillingUpdate = z.infer<typeof tripBillingUpdate>;

