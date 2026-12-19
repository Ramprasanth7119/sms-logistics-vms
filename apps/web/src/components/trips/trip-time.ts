import { dayOf, zonedMidnight } from "@vms/domain";

/** ISO instant -> "YYYY-MM-DDTHH:mm" for <input type="datetime-local">, as the clock reads in `timeZone`. */
export function toLocalInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(at);
  return `${dayOf(at, timeZone)}T${time}`;
}

/** The reverse: what was typed in the box, read as a clock time in `timeZone`, as an ISO instant. */
export function fromLocalInput(value: string, timeZone: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  return new Date(zonedMidnight(m[1]!, timeZone).getTime() + (Number(m[2]) * 60 + Number(m[3])) * 60_000).toISOString();
}
