import { daysBetween, DEFAULT_TIME_ZONE, todayIn } from "@vms/domain";
import { useSession } from "@/lib/auth/session";

/** The signed-in company's time zone (India until the profile has loaded). */
export function tenantTimeZone(): string {
  return useSession.getState().me?.tenant?.timezone ?? DEFAULT_TIME_ZONE;
}

/** Today as YYYY-MM-DD in the company's time zone, whatever zone the laptop is set to. */
export function localToday(): string {
  return todayIn(tenantTimeZone());
}

/** The calendar day (YYYY-MM-DD) of an instant, in the company's time zone. */
export function localDay(at: Date = new Date()): string {
  return todayIn(tenantTimeZone(), at);
}

/** Days from today to `day` (negative when in the past). */
export function daysBetweenToday(day: string): number {
  return daysBetween(localToday(), day.slice(0, 10));
}
