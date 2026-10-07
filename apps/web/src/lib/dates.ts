import { daysBetween } from "@vms/domain";

/** Today as YYYY-MM-DD in the browser's local time zone. */
export function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Days from today to `day` (negative when in the past). */
export function daysBetweenToday(day: string): number {
  return daysBetween(localToday(), day.slice(0, 10));
}
