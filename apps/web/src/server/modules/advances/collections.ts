import "server-only";
import { type Doc, defineCollection } from "../../core/mongo";

/**
 * Driver advances (replaces the AppSheet "Advance" book): operations raise a request, accounts pay
 * it from the company account and record the UTR, operations see it as paid. A paid advance posts a
 * driver expense to finance. vendorId is null for payees who are not fleet drivers (clerk, workshop),
 * which only tenant-scope users can see (same rule as devices and documents).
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
  /** Set by the Excel import ("booking:2026-10-01:7"), so a re-import does not duplicate it. */
  importKey: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

/** One document per tenant (_id = tenantId): lower / upper limit per advance type. */
export interface AdvanceSettingsRow extends Doc {
  id: string;
  tenantId: string;
  limits: Record<string, { min: number; max: number }>;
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
    { key: { tenantId: 1, importKey: 1 }, name: "driver_advances_import_uq", unique: true, partialFilterExpression: { importKey: { $type: "string" } } },
  ],
});

defineCollection("advance_settings", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ updatedBy: null, version: 1 }),
});
