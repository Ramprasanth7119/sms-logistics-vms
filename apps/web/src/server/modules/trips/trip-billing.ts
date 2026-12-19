import "server-only";
import type { TripBilling, TripBillingUpdate, TripPaymentFilter, TripPaymentsQuery, TripPaymentSummary } from "@vms/contracts";
import { fixed, paymentDaysLeft, tripDueDate } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col, type Doc, tx } from "@/server/core/mongo";
import { bumpVersion, found } from "@/server/core/query";
import { tenantSettings } from "@/server/core/tenant-settings";

/**
 * Payment status of a trip: the `billing` sub-document on the trip (client sheet: bill date,
 * invoice no., credit days, paid date). Entered by finance (`source: "manual"`) or kept by a VMS
 * invoice (`source: "invoice"`: set when the invoice is issued, cleared on cancel, paid date set
 * when the invoice is paid in full). A trip without the field is Unbilled.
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
  source: "manual",
};

/** What the screens get: the stored sub-document plus the days left while Billed. */
export function billingView(stored: StoredBilling | null | undefined, today: string): TripBilling {
  const b = { ...UNBILLED_STORED, ...(stored ?? {}) };
  return { ...b, daysLeft: b.status === "billed" && b.dueDate ? paymentDaysLeft(b.dueDate, today) : null };
}

/** Completed trips with a payment status. A trip without the field is Unbilled. */
export function paymentFilter(payment: TripPaymentFilter, today: string): Filter<Doc> {
  const status = "completed";
  if (payment === "unbilled") return { status, "billing.status": { $nin: ["billed", "paid"] } };
  if (payment === "paid") return { status, "billing.status": "paid" };
  return { status, "billing.status": "billed", ...(payment === "overdue" ? { "billing.dueDate": { $lt: today } } : {}) };
}

/** The sub-document a manual entry stores. */
export function storedFromUpdate(input: TripBillingUpdate): StoredBilling {
  if (input.status === "unbilled") {
    return { ...UNBILLED_STORED, unbilledReason: input.unbilledReason, unbilledNote: input.unbilledReason === "other" ? (input.unbilledNote ?? null) : null };
  }
  return {
    ...UNBILLED_STORED,
    status: input.status,
    billDate: input.billDate,
    invoiceNumber: input.invoiceNumber,
    creditDays: input.creditDays,
    dueDate: tripDueDate(input.billDate, input.creditDays),
    paidDate: input.status === "paid" ? input.paidDate : null,
  };
}

class TripBillingService {
  /** Completed trips and their freight by payment status, for admin and finance. */
  async summary(query: TripPaymentsQuery): Promise<TripPaymentSummary> {
    const { today } = await tenantSettings();
    const total = (payment: TripPaymentFilter) => tx(async () => {
      const [row] = await col("trips").aggregate<{ trips: number; amount: { toString(): string }; withoutFreight: number }>([
        {
          $match: {
            deletedAt: null,
            ...paymentFilter(payment, today),
            ...(query.customerId ? { customerId: query.customerId } : {}),
            ...(query.thirdParty ? { thirdParty: query.thirdParty === "true" ? true : { $ne: true } } : {}),
          },
        },
        {
          $group: {
            _id: null,
            trips: { $sum: 1 },
            amount: { $sum: { $toDecimal: { $ifNull: ["$incomeAmount", "0"] } } },
            withoutFreight: { $sum: { $cond: [{ $gt: [{ $toDecimal: { $ifNull: ["$incomeAmount", "0"] } }, 0] }, 0, 1] } },
          },
        },
      ]);
      return { trips: row?.trips ?? 0, amount: fixed(row?.amount.toString() ?? "0", 2), withoutFreight: row?.withoutFreight ?? 0 };
    });
    return { unbilled: await total("unbilled"), billed: await total("billed"), overdue: await total("overdue"), paid: await total("paid") };
  }

  /** Finance sets Unbilled (with a reason), Billed or Paid on a completed trip that is not on a VMS invoice. */
  async update(actor: AuthContext, id: string, input: TripBillingUpdate): Promise<TripBilling> {
    const next = storedFromUpdate(input);
    await tx(async () => {
      const trip = found(await col("trips").findOne({ _id: id, deletedAt: null }, { projection: { status: 1, invoiceId: 1, billing: 1 } }), "Trip");
      if (trip.status !== "completed") throw Errors.conflict("Payment status can be set once the trip is completed.");
      if (trip.invoiceId) throw Errors.conflict("This trip is on a VMS invoice: its payment status follows the invoice.");
      await col("trips").updateOne({ _id: id }, { $set: { billing: next, updatedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({
        action: "trip.billing_updated",
        entityType: "trip",
        entityId: id,
        before: { billing: (trip.billing as StoredBilling | null)?.status ?? "unbilled" },
        after: { billing: next },
      });
    });
    return billingView(next, (await tenantSettings()).today);
  }

  // -- kept in step with VMS invoices (called inside the invoice's own transaction) --

  /** The invoice was issued: its trips are Billed, with its number, date and credit days. */
  async invoiceIssued(invoiceId: string, inv: { number: string; invoiceDate: string; dueDate: string }): Promise<void> {
    const creditDays = paymentDaysLeft(inv.dueDate, inv.invoiceDate);
    const billing: StoredBilling = { ...UNBILLED_STORED, status: "billed", billDate: inv.invoiceDate, invoiceNumber: inv.number, creditDays, dueDate: inv.dueDate, source: "invoice" };
    await col("trips").updateMany({ invoiceId }, { $set: { billing }, $inc: bumpVersion });
  }

  /** The invoice was paid in full: its trips are Paid. */
  async invoicePaid(invoiceId: string, paidDate: string): Promise<void> {
    await col("trips").updateMany({ invoiceId, "billing.status": "billed" }, { $set: { "billing.status": "paid", "billing.paidDate": paidDate }, $inc: bumpVersion });
  }

  /** The invoice was cancelled: its trips go back to Unbilled (the caller clears invoiceId). */
  async invoiceCancelled(invoiceId: string): Promise<void> {
    await col("trips").updateMany({ invoiceId, "billing.source": "invoice" }, { $set: { billing: null }, $inc: bumpVersion });
  }
}

export const tripBillingService = new TripBillingService();
