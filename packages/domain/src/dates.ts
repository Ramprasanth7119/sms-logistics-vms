// Calendar dates (YYYY-MM-DD) and months (YYYY-MM) are local to the tenant's time zone. Turning them
// into instants always goes through zonedMidnight: never add hours to, or set the month of, an instant.

import { todayIn } from "./fleet";

/** The time zone of tenants that have none set. */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

/** Today's date (YYYY-MM-DD) in India (the default organization time zone). */
export function todayIST(now: Date = new Date()): string {
  return todayIn(DEFAULT_TIME_ZONE, now);
}

/** YYYY-MM-DD shifted by a number of days. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The UTC instant of local midnight at the start of `day` in `timeZone`. */
export function zonedMidnight(day: string, timeZone: string): Date {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const offset = (t: number) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
    const get = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
    return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - t;
  };
  let at = guess - offset(guess);
  at = guess - offset(at); // second pass for a daylight-saving change between the guess and the result
  return new Date(at);
}

/** The month (YYYY-MM) after `month`. */
export function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** The month (YYYY-MM) `n` months from `month` (n may be negative). */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/** The first day (YYYY-MM-DD) of the month after `month`. */
export function firstOfNextMonth(month: string): string {
  return `${nextMonth(month)}-01`;
}

/** The last day (YYYY-MM-DD) of `month`. */
export function lastDayOfMonth(month: string): string {
  return addDays(firstOfNextMonth(month), -1);
}

/** A local calendar month as instants [start, end) plus its first and last day. */
export function monthRange(month: string, timeZone: string): { start: Date; end: Date; first: string; last: string } {
  return { start: zonedMidnight(`${month}-01`, timeZone), end: zonedMidnight(firstOfNextMonth(month), timeZone), first: `${month}-01`, last: lastDayOfMonth(month) };
}

/** A local calendar day as instants [start, end). */
export function dayRange(day: string, timeZone: string): { start: Date; end: Date } {
  return { start: zonedMidnight(day, timeZone), end: zonedMidnight(addDays(day, 1), timeZone) };
}

/** This month (YYYY-MM) in `timeZone`. */
export function monthIn(timeZone: string, now: Date = new Date()): string {
  return todayIn(timeZone, now).slice(0, 7);
}

/** The calendar day (YYYY-MM-DD) an instant falls on in `timeZone`. */
export function dayOf(at: Date, timeZone: string): string {
  return todayIn(timeZone, at);
}
