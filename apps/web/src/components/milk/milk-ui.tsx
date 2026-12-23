import type { TempStatus } from "@/lib/milk/temperature";
import type { LiveState, Severity, Vehicle } from "@/lib/milk/types";
import { cn } from "@/lib/utils";

export const SEVERITY_TONE: Record<Severity, string> = { critical: "tone-critical", warning: "tone-warning", info: "tone-info" };
export const STATE_LABEL: Record<LiveState, string> = { moving: "Moving", idle: "Idle", stopped: "Stopped", loading: "Loading", offline: "No signal" };
export const STATE_TONE: Record<LiveState, string> = { moving: "tone-moving", idle: "tone-warning", stopped: "tone-good", loading: "tone-info", offline: "tone-neutral" };
export const TEMP_STATUS: Record<TempStatus, { label: string; tone: string }> = {
  ok: { label: "Within limit", tone: "tone-good" },
  excursion: { label: "Rising", tone: "tone-warning" },
  incident: { label: "Incident", tone: "tone-critical" },
  reefer_off: { label: "Reefer off (empty)", tone: "tone-neutral" },
  no_sensor: { label: "No sensor", tone: "tone-neutral" },
};
/** Sort order: what needs attention first. */
export const tempRank = (s: TempStatus): number => ["incident", "excursion", "ok", "reefer_off", "no_sensor"].indexOf(s);
export const SEVERITY_LABEL: Record<Severity, string> = { critical: "Critical", warning: "Warning", info: "For information" };

/** A small status pill in the app's tones (text always says it, never colour alone). */
export function Pill({ tone, children, className }: { tone: string; children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex h-[1.375rem] items-center gap-1 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap", tone, className)}>{children}</span>;
}

export const SeverityPill = ({ severity }: { severity: Severity }) => <Pill tone={SEVERITY_TONE[severity]}>{SEVERITY_LABEL[severity]}</Pill>;

export const regOf = (v: Vehicle | undefined, fallback = "") => v?.registration ?? fallback;

export const nf = (n: number, dp = 0) => n.toLocaleString("en-IN", { maximumFractionDigits: dp, minimumFractionDigits: dp });

/** Time of day in India. */
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
export const dayMonth = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });
export const dayTime = (iso: string) => `${dayMonth(iso)}, ${hhmm(iso)}`;
export const duration = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min` : `${min} min`);

export const CLIENT_NAME: Record<string, string> = { hatsun: "Hatsun", elanadu: "Elanadu", shreeja: "Shreeja" };

/** Rupees, with the minus sign in front. */
export const inr = (n: number) => `${n < 0 ? "−" : ""}₹${nf(Math.abs(Math.round(n)))}`;
/** A calendar date (yyyy-mm-dd) as "05 Dec 2026". */
export const isoDay = (iso: string) => new Date(`${iso}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export const TH = "px-4 py-2.5 font-medium whitespace-nowrap";
export const THR = `${TH} text-right`;
export const TD = "px-4 py-3 whitespace-nowrap";
export const TDR = `num ${TD} text-right`;
export const LINK = "text-[0.8125rem] font-medium whitespace-nowrap underline underline-offset-2";
