import { Money } from "./money";

// Finance (specification 09). Amounts are decimal strings; arithmetic uses Money (decimal.js).
// GST treatment here is a configurable default and must be confirmed with the organization's CA.

const INR = "INR";
const m = (v: string | number) => Money.of(typeof v === "number" ? v.toFixed(2) : v, INR);

/** Indian financial year (April–March) of a date: "2026-27". */
export function financialYear(day: string): string {
  const [y, mo] = day.split("-").map(Number) as [number, number];
  const start = mo >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** INV/2026-27/00042 */
export function invoiceNumber(day: string, seq: number): string {
  return `INV/${financialYear(day)}/${String(seq).padStart(5, "0")}`;
}

/** First two characters of a GSTIN are the state code. */
export function gstinState(gstin: string | null | undefined): string | null {
  return gstin && /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : null;
}

/** Same state: CGST + SGST; different states (or unknown customer state): IGST. */
export function taxTypeFor(supplierGstin: string | null, placeOfSupply: string | null): "intra" | "inter" {
  const from = gstinState(supplierGstin);
  return from && placeOfSupply && from === placeOfSupply ? "intra" : "inter";
}

export interface LineInput {
  quantity: string;
  rate: string;
  discount?: string;
  gstRate: string;
}

export interface LineTotals {
  amount: string;
  discount: string;
  taxable: string;
  taxAmount: string;
}

/** A line: amount = quantity × rate, less discount; tax on the taxable value, rounded to paise. */
export function lineTotals(l: LineInput): LineTotals {
  const amount = m(l.rate).multiply(l.quantity).round();
  const discount = m(l.discount ?? "0");
  const taxable = amount.subtract(discount);
  const tax = taxable.multiply(l.gstRate).multiply("0.01").round();
  return { amount: amount.toString(), discount: discount.toString(), taxable: taxable.toString(), taxAmount: tax.toString() };
}

export interface InvoiceTotals {
  subtotal: string;
  discount: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
}

/** Invoice totals; intra-state tax splits evenly into CGST and SGST (any odd paisa goes to SGST). */
export function invoiceTotals(lines: LineInput[], taxType: "intra" | "inter"): InvoiceTotals {
  const each = lines.map(lineTotals);
  const sum = (k: keyof LineTotals) => Money.sum(each.map((e) => m(e[k])), INR);
  const tax = sum("taxAmount");
  const half = tax.multiply("0.5").round();
  const cgst = taxType === "intra" ? half : Money.zero(INR);
  const sgst = taxType === "intra" ? tax.subtract(half) : Money.zero(INR);
  const igst = taxType === "inter" ? tax : Money.zero(INR);
  return {
    subtotal: sum("amount").toString(),
    discount: sum("discount").toString(),
    taxable: sum("taxable").toString(),
    cgst: cgst.toString(),
    sgst: sgst.toString(),
    igst: igst.toString(),
    total: sum("taxable").add(tax).toString(),
  };
}

/** Add decimal strings exactly. */
export function addAmounts(...values: (string | null | undefined)[]): string {
  return Money.sum(values.map((v) => m(v ?? "0")), INR).toString();
}

export function subtractAmounts(a: string, b: string): string {
  return m(a).subtract(m(b)).toString();
}

/** Split an amount across parts by weight; the parts add up exactly to the amount. */
export function allocateAmount(amount: string, weights: number[]): string[] {
  if (!weights.length) return [];
  if (weights.every((w) => w <= 0)) weights = weights.map(() => 1);
  return m(amount)
    .allocate(weights.map((w) => String(Math.max(0, w))))
    .map((x) => x.toString());
}

export type AgeBucket = "current" | "1-30" | "31-60" | "61-90" | "90+";

/** Days past the due date, bucketed. */
export function ageBucket(dueDate: string, today: string): AgeBucket {
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return "current";
  if (days <= 30) return "1-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

/** Status of an invoice or bill after payments. */
export function paymentStatus(total: string, paid: string): "paid" | "partially_paid" | "unpaid" {
  const t = m(total);
  const p = m(paid);
  if (p.compare(t) >= 0) return "paid";
  return p.isZero() ? "unpaid" : "partially_paid";
}
