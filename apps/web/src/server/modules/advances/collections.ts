import "server-only";
import { type Doc, defineCollection } from "../../core/mongo";

/**
 * Driver advances (replaces the AppSheet "Advance" book): operations raise a request, accounts pay
 * it from the company account and record the UTR, operations see it as paid. A paid advance posts a
 * driver expense to finance. vendorId is null for payees who are not fleet drivers (clerk, workshop),
 * which only tenant-scope users can see (same rule as devices and documents).
 *
 * After payment the payee accounts for the money: settlements (what it was spent on, approved by
 * accounts) and recoveries (unspent money back) bring the outstanding balance to zero. Settled
 * spending posts nothing more (the advance is already the expense); cash / bank / UPI returns post
 * a negative driver expense, so trip and vehicle P&L show the net cost.
 */

export interface AdvanceRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string | null;
  code: string;
  status: "requested" | "paid" | "rejected" | "cancelled";
  type: string;
  amount: string;
  requestDate: string;
  driverId: string | null;
  payeeName: string | null;
  vehicleId: string | null;
  tripId: string | null;
  narration: string | null;
  requestedBy: string | null;
  requestedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  paymentReference: string | null;
  paymentMode: string | null;
  paidOn: string | null;
  rejectReason: string | null;
  financeEntryId: string | null;
  /** Totals of approved settlements and recoveries (₹, decimal strings); kept with the rows in advance_settlements. */
  settledAmount?: string;
  recoveredAmount?: string;
  /** Closed by an admin as a company loss; missing = 0. */
  writtenOffAmount?: string;
  /** Earlier driver balance recovered from this payment (the driver received amount less this). */
  deductedAmount?: string;
  pendingAmount?: string;
  /** settled + recovered = amount: nothing left with the payee. */
  cleared?: boolean;
  /** Settlements waiting for approval or an open query: accounts need to look at it. */
  needsReview?: boolean;
  acknowledgedAt?: Date | null;
  acknowledgedBy?: string | null;
  query?: { text: string; raisedAt: Date; raisedBy: string; reply: string | null; resolvedAt: Date | null; resolvedBy: string | null } | null;
  /** Set by the Excel import ("booking:2026-10-01:7"), so a re-import does not duplicate it. */
  importKey: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

/** One settlement (spent on …) or recovery (money back) against a paid advance. */
export interface SettlementRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string | null;
  advanceId: string;
  driverId: string | null;
  kind: "expense" | "recovery";
  status: "submitted" | "approved" | "rejected";
  amount: string;
  category: string | null;
  mode: string | null;
  reference: string | null;
  date: string;
  note: string | null;
  byRecipient: boolean;
  submittedBy: string | null;
  submittedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  rejectReason: string | null;
  financeEntryId: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

/** One document per tenant (_id = tenantId): lower / upper limit per advance type. */
export interface AdvanceSettingsRow extends Doc {
  id: string;
  tenantId: string;
  limits: Record<string, { min: number; max: number; settle?: boolean }>;
  settleFrom?: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

const NOT_DELETED = { deletedAt: { $type: "null" } };

defineCollection("driver_advances", {
  policy: { kind: "tenantVendorOrTenant" },
  timestamps: true,
  defaults: () => ({
    vendorId: null,
    driverId: null,
    payeeName: null,
    vehicleId: null,
    tripId: null,
    narration: null,
    requestedBy: null,
    decidedBy: null,
    decidedAt: null,
    paymentReference: null,
    paymentMode: null,
    paidOn: null,
    rejectReason: null,
    financeEntryId: null,
    settledAmount: "0.00",
    recoveredAmount: "0.00",
    pendingAmount: "0.00",
    cleared: false,
    needsReview: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    query: null,
    importKey: null,
    createdBy: null,
    updatedBy: null,
    version: 1,
    deletedAt: null,
  }),
  indexes: [
    { key: { tenantId: 1, code: 1 }, name: "driver_advances_code_uq", unique: true },
    { key: { tenantId: 1, status: 1, requestDate: -1 }, name: "driver_advances_status" },
    { key: { tenantId: 1, driverId: 1, requestDate: -1 }, name: "driver_advances_driver", partialFilterExpression: NOT_DELETED },
    { key: { tenantId: 1, paidOn: 1 }, name: "driver_advances_paid_on", partialFilterExpression: { paidOn: { $type: "string" } } },
    { key: { tenantId: 1, vehicleId: 1, requestDate: -1 }, name: "driver_advances_vehicle", partialFilterExpression: { vehicleId: { $type: "string" } } },
    { key: { tenantId: 1, tripId: 1, _id: -1 }, name: "driver_advances_trip", partialFilterExpression: { tripId: { $gt: "" } } },
    { key: { tenantId: 1, importBatchId: 1 }, name: "driver_advances_import_batch", partialFilterExpression: { importBatchId: { $type: "string" } } },
    { key: { tenantId: 1, importKey: 1 }, name: "driver_advances_import_uq", unique: true, partialFilterExpression: { importKey: { $type: "string" } } },
    // One payment per UTR (imported rows from the sheets are exempt, as in the payment check).
    {
      key: { tenantId: 1, paymentReference: 1 },
      name: "driver_advances_utr_uq",
      unique: true,
      partialFilterExpression: { paymentReference: { $type: "string" }, importKey: { $type: "null" }, deletedAt: { $type: "null" } },
    },
  ],
});

defineCollection("advance_settlements", {
  policy: { kind: "tenantVendorOrTenant" },
  timestamps: true,
  defaults: () => ({
    vendorId: null,
    driverId: null,
    category: null,
    mode: null,
    reference: null,
    note: null,
    byRecipient: false,
    submittedBy: null,
    decidedBy: null,
    decidedAt: null,
    rejectReason: null,
    financeEntryId: null,
    version: 1,
  }),
  indexes: [
    { key: { tenantId: 1, advanceId: 1, submittedAt: 1 }, name: "advance_settlements_advance" },
    { key: { tenantId: 1, status: 1 }, name: "advance_settlements_status" },
    { key: { tenantId: 1, driverId: 1, submittedAt: -1 }, name: "advance_settlements_driver" },
    {
      key: { tenantId: 1, reference: 1 },
      name: "advance_recoveries_ref_uq",
      unique: true,
      partialFilterExpression: { kind: "recovery", reference: { $type: "string" }, status: { $in: ["submitted", "approved"] } },
    },
  ],
});

defineCollection("advance_settings", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ updatedBy: null, version: 1 }),
});
