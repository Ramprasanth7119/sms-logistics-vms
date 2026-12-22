import { addDays } from "./dates";

// ── Trip payment status (client sheet: bill date, invoice no., credit days, paid date) ──────────
// Pure date rules for a billed trip (statuses and reasons live in @vms/contracts). Dates are YYYY-MM-DD strings.

/** The in-app reminder starts when a billed trip has this many days (or fewer) left. */
export const PAYMENT_DUE_REMINDER_DAYS = 3;

/** Due date = bill date + credit days. */
export const tripDueDate = (billDate: string, creditDays: number): string => addDays(billDate, creditDays);

/** Whole days from `today` to `dueDate`: negative once overdue, 0 on the due date. */
export function paymentDaysLeft(dueDate: string, today: string): number {
  return Math.round((Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** A billed trip is due soon when 3 days or fewer are left (overdue included). */
export const isPaymentDueSoon = (daysLeft: number): boolean => daysLeft <= PAYMENT_DUE_REMINDER_DAYS;

/** The latest due date still inside the reminder window on `today`: billed trips due on or before it need a reminder. */
export const reminderCutoff = (today: string): string => addDays(today, PAYMENT_DUE_REMINDER_DAYS);

/** How much of a trip's freight has been received: "none" (0), "part" (more than 0, less than all), "full" (all or more), "invalid" (negative or not an amount). Amounts are decimal strings. */
export function paymentProgress(freight: string, received: string): "none" | "part" | "full" | "invalid" {
  const f = Number(freight);
  const r = Number(received);
  if (!Number.isFinite(f) || !Number.isFinite(r) || r < 0 || f < 0) return "invalid";
  if (r === 0) return "none";
  return r >= f ? "full" : "part";
}

/** The part of a VMS invoice that has been paid, spread over a trip's freight pro rata (two decimals, always below the freight). */
export function proRataReceived(freight: string, invoicePaid: string, invoiceTotal: string): string {
  const f = Number(freight);
  const total = Number(invoiceTotal);
  if (!(f > 0) || !(total > 0)) return "0.00";
  const share = Math.min(Math.round((f * Number(invoicePaid) * 100) / total) / 100, Math.max(f - 0.01, 0));
  return share.toFixed(2);
}
