import "server-only";
import type { TripBilling, TripBillingUpdate } from "@vms/contracts";
import { paymentDaysLeft, tripDueDate } from "@vms/domain";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col, type Doc, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, found } from "@/server/core/query";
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

/** Payment statuses that take a trip out of VMS invoicing: finance recorded the bill outside VMS. */
export const MANUALLY_SETTLED: StoredBilling["status"][] = ["billed", "paid"];

/** What the screens get: the stored sub-document plus the days left while Billed. */
export function billingView(stored: StoredBilling | null | undefined, today: string): TripBilling {
  const b = { ...UNBILLED_STORED, ...(stored ?? {}) };
  return { ...b, daysLeft: b.status === "billed" && b.dueDate ? paymentDaysLeft(b.dueDate, today) : null };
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
  /** Finance sets Unbilled (with a reason), Billed or Paid on a completed trip that is not on a VMS invoice. */
  async update(actor: AuthContext, id: string, input: TripBillingUpdate): Promise<TripBilling> {
    const next = storedFromUpdate(input);
    await tx(async () => {
      const trip = found(
        await col<Doc & { version: number }>("trips").findOne({ _id: id, deletedAt: null }, { projection: { status: 1, invoiceId: 1, billing: 1, version: 1 } }),
        "Trip",
      );
      assertVersion(trip, input.version);
      if (trip.status !== "completed") throw Errors.conflict("Payment status can be set once the trip is completed.");
      if (trip.invoiceId) throw Errors.conflict("This trip is on a VMS invoice: its payment status follows the invoice.");
      await col("trips").updateOne({ _id: id }, { $set: { billing: next, updatedBy: actor.userId }, $inc: bumpVersion });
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

  /** The invoice was paid in full: its trips are Paid (a manual billing is left as finance entered it). */
  async invoicePaid(invoiceId: string, paidDate: string): Promise<void> {
    await col("trips").updateMany({ invoiceId, "billing.status": "billed", "billing.source": "invoice" }, { $set: { "billing.status": "paid", "billing.paidDate": paidDate }, $inc: bumpVersion });
  }

  /** The invoice was cancelled: its trips go back to Unbilled (the caller clears invoiceId). */
  async invoiceCancelled(invoiceId: string): Promise<void> {
    await col("trips").updateMany({ invoiceId, "billing.source": "invoice" }, { $set: { billing: null }, $inc: bumpVersion });
  }
}

export const tripBillingService = new TripBillingService();
