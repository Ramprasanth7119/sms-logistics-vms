import { formatRegistration } from "@vms/domain";
import { tenantTimeZone } from "@/lib/dates";

export { formatRegistration };

const kmFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const intFormat = new Intl.NumberFormat("en-IN");

/** "87432.0" → "87,432 km" (Indian digit grouping). */
export function formatKm(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return `${kmFormat.format(Number(value))} km`;
}

export function formatInt(value: number): string {
  return intFormat.format(value);
}

/** "2026-10-08" → "8 Oct 2026" (dates are calendar dates: no time-zone shift). */
export function formatDate(day: string | null | undefined): string {
  if (!day) return "—";
  const [y, m, d] = day.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** An instant shown in the company's time zone (not the laptop's) unless another zone is given. */
export function formatDateTime(iso: string | null | undefined, timeZone: string = tenantTimeZone()): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone });
}

/** "+919876543210" → "+91 98765 43210". */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "—";
  const m = phone.match(/^\+91(\d{5})(\d{5})$/);
  return m ? `+91 ${m[1]} ${m[2]}` : phone;
}

/** Money given as a decimal string, in Indian format: "2500000.00" → "₹25,00,000". */
export function formatMoney(value: string | null | undefined, currency = "INR"): string {
  if (value === null || value === undefined || value === "") return "—";
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(Number(value));
}

/** Like formatMoney, with the paise when there are any: for an amount about to be paid or settled. */
export function formatMoneyExact(value: string): string {
  const n = Number(value);
  const paise = Math.round(n * 100) % 100 !== 0;
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: paise ? 2 : 0, maximumFractionDigits: paise ? 2 : 0 }).format(n);
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatInt(n)} ${n === 1 ? one : many}`;
}
