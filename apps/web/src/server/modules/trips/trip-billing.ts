import "server-only";
import type { TripBilling, TripBillingUpdate, TripPaymentFilter, TripPaymentsQuery, TripPaymentSummary, TripPaymentTotal } from "@vms/contracts";
import { fixed, paymentDaysLeft, paymentProgress, proRataReceived, sumDecimals, tripDueDate } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col, type Doc, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, found } from "@/server/core/query";
import { tenantSettings } from "@/server/core/tenant-settings";
import { paymentQuestionsService } from "./payment-questions.service";

/**
 * Payment status of a trip: the `billing` sub-document on the trip (client sheet: bill date,
 * invoice no., credit days, paid date). Entered by finance (`source: "manual"`) or kept by a VMS
 * invoice (`source: "invoice"`: set when the invoice is issued, cleared on cancel, paid date set
 * when the invoice is paid in full). A trip without the field is Unbilled.
 *
 * "Partially billed" is not stored as a status: it is a Billed trip with `receivedAmount` above zero
 * (so every "billed" query, the overdue rule and the reminders keep working, and a trip without the
 * field behaves as before). `billingView` turns it into `part_paid` for the screens.
 */
export interface StoredBilling {
  status: "unbilled" | "billed" | "paid";
  unbilledReason: TripBilling["unbilledReason"];
  unbilledNote: string | null;
  billDate: string | null;
  invoiceNumber: string | null;
  creditDays: number | null;
  dueDate: string | null;
  paidDate: string | null;
  /** Billed with some money in: the part received and the freight it is out of. Absent or null = nothing received (shown as Billed). */
  receivedAmount?: string | null;
  billedAmount?: string | null;
  source: "manual" | "invoice";
}

export const UNBILLED_STORED: StoredBilling = {
  status: "unbilled",
  unbilledReason: null,
  unbilledNote: null,
  billDate: null,
  invoiceNumber: null,
  creditDays: null,
  dueDate: null,
  paidDate: null,
  receivedAmount: null,
  billedAmount: null,
  source: "manual",
};

/** Payment statuses that take a trip out of VMS invoicing: finance recorded the bill outside VMS. */
export const MANUALLY_SETTLED: StoredBilling["status"][] = ["billed", "paid"];

/** What the screens get: the stored sub-document plus the days left while Billed. */
export function billingView(stored: StoredBilling | null | undefined, today: string): TripBilling {
  const b = { ...UNBILLED_STORED, ...(stored ?? {}) };
  const part = b.status === "billed" && !!b.receivedAmount && Number(b.receivedAmount) > 0;
  return { ...b, status: part ? "part_paid" : b.status, daysLeft: b.status === "billed" && b.dueDate ? paymentDaysLeft(b.dueDate, today) : null };
}

/**
 * What a Trip Desk sees of the payment: the status, why it is Unbilled (the reason, not finance's own
 * note), the due date and the days left. No bill date, invoice number, credit days or paid date.
 */
export function deskBillingView(stored: StoredBilling | null | undefined, today: string): TripBilling {
  const b = billingView(stored, today);
  // No amounts for a Trip Desk: only the label ("Partially billed") and the due date.
  return { ...UNBILLED_STORED, status: b.status, unbilledReason: b.unbilledReason, dueDate: b.dueDate, daysLeft: b.daysLeft };
}

/** Completed trips with a payment status. A trip without the field is Unbilled. */
export function paymentFilter(payment: TripPaymentFilter, today: string): Filter<Doc> {
  const status = "completed";
  if (payment === "unbilled") return { status, "billing.status": { $nin: ["billed", "paid"] } };
  if (payment === "paid") return { status, "billing.status": "paid" };
  if (payment === "part_paid") return { status, "billing.status": "billed", "billing.receivedAmount": { $nin: [null, "0.00"] } };
  return { status, "billing.status": "billed", ...(payment === "overdue" ? { "billing.dueDate": { $lt: today } } : {}) };
}

/** The sub-document a manual entry stores. */
export function storedFromUpdate(input: TripBillingUpdate, freight = "0"): StoredBilling {
  if (input.status === "unbilled") {
    return { ...UNBILLED_STORED, unbilledReason: input.unbilledReason, unbilledNote: input.unbilledReason === "other" ? (input.unbilledNote ?? null) : null };
  }
  return {
    ...UNBILLED_STORED,
    status: input.status === "part_paid" ? "billed" : input.status,
    billDate: input.billDate,
    invoiceNumber: input.invoiceNumber,
    creditDays: input.creditDays,
    dueDate: tripDueDate(input.billDate, input.creditDays),
    paidDate: input.status === "paid" ? input.paidDate : null,
    receivedAmount: input.status === "part_paid" ? fixed(input.receivedAmount, 2) : null,
    billedAmount: input.status === "part_paid" ? fixed(freight, 2) : null,
  };
}

class TripBillingService {
  /** Completed trips and their freight by payment status, for admin and finance. */
  async summary(query: TripPaymentsQuery): Promise<TripPaymentSummary> {
    const { today } = await tenantSettings();
    const freight = { $toDecimal: { $ifNull: ["$incomeAmount", "0"] } };
    const rows = await tx(() =>
      col("trips").aggregate<{ _id: { payment: "unbilled" | "billed" | "paid"; part: boolean; overdue: boolean; customerId: string | null; thirdParty: boolean }; trips: number; amount: { toString(): string }; received: { toString(): string }; withoutFreight: number }>([
        {
          $match: {
            deletedAt: null,
            status: "completed",
            ...(query.customerId ? { customerId: query.customerId } : {}),
            ...(query.thirdParty ? { thirdParty: query.thirdParty === "true" ? true : { $ne: true } } : {}),
          },
        },
        {
          $group: {
            _id: {
              payment: { $cond: [{ $in: ["$billing.status", ["billed", "paid"]] }, "$billing.status", "unbilled"] },
              // In an aggregate null sorts before any text, so a missing due date must be ruled out.
              part: { $and: [{ $eq: ["$billing.status", "billed"] }, { $gt: [{ $toDecimal: { $ifNull: ["$billing.receivedAmount", "0"] } }, 0] }] },
              overdue: { $and: [{ $eq: ["$billing.status", "billed"] }, { $gt: ["$billing.dueDate", null] }, { $lt: ["$billing.dueDate", today] }] },
              customerId: { $ifNull: ["$customerId", null] },
              thirdParty: { $eq: ["$thirdParty", true] },
            },
            trips: { $sum: 1 },
            amount: { $sum: freight },
            // Paid: all the freight; Partially billed: the part received; Billed and Unbilled: nothing yet.
            received: { $sum: { $cond: [{ $eq: ["$billing.status", "paid"] }, freight, { $toDecimal: { $ifNull: ["$billing.receivedAmount", "0"] } }] } },
            withoutFreight: { $sum: { $cond: [{ $gt: [freight, 0] }, 0, 1] } },
          },
        },
      ]),
    );
    const total = (of: typeof rows, payment: TripPaymentFilter): TripPaymentTotal => {
      const part = of.filter((r) => (payment === "overdue" ? r._id.overdue : payment === "part_paid" ? r._id.part : r._id.payment === payment));
      return {
        trips: part.reduce((n, r) => n + r.trips, 0),
        amount: fixed(sumDecimals(part.map((r) => r.amount.toString())), 2),
        withoutFreight: part.reduce((n, r) => n + r.withoutFreight, 0),
        received: fixed(sumDecimals(part.map((r) => r.received.toString())), 2),
      };
    };
    const totals = (of: typeof rows) => ({ unbilled: total(of, "unbilled"), billed: total(of, "billed"), part_paid: total(of, "part_paid"), overdue: total(of, "overdue"), paid: total(of, "paid") });
    const groups = Map.groupBy(rows, (r) => `${r._id.customerId ?? ""}|${r._id.thirdParty}`);
    const ids = [...new Set(rows.flatMap((r) => r._id.customerId ?? []))];
    const names = new Map((await tx(() => col("customers").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray())).map((c) => [c._id as string, c.name as string]));
    const clients = [...groups.values()].map((of) => {
      const { customerId: id, thirdParty } = of[0]!._id;
      return { customer: id ? { id, name: names.get(id) ?? "Unknown client" } : null, thirdParty, ...totals(of) };
    });
    return { ...totals(rows), clients };
  }

  /** Finance sets Unbilled (with a reason), Billed or Paid on a completed trip that is not on a VMS invoice. */
  async update(actor: AuthContext, id: string, input: TripBillingUpdate): Promise<TripBilling> {
    let next = UNBILLED_STORED;
    await tx(async () => {
      const trip = found(
        await col<Doc & { version: number }>("trips").findOne({ _id: id, deletedAt: null }, { projection: { status: 1, invoiceId: 1, billing: 1, version: 1, incomeAmount: 1 } }),
        "Trip",
      );
      const freight = (trip.incomeAmount as string | null | undefined) ?? "0";
      if (input.status === "part_paid") {
        const progress = paymentProgress(freight, input.receivedAmount);
        if (!(Number(freight) > 0)) throw Errors.validation([{ path: "receivedAmount", message: "Enter the trip freight first, so the balance can be worked out." }]);
        if (progress === "none" || progress === "invalid") throw Errors.validation([{ path: "receivedAmount", message: "Enter the amount received so far (more than 0). If nothing is received yet, choose Billed." }]);
        if (progress === "full") throw Errors.validation([{ path: "receivedAmount", message: `That covers the whole freight (${fixed(freight, 2)}). Choose Paid instead.` }]);
      }
      next = storedFromUpdate(input, freight);
      assertVersion(trip, input.version);
      if (trip.status !== "completed") throw Errors.conflict("Payment status can be set once the trip is completed.");
      if (trip.invoiceId) throw Errors.conflict("This trip is on a VMS invoice: its payment status follows the invoice.");
      await col("trips").updateOne({ _id: id }, { $set: { billing: next, updatedBy: actor.userId }, $inc: bumpVersion });
      if (next.status === "paid") await paymentQuestionsService.tripsPaid([id]);
      await auditService.record({
        action: "trip.billing_updated",
        entityType: "trip",
        entityId: id,
        before: { billing: (trip.billing as StoredBilling | null | undefined) ?? null },
        after: { billing: next },
      });
    });
    return billingView(next, (await tenantSettings()).today);
  }

  // -- kept in step with VMS invoices (called inside the invoice's own transaction) --

  /**
   * The invoice was issued: its trips are Billed, with its number, date and credit days. A trip finance
   * already marked Billed or Paid by hand keeps that record (invoice creation refuses such trips; this
   * covers one claimed before that check existed).
   */
  async invoiceIssued(invoiceId: string, inv: { number: string; invoiceDate: string; dueDate: string }): Promise<void> {
    const creditDays = paymentDaysLeft(inv.dueDate, inv.invoiceDate);
    const billing: StoredBilling = { ...UNBILLED_STORED, status: "billed", billDate: inv.invoiceDate, invoiceNumber: inv.number, creditDays, dueDate: inv.dueDate, source: "invoice" };
    await col("trips").updateMany({ invoiceId, "billing.status": { $nin: MANUALLY_SETTLED } }, { $set: { billing }, $inc: bumpVersion });
  }

  /**
   * The invoice has been paid in part: its trips show Partially billed. The invoice records payments
   * per invoice, not per trip, so each trip's share is the paid part of the invoice spread over its
   * freight pro rata. A trip without freight shows plain Billed.
   */
  async invoicePartPaid(invoiceId: string, paid: string, total: string): Promise<void> {
    const trips = await col("trips").find({ invoiceId, "billing.status": "billed", "billing.source": "invoice" }, { projection: { incomeAmount: 1 } }).toArray();
    for (const t of trips) {
      const freight = (t.incomeAmount as string | null | undefined) ?? "0";
      const received = proRataReceived(freight, paid, total);
      await col("trips").updateOne(
        { _id: t._id },
        { $set: { "billing.receivedAmount": Number(received) > 0 ? received : null, "billing.billedAmount": Number(received) > 0 ? fixed(freight, 2) : null }, $inc: bumpVersion },
      );
    }
  }

  /** The invoice was paid in full: its trips are Paid (a manual billing is left as finance entered it). */
  async invoicePaid(invoiceId: string, paidDate: string): Promise<void> {
    await col("trips").updateMany(
      { invoiceId, "billing.status": "billed", "billing.source": "invoice" },
      { $set: { "billing.status": "paid", "billing.paidDate": paidDate, "billing.receivedAmount": null, "billing.billedAmount": null }, $inc: bumpVersion },
    );
    await paymentQuestionsService.tripsPaid(await col("trips").distinct("_id", { invoiceId }));
  }

  /** The invoice was cancelled: its trips go back to Unbilled (the caller clears invoiceId). */
  async invoiceCancelled(invoiceId: string): Promise<void> {
    await col("trips").updateMany({ invoiceId, "billing.source": "invoice" }, { $set: { billing: null }, $inc: bumpVersion });
  }
}

export const tripBillingService = new TripBillingService();
