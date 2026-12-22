import type { Severity, Vehicle } from "@/lib/milk/types";
import { cn } from "@/lib/utils";

export const SEVERITY_TONE: Record<Severity, string> = { critical: "tone-critical", warning: "tone-warning", info: "tone-info" };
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
