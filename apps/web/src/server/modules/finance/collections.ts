import "server-only";
import { defineCollection } from "@/server/core/mongo";

// Port of packages/db/src/schema/finance.ts (+ 0014_finance.sql / 0015_finance_security.sql).
// Policies: finance_entries and bills are vendor-owned (tenant + app_vendor_visible(vendor_id));
// categories, invoices, invoice lines, payments and allocations are tenant-level.
// CHECK constraints (status/kind/source enums, total = amount + tax, payment party/amount,
// allocation target) are enforced by the zod contracts and the service code that writes the rows.

defineCollection("finance_categories", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ gstRate: null, allocate: false, system: false, status: "active", sortOrder: 100, version: 1 }),
  indexes: [{ key: { tenantId: 1, code: 1 }, name: "finance_categories_code_uq", unique: true }],
});

defineCollection("finance_entries", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    vehicleId: null,
    tripId: null,
    driverId: null,
    taxAmount: "0.00",
    reference: null,
    description: null,
    supplierId: null,
    customerId: null,
    status: "draft",
    source: "manual",
    sourceId: null,
    reversesId: null,
    reversedById: null,
    receiptFileId: null,
    submittedAt: null,
    approvedBy: null,
    approvedAt: null,
    postedBy: null,
    postedAt: null,
    rejectReason: null,
    createdBy: null,
    updatedBy: null,
    version: 1,
    deletedAt: null,
  }),
  indexes: [
    { key: { tenantId: 1, status: 1, entryDate: 1 }, name: "fe_status_date_idx" },
    { key: { tenantId: 1, vehicleId: 1, entryDate: 1 }, name: "fe_vehicle_date_idx" },
    { key: { tenantId: 1, vendorId: 1, entryDate: 1 }, name: "fe_vendor_date_idx" },
    { key: { tenantId: 1, tripId: 1 }, name: "fe_trip_idx", partialFilterExpression: { tripId: { $type: "string" } } },
    { key: { tenantId: 1, importBatchId: 1 }, name: "fe_import_batch_idx", partialFilterExpression: { importBatchId: { $type: "string" } } },
    // Postings of a source record whatever their reversal state (the unique index below covers only the originals).
    { key: { tenantId: 1, source: 1, sourceId: 1, status: 1 }, name: "fe_source_idx", partialFilterExpression: { sourceId: { $type: "string" } } },
    // An automatic posting is created once per source record (a reversal is a separate row).
    // (WHERE source_id IS NOT NULL AND reverses_id IS NULL)
    {
      key: { tenantId: 1, source: 1, sourceId: 1 },
      name: "fe_source_uq",
      unique: true,
      partialFilterExpression: { sourceId: { $type: "string" }, reversesId: { $type: "null" } },
    },
  ],
});

defineCollection("invoices", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({
    branchId: null,
    number: null,
    supplierGstin: null,
    customerGstin: null,
    placeOfSupply: null,
    subtotal: "0.00",
    discount: "0.00",
    taxable: "0.00",
    cgst: "0.00",
    sgst: "0.00",
    igst: "0.00",
    total: "0.00",
    paid: "0.00",
    status: "draft",
    issuedAt: null,
    cancelledAt: null,
    cancelReason: null,
    notes: null,
    createdBy: null,
    updatedBy: null,
    version: 1,
    deletedAt: null,
  }),
  indexes: [
    { key: { tenantId: 1, number: 1 }, name: "invoices_number_uq", unique: true, partialFilterExpression: { number: { $type: "string" } } },
    { key: { tenantId: 1, customerId: 1, invoiceDate: 1 }, name: "invoices_customer_idx" },
    { key: { tenantId: 1, invoiceDate: -1, _id: -1 }, name: "invoices_date_idx" },
  ],
});

defineCollection("invoice_lines", {
  policy: { kind: "tenant" },
  defaults: () => ({ tripId: null, hsnSac: "9965", quantity: "1.000", unit: "trip", discount: "0.00" }),
  indexes: [
    { key: { invoiceId: 1, seq: 1 }, name: "invoice_lines_seq_uq", unique: true },
    { key: { tenantId: 1, tripId: 1 }, name: "invoice_lines_trip_idx" },
  ],
});

defineCollection("bills", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  // activeNumber: explicit flag for the partial unique index bills_supplier_number_uq
  // (WHERE deleted_at IS NULL AND status <> 'cancelled'); set to false when the bill is cancelled.
  defaults: () => ({
    vehicleId: null,
    taxAmount: "0.00",
    paid: "0.00",
    status: "draft",
    fileId: null,
    description: null,
    approvedBy: null,
    approvedAt: null,
    createdBy: null,
    updatedBy: null,
    version: 1,
    deletedAt: null,
    activeNumber: true,
  }),
  indexes: [
    { key: { tenantId: 1, supplierId: 1, billNumber: 1 }, name: "bills_supplier_number_uq", unique: true, partialFilterExpression: { activeNumber: true } },
    { key: { tenantId: 1, supplierId: 1, billDate: 1 }, name: "bills_supplier_idx" },
    { key: { tenantId: 1, billDate: -1, _id: -1 }, name: "bills_date_idx" },
  ],
});

defineCollection("payments", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ customerId: null, supplierId: null, reference: null, notes: null, unallocated: "0.00", createdBy: null, updatedBy: null }),
  indexes: [{ key: { tenantId: 1, paymentDate: 1 }, name: "payments_date_idx" }],
});

defineCollection("payment_allocations", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ invoiceId: null, billId: null }),
  indexes: [
    { key: { tenantId: 1, paymentId: 1 }, name: "pa_payment_idx" },
    { key: { tenantId: 1, invoiceId: 1 }, name: "pa_invoice_idx" },
    { key: { tenantId: 1, billId: 1 }, name: "pa_bill_idx" },
  ],
});
