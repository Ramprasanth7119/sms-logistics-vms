import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { optionalText, versioned } from "./fleet";
import { decimalString, isoDate } from "./master-data";

export const ENTRY_STATUSES = ["draft", "submitted", "approved", "posted", "rejected"] as const;
export const ENTRY_SOURCES = ["manual", "trip", "fuel", "bill", "maintenance", "advance"] as const;
export const ENTRY_KINDS = ["income", "expense"] as const;
export const PAYMENT_METHODS = ["bank_transfer", "upi", "cheque", "cash", "card"] as const;
export const PAYMENT_METHOD_LABELS: Record<(typeof PAYMENT_METHODS)[number], string> = { bank_transfer: "Bank transfer (NEFT/RTGS/IMPS)", upi: "UPI", cheque: "Cheque", cash: "Cash", card: "Card" };
export const GST_RATES = ["0", "5", "12", "18", "28"] as const;

const ref = z.object({ id: uuid, name: z.string() });
const signedMoney = z
  .string()
  .trim()
  .regex(/^-?\d{1,12}(\.\d{1,2})?$/, "Enter an amount with up to 2 decimals");

// ── categories ──

export const categoryInput = z.object({
  kind: z.enum(ENTRY_KINDS),
  code: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,30}$/, "Lowercase letters, digits and _"),
  name: z.string().trim().min(2).max(60),
  gstRate: z.enum(GST_RATES).nullable().optional(),
  allocate: z.boolean().optional(),
});
export const categoryUpdate = z.object({ name: z.string().trim().min(2).max(60).optional(), gstRate: z.enum(GST_RATES).nullable().optional(), allocate: z.boolean().optional(), status: z.enum(["active", "inactive"]).optional(), ...versioned });
export const categoryItem = z.object({
  id: uuid,
  kind: z.enum(ENTRY_KINDS),
  code: z.string(),
  name: z.string(),
  gstRate: z.string().nullable(),
  allocate: z.boolean(),
  system: z.boolean(),
  status: z.enum(["active", "inactive"]),
  version: z.number().int(),
});
export type CategoryItem = z.infer<typeof categoryItem>;

// ── entries ──

export const entryInput = z.object({
  kind: z.enum(ENTRY_KINDS),
  categoryId: uuid,
  vendorId: uuid,
  vehicleId: uuid.nullable().optional(),
  tripId: uuid.nullable().optional(),
  driverId: uuid.nullable().optional(),
  entryDate: isoDate,
  amount: decimalString(2),
  taxAmount: decimalString(2).optional(),
  reference: optionalText(60),
  description: optionalText(500),
  supplierId: uuid.nullable().optional(),
  customerId: uuid.nullable().optional(),
  receiptFileId: uuid.nullable().optional(),
  /** Submit for approval straight away (otherwise kept as a draft). */
  submit: z.boolean().optional(),
});
export type EntryInput = z.infer<typeof entryInput>;
export const entryUpdate = entryInput.omit({ kind: true, submit: true }).partial().extend(versioned);
export const entryActionRequest = z.object({ reason: optionalText(300), ...versioned });

export const entryListQuery = cursorPageQuery.extend({
  kind: z.enum(ENTRY_KINDS).optional(),
  status: z.enum(ENTRY_STATUSES).optional(),
  source: z.enum(ENTRY_SOURCES).optional(),
  categoryId: uuid.optional(),
  vendorId: uuid.optional(),
  vehicleId: uuid.optional(),
  tripId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const entryItem = z.object({
  id: uuid,
  kind: z.enum(ENTRY_KINDS),
  category: z.object({ id: uuid, code: z.string(), name: z.string() }),
  vendor: ref,
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }).nullable(),
  trip: z.object({ id: uuid, code: z.string() }).nullable(),
  entryDate: isoDate,
  amount: z.string(),
  taxAmount: z.string(),
  total: z.string(),
  reference: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(ENTRY_STATUSES),
  source: z.enum(ENTRY_SOURCES),
  reversesId: uuid.nullable(),
  reversedById: uuid.nullable(),
  receipt: z.object({ id: uuid, fileName: z.string() }).nullable(),
  rejectReason: z.string().nullable(),
  postedAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
  version: z.number().int(),
});
export type EntryItem = z.infer<typeof entryItem>;

// ── invoices ──

export const invoiceLineInput = z.object({
  tripId: uuid.nullable().optional(),
  description: z.string().trim().min(2).max(300),
  hsnSac: z.string().trim().max(10).optional(),
  quantity: z
    .string()
    .trim()
    .regex(/^\d{1,9}(\.\d{1,3})?$/),
  unit: z.string().trim().max(20).optional(),
  rate: decimalString(2),
  discount: decimalString(2).optional(),
  gstRate: z.enum(GST_RATES),
});

export const invoiceInput = z.object({
  customerId: uuid,
  branchId: uuid.nullable().optional(),
  invoiceDate: isoDate,
  dueDate: isoDate.optional(),
  /** Two-digit state code; defaults to the customer's GSTIN state. */
  placeOfSupply: z
    .string()
    .regex(/^\d{2}$/)
    .nullable()
    .optional(),
  /** Bill completed trips: one line per trip at its income. */
  tripIds: z.array(uuid).max(200).optional(),
  lines: z.array(invoiceLineInput).max(200).optional(),
  gstRate: z.enum(GST_RATES).optional(),
  notes: optionalText(1000),
});
export type InvoiceInput = z.infer<typeof invoiceInput>;
export const invoiceUpdate = invoiceInput.omit({ customerId: true, tripIds: true }).partial().extend(versioned);

export const invoiceListQuery = cursorPageQuery.extend({
  customerId: uuid.optional(),
  status: z.enum(["draft", "issued", "partially_paid", "paid", "cancelled", "outstanding"]).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const invoiceLineItem = z.object({
  id: uuid,
  seq: z.number().int(),
  tripId: uuid.nullable(),
  tripCode: z.string().nullable(),
  description: z.string(),
  hsnSac: z.string(),
  quantity: z.string(),
  unit: z.string(),
  rate: z.string(),
  amount: z.string(),
  discount: z.string(),
  gstRate: z.string(),
  taxAmount: z.string(),
});

export const invoiceItem = z.object({
  id: uuid,
  number: z.string().nullable(),
  customer: z.object({ id: uuid, name: z.string(), gstin: z.string().nullable() }),
  invoiceDate: isoDate,
  dueDate: isoDate,
  taxType: z.enum(["intra", "inter"]),
  taxable: z.string(),
  cgst: z.string(),
  sgst: z.string(),
  igst: z.string(),
  total: z.string(),
  paid: z.string(),
  balance: z.string(),
  status: z.enum(["draft", "issued", "partially_paid", "paid", "cancelled"]),
  overdueDays: z.number().int(),
  version: z.number().int(),
});
export type InvoiceItem = z.infer<typeof invoiceItem>;

export const invoiceDetail = invoiceItem.extend({
  branch: z.object({ id: uuid, name: z.string(), gstin: z.string().nullable(), address: z.record(z.string(), z.unknown()) }).nullable(),
  seller: z.object({ name: z.string(), gstin: z.string().nullable() }),
  customerAddress: z.record(z.string(), z.unknown()),
  supplierGstin: z.string().nullable(),
  customerGstin: z.string().nullable(),
  placeOfSupply: z.string().nullable(),
  subtotal: z.string(),
  discount: z.string(),
  notes: z.string().nullable(),
  lines: z.array(invoiceLineItem),
  payments: z.array(z.object({ id: uuid, date: isoDate, amount: z.string(), mode: z.string(), reference: z.string().nullable() })),
  issuedAt: isoDateTime.nullable(),
  cancelReason: z.string().nullable(),
});
export type InvoiceDetail = z.infer<typeof invoiceDetail>;

// ── bills and payments ──

export const billInput = z.object({
  supplierId: uuid,
  vendorId: uuid,
  vehicleId: uuid.nullable().optional(),
  categoryId: uuid,
  billNumber: z.string().trim().min(1).max(40),
  billDate: isoDate,
  dueDate: isoDate.optional(),
  amount: decimalString(2),
  taxAmount: decimalString(2).optional(),
  fileId: uuid.nullable().optional(),
  description: optionalText(500),
});
export type BillInput = z.infer<typeof billInput>;

export const billItem = z.object({
  id: uuid,
  supplier: ref,
  vendor: ref,
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }).nullable(),
  category: z.object({ id: uuid, name: z.string() }),
  billNumber: z.string(),
  billDate: isoDate,
  dueDate: isoDate,
  amount: z.string(),
  taxAmount: z.string(),
  total: z.string(),
  paid: z.string(),
  balance: z.string(),
  status: z.enum(["draft", "approved", "partially_paid", "paid", "cancelled"]),
  overdueDays: z.number().int(),
  file: z.object({ id: uuid, fileName: z.string() }).nullable(),
  description: z.string().nullable(),
  version: z.number().int(),
});
export type BillItem = z.infer<typeof billItem>;

export const billListQuery = cursorPageQuery.extend({
  supplierId: uuid.optional(),
  status: z.enum(["draft", "approved", "partially_paid", "paid", "cancelled", "outstanding"]).optional(),
});

export const paymentInput = z.object({
  direction: z.enum(["received", "paid"]),
  customerId: uuid.nullable().optional(),
  supplierId: uuid.nullable().optional(),
  paymentDate: isoDate,
  amount: decimalString(2),
  mode: z.enum(PAYMENT_METHODS),
  reference: optionalText(60),
  notes: optionalText(500),
  /** Apply to these invoices (received) or bills (paid); the rest stays as an advance. */
  allocations: z.array(z.object({ invoiceId: uuid.optional(), billId: uuid.optional(), amount: decimalString(2) })).max(100).default([]),
});
export type PaymentInput = z.infer<typeof paymentInput>;

export const paymentItem = z.object({
  id: uuid,
  direction: z.enum(["received", "paid"]),
  party: ref,
  paymentDate: isoDate,
  amount: z.string(),
  unallocated: z.string(),
  mode: z.enum(PAYMENT_METHODS),
  reference: z.string().nullable(),
  notes: z.string().nullable(),
  allocations: z.array(z.object({ documentId: uuid, number: z.string(), amount: z.string() })),
  createdAt: isoDateTime,
});
export type PaymentItem = z.infer<typeof paymentItem>;

export const paymentListQuery = cursorPageQuery.extend({ direction: z.enum(["received", "paid"]).optional(), customerId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional() });

// ── reports ──

export const pnlQuery = z.object({
  from: isoDate,
  to: isoDate,
  groupBy: z.enum(["vehicle", "vendor"]).default("vendor"),
  vendorId: uuid.optional(),
  vehicleId: uuid.optional(),
});

const pnlLine = z.object({
  revenue: z.string(),
  expenses: z.string(),
  /** Vendor-level expenses (e.g. insurance) shared across the vendor's vehicles. */
  allocated: z.string(),
  profit: z.string(),
  marginPct: z.number().nullable(),
  distanceKm: z.number(),
  trips: z.number().int(),
  costPerKm: z.number().nullable(),
  profitPerKm: z.number().nullable(),
  byCategory: z.record(z.string(), z.string()),
});
export type PnlLine = z.infer<typeof pnlLine>;

export const pnlResponse = z.object({
  from: isoDate,
  to: isoDate,
  categories: z.array(z.object({ code: z.string(), name: z.string(), kind: z.enum(ENTRY_KINDS) })),
  totals: pnlLine,
  rows: z.array(pnlLine.extend({ id: uuid, name: z.string(), vendorName: z.string().nullable() })),
  /** Revenue and expenses per month. */
  months: z.array(z.object({ month: z.string(), revenue: z.string(), expenses: z.string(), profit: z.string() })),
});
export type PnlResponse = z.infer<typeof pnlResponse>;

const aging = z.object({ current: z.string(), d1_30: z.string(), d31_60: z.string(), d61_90: z.string(), d90plus: z.string(), total: z.string() });

export const financeSummary = z.object({
  receivables: aging.extend({ top: z.array(z.object({ id: uuid, name: z.string(), balance: z.string() })) }),
  payables: aging.extend({ top: z.array(z.object({ id: uuid, name: z.string(), balance: z.string() })) }),
  gst: z.object({
    from: isoDate,
    to: isoDate,
    outputCgst: z.string(),
    outputSgst: z.string(),
    outputIgst: z.string(),
    inputTax: z.string(),
    net: z.string(),
    byRate: z.array(z.object({ rate: z.string(), taxable: z.string(), tax: z.string() })),
  }),
  cashflow: z.array(z.object({ month: z.string(), received: z.string(), paid: z.string(), net: z.string() })),
  pendingApproval: z.number().int(),
  unbilledTrips: z.number().int(),
  closedUntil: isoDate.nullable(),
});
export type FinanceSummary = z.infer<typeof financeSummary>;

export const closePeriodRequest = z.object({ until: isoDate.nullable() });
export { signedMoney };

// ── Finance dashboard (finance portal) ──

export const financeOverviewQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
export type FinanceOverviewQuery = z.infer<typeof financeOverviewQuery>;

const countAmount = z.object({ count: z.number().int(), amount: z.string() });

/**
 * The finance team's day, for a period. Ledger figures come from posted finance entries only (fuel,
 * toll and paid advances post there), so nothing is counted twice: paid advances are the "advance"
 * entries, "other" is every other expense. Advances also show what is waiting for payment.
 */
export const financeOverview = z.object({
  from: isoDate,
  to: isoDate,
  advances: z
    .object({
      /** Waiting for payment now (status "requested"). */
      pending: countAmount,
      /** Paid in the period (paid on). */
      paid: countAmount,
      /** Paid advances that need settlement and still have money with the payee (now). */
      outstanding: countAmount,
    })
    .nullable(),
  ledger: z.object({
    income: z.string(),
    fuel: z.string(),
    toll: z.string(),
    advances: z.string(),
    other: z.string(),
    expenses: z.string(),
    /** income − expenses (posted entries in the period). */
    net: z.string(),
    byCategory: z.array(z.object({ code: z.string(), name: z.string(), kind: z.enum(["income", "expense"]), amount: z.string() })),
  }),
  /** Customer receipts recorded in the period (billing collections). */
  collections: countAmount,
  /** Per day (per month for periods over 62 days): posted income and expenses, and advances paid. */
  series: z.object({
    unit: z.enum(["day", "month"]),
    points: z.array(
      z.object({
        /** YYYY-MM-DD, or YYYY-MM by month. */
        at: z.string(),
        income: z.string(),
        expenses: z.string(),
        advancesPaid: z.string(),
        advancesPaidCount: z.number().int(),
      }),
    ),
  }),
  recent: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["entry", "receipt"]),
      date: isoDate,
      reference: z.string().nullable(),
      vehicle: z.string().nullable(),
      party: z.string().nullable(),
      category: z.string(),
      amount: z.string(),
      direction: z.enum(["in", "out"]),
      status: z.string(),
      href: z.string().nullable(),
    }),
  ),
});
export type FinanceOverview = z.infer<typeof financeOverview>;
