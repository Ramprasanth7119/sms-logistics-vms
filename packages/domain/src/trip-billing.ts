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
