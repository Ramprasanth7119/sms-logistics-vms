/** Preventive maintenance and document reminders (specification 11). */

export interface PlanInterval {
  intervalDays: number | null;
  intervalKm: number | null;
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** When the next service falls due after one done on a day at an odometer reading. */
export function nextDue(plan: PlanInterval, doneOn: string | null, doneKm: number | null): { nextDueOn: string | null; nextDueKm: number | null } {
  return {
    nextDueOn: plan.intervalDays && doneOn ? addDays(doneOn, plan.intervalDays) : null,
    nextDueKm: plan.intervalKm && doneKm !== null ? Math.round((doneKm + plan.intervalKm) * 10) / 10 : null,
  };
}

export type DueStatus = "ok" | "due_soon" | "overdue";

/** Whichever comes first — date or distance — decides. */
export function maintenanceStatus(
  plan: { nextDueOn: string | null; nextDueKm: number | null; remindDays: number; remindKm: number },
  today: string,
  currentKm: number | null,
): { status: DueStatus; daysLeft: number | null; kmLeft: number | null } {
  const daysLeft = plan.nextDueOn ? daysBetween(today, plan.nextDueOn) : null;
  const kmLeft = plan.nextDueKm !== null && currentKm !== null ? Math.round((plan.nextDueKm - currentKm) * 10) / 10 : null;
  const overdue = (daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft < 0);
  const soon = (daysLeft !== null && daysLeft <= plan.remindDays) || (kmLeft !== null && kmLeft <= plan.remindKm);
  return { status: overdue ? "overdue" : soon ? "due_soon" : "ok", daysLeft, kmLeft };
}

export const DEFAULT_REMINDER_DAYS = [30, 15, 7, 1, 0] as const;

/**
 * Reminder stage of a document: the nearest reminder day not yet passed ("30", "15", … "0" on
 * the expiry day), "expired" after it, or null when it is further away than the first reminder.
 */
export function reminderStage(daysLeft: number, reminderDays: readonly number[] = DEFAULT_REMINDER_DAYS): string | null {
  if (daysLeft < 0) return "expired";
  const due = [...reminderDays].sort((a, b) => a - b).find((d) => daysLeft <= d);
  return due === undefined ? null : String(due);
}
