import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, numeric, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actors, syncColumns, timestamps, tsz } from "./columns";
import { branches, customers, drivers, suppliers, vehicles } from "./fleet";
import { tenants, vendors } from "./identity";
import { files } from "./platform";
import { trips } from "./tracking";

const money = (name: string) => numeric(name, { precision: 14, scale: 2 });

/** Income and expense categories, configurable per tenant (system ones cannot be removed). */
export const financeCategories = pgTable(
  "finance_categories",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    kind: text("kind").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    /** Default GST rate (%) suggested for entries and bills in this category. */
    gstRate: numeric("gst_rate", { precision: 5, scale: 2 }),
    /** Expenses that belong to the vendor rather than one vehicle (insurance, permits) are allocated across its vehicles. */
    allocate: boolean("allocate").notNull().default(false),
    system: boolean("system").notNull().default(false),
    status: text("status").notNull().default("active"),
    sortOrder: integer("sort_order").notNull().default(100),
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("finance_categories_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("finance_categories_code_uq").on(t.tenantId, t.code),
    check("finance_categories_kind_ck", sql`${t.kind} in ('income','expense')`),
    check("finance_categories_status_ck", sql`${t.status} in ('active','inactive')`),
  ],
);

/**
 * Income and expenses: the source of every P&L. Draft → submitted → approved → posted. Posted
 * entries never change: a correction is a reversal (negative amounts) plus, if needed, a new entry.
 */
export const financeEntries = pgTable(
  "finance_entries",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id"),
    tripId: uuid("trip_id"),
    driverId: uuid("driver_id"),
    categoryId: uuid("category_id").notNull(),
    kind: text("kind").notNull(),
    entryDate: date("entry_date").notNull(),
    /** Before tax. */
    amount: money("amount").notNull(),
    taxAmount: money("tax_amount").notNull().default("0"),
    total: money("total").notNull(),
    reference: text("reference"),
    description: text("description"),
    supplierId: uuid("supplier_id"),
    customerId: uuid("customer_id"),
    status: text("status").notNull().default("draft"),
    /** manual | trip | fuel | bill */
    source: text("source").notNull().default("manual"),
    sourceId: uuid("source_id"),
    reversesId: uuid("reverses_id"),
    reversedById: uuid("reversed_by_id"),
    receiptFileId: uuid("receipt_file_id"),
    submittedAt: tsz("submitted_at"),
    approvedBy: uuid("approved_by"),
    approvedAt: tsz("approved_at"),
    postedBy: uuid("posted_by"),
    postedAt: tsz("posted_at"),
    rejectReason: text("reject_reason"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("finance_entries_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "fe_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    foreignKey({ name: "fe_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "fe_trip_fk", columns: [t.tenantId, t.tripId], foreignColumns: [trips.tenantId, trips.id] }),
    foreignKey({ name: "fe_driver_fk", columns: [t.tenantId, t.driverId], foreignColumns: [drivers.tenantId, drivers.id] }),
    foreignKey({ name: "fe_category_fk", columns: [t.tenantId, t.categoryId], foreignColumns: [financeCategories.tenantId, financeCategories.id] }),
    foreignKey({ name: "fe_supplier_fk", columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
    foreignKey({ name: "fe_customer_fk", columns: [t.tenantId, t.customerId], foreignColumns: [customers.tenantId, customers.id] }),
    foreignKey({ name: "fe_receipt_fk", columns: [t.tenantId, t.receiptFileId], foreignColumns: [files.tenantId, files.id] }),
    index("fe_status_date_idx").on(t.tenantId, t.status, t.entryDate),
    index("fe_vehicle_date_idx").on(t.tenantId, t.vehicleId, t.entryDate),
    index("fe_vendor_date_idx").on(t.tenantId, t.vendorId, t.entryDate),
    // An automatic posting is created once per source record (a reversal is a separate row).
    uniqueIndex("fe_source_uq").on(t.tenantId, t.source, t.sourceId).where(sql`${t.sourceId} is not null and ${t.reversesId} is null`),
    check("fe_kind_ck", sql`${t.kind} in ('income','expense')`),
    check("fe_status_ck", sql`${t.status} in ('draft','submitted','approved','posted','rejected')`),
    check("fe_source_ck", sql`${t.source} in ('manual','trip','fuel','bill','maintenance')`),
    check("fe_total_ck", sql`${t.total} = ${t.amount} + ${t.taxAmount}`),
  ],
);

/** Customer tax invoices (GST). Numbered when issued: INV/2026-27/00001 per financial year. */
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    branchId: uuid("branch_id"),
    customerId: uuid("customer_id").notNull(),
    number: text("number"),
    invoiceDate: date("invoice_date").notNull(),
    dueDate: date("due_date").notNull(),
    supplierGstin: text("supplier_gstin"),
    customerGstin: text("customer_gstin"),
    /** Two-digit state code of the place of supply. */
    placeOfSupply: text("place_of_supply"),
    /** intra: CGST + SGST; inter: IGST. */
    taxType: text("tax_type").notNull(),
    subtotal: money("subtotal").notNull().default("0"),
    discount: money("discount").notNull().default("0"),
    taxable: money("taxable").notNull().default("0"),
    cgst: money("cgst").notNull().default("0"),
    sgst: money("sgst").notNull().default("0"),
    igst: money("igst").notNull().default("0"),
    total: money("total").notNull().default("0"),
    paid: money("paid").notNull().default("0"),
    status: text("status").notNull().default("draft"),
    issuedAt: tsz("issued_at"),
    cancelledAt: tsz("cancelled_at"),
    cancelReason: text("cancel_reason"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("invoices_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("invoices_number_uq").on(t.tenantId, t.number).where(sql`${t.number} is not null`),
    foreignKey({ name: "invoices_customer_fk", columns: [t.tenantId, t.customerId], foreignColumns: [customers.tenantId, customers.id] }),
    foreignKey({ name: "invoices_branch_fk", columns: [t.tenantId, t.branchId], foreignColumns: [branches.tenantId, branches.id] }),
    index("invoices_customer_idx").on(t.tenantId, t.customerId, t.invoiceDate),
    check("invoices_status_ck", sql`${t.status} in ('draft','issued','partially_paid','paid','cancelled')`),
    check("invoices_tax_type_ck", sql`${t.taxType} in ('intra','inter')`),
  ],
);

export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    seq: integer("seq").notNull(),
    tripId: uuid("trip_id"),
    description: text("description").notNull(),
    /** SAC 9965: goods transport services. */
    hsnSac: text("hsn_sac").notNull().default("9965"),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull().default("1"),
    unit: text("unit").notNull().default("trip"),
    rate: money("rate").notNull(),
    amount: money("amount").notNull(),
    discount: money("discount").notNull().default("0"),
    gstRate: numeric("gst_rate", { precision: 5, scale: 2 }).notNull(),
    taxAmount: money("tax_amount").notNull(),
  },
  (t) => [
    foreignKey({ name: "invoice_lines_invoice_fk", columns: [t.tenantId, t.invoiceId], foreignColumns: [invoices.tenantId, invoices.id] }).onDelete("cascade"),
    foreignKey({ name: "invoice_lines_trip_fk", columns: [t.tenantId, t.tripId], foreignColumns: [trips.tenantId, trips.id] }),
    unique("invoice_lines_seq_uq").on(t.invoiceId, t.seq),
    index("invoice_lines_trip_idx").on(t.tenantId, t.tripId),
  ],
);

/** Supplier bills (payables). Approving a bill posts its expense. */
export const bills = pgTable(
  "bills",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    supplierId: uuid("supplier_id").notNull(),
    vehicleId: uuid("vehicle_id"),
    categoryId: uuid("category_id").notNull(),
    billNumber: text("bill_number").notNull(),
    billDate: date("bill_date").notNull(),
    dueDate: date("due_date").notNull(),
    amount: money("amount").notNull(),
    taxAmount: money("tax_amount").notNull().default("0"),
    total: money("total").notNull(),
    paid: money("paid").notNull().default("0"),
    status: text("status").notNull().default("draft"),
    fileId: uuid("file_id"),
    description: text("description"),
    approvedBy: uuid("approved_by"),
    approvedAt: tsz("approved_at"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("bills_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("bills_supplier_number_uq").on(t.tenantId, t.supplierId, t.billNumber).where(sql`${t.deletedAt} is null and ${t.status} <> 'cancelled'`),
    foreignKey({ name: "bills_vendor_fk", columns: [t.tenantId, t.vendorId], foreignColumns: [vendors.tenantId, vendors.id] }),
    foreignKey({ name: "bills_supplier_fk", columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
    foreignKey({ name: "bills_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "bills_category_fk", columns: [t.tenantId, t.categoryId], foreignColumns: [financeCategories.tenantId, financeCategories.id] }),
    foreignKey({ name: "bills_file_fk", columns: [t.tenantId, t.fileId], foreignColumns: [files.tenantId, files.id] }),
    index("bills_supplier_idx").on(t.tenantId, t.supplierId, t.billDate),
    check("bills_status_ck", sql`${t.status} in ('draft','approved','partially_paid','paid','cancelled')`),
    check("bills_total_ck", sql`${t.total} = ${t.amount} + ${t.taxAmount}`),
  ],
);

/** Money received from customers or paid to suppliers, allocated to invoices / bills. */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    /** received (from a customer) | paid (to a supplier) */
    direction: text("direction").notNull(),
    customerId: uuid("customer_id"),
    supplierId: uuid("supplier_id"),
    paymentDate: date("payment_date").notNull(),
    amount: money("amount").notNull(),
    mode: text("mode").notNull(),
    reference: text("reference"),
    notes: text("notes"),
    /** Amount not yet allocated to invoices / bills (advance). */
    unallocated: money("unallocated").notNull().default("0"),
    ...actors,
    ...timestamps,
  },
  (t) => [
    unique("payments_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "payments_customer_fk", columns: [t.tenantId, t.customerId], foreignColumns: [customers.tenantId, customers.id] }),
    foreignKey({ name: "payments_supplier_fk", columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
    index("payments_date_idx").on(t.tenantId, t.paymentDate),
    check("payments_direction_ck", sql`${t.direction} in ('received','paid')`),
    check("payments_party_ck", sql`(${t.direction} = 'received' and ${t.customerId} is not null) or (${t.direction} = 'paid' and ${t.supplierId} is not null)`),
    check("payments_mode_ck", sql`${t.mode} in ('bank_transfer','upi','cheque','cash','card')`),
    check("payments_amount_ck", sql`${t.amount} > 0`),
  ],
);

export const paymentAllocations = pgTable(
  "payment_allocations",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    invoiceId: uuid("invoice_id"),
    billId: uuid("bill_id"),
    amount: money("amount").notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "pa_payment_fk", columns: [t.tenantId, t.paymentId], foreignColumns: [payments.tenantId, payments.id] }),
    foreignKey({ name: "pa_invoice_fk", columns: [t.tenantId, t.invoiceId], foreignColumns: [invoices.tenantId, invoices.id] }),
    foreignKey({ name: "pa_bill_fk", columns: [t.tenantId, t.billId], foreignColumns: [bills.tenantId, bills.id] }),
    check("pa_target_ck", sql`(${t.invoiceId} is null) <> (${t.billId} is null)`),
    check("pa_amount_ck", sql`${t.amount} > 0`),
  ],
);
