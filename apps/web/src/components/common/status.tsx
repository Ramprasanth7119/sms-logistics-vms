import { AlertTriangle, CalendarClock, CheckCircle2, CircleDashed, CircleDot, CircleOff, Clock, MapPinCheck, Navigation, OctagonX, PauseCircle, Send, UserCheck, Wrench, XCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

interface StatusStyle {
  label: string;
  icon: LucideIcon;
  cls: string;
}

/**
 * Pill tones (DESIGN-SYSTEM.md 3.8). good: done, valid, paid · moving: working right now ·
 * info: waiting on someone else, scheduled, sent · warning: needs action soon · serious: missing,
 * maintenance needed · critical: blocked, expired, failed · neutral: draft, cancelled, inactive ·
 * ink: the single "approved for posting" emphasis. Colours live in styles/theme.css (light and dark).
 */
export const TONE = {
  good: "tone-good",
  moving: "tone-moving",
  info: "tone-info",
  warning: "tone-warning",
  serious: "tone-serious",
  critical: "tone-critical",
  neutral: "tone-neutral",
  ink: "tone-ink",
} as const;

/** Vehicle display status: icon + label + tint (never colour alone). */
export const VEHICLE_STATUS: Record<string, StatusStyle> = {
  available: { label: "Available", icon: CheckCircle2, cls: TONE.good },
  assigned: { label: "Assigned", icon: CircleDot, cls: TONE.info },
  running: { label: "On trip", icon: Navigation, cls: TONE.moving },
  idle: { label: "Idle", icon: PauseCircle, cls: TONE.warning },
  maintenance: { label: "Maintenance", icon: Wrench, cls: TONE.serious },
  offline: { label: "Offline", icon: CircleOff, cls: TONE.neutral },
  inactive: { label: "Inactive", icon: CircleDashed, cls: TONE.neutral },
};

export const DRIVER_STATUS: Record<string, StatusStyle> = {
  active: { label: "Active", icon: CheckCircle2, cls: TONE.good },
  on_leave: { label: "On leave", icon: Clock, cls: TONE.warning },
  inactive: { label: "Inactive", icon: CircleDashed, cls: TONE.neutral },
};

export const EXPIRY_STATUS: Record<string, StatusStyle> = {
  valid: { label: "Valid", icon: CheckCircle2, cls: TONE.good },
  expiring_soon: { label: "Expiring soon", icon: AlertTriangle, cls: TONE.warning },
  expired: { label: "Expired", icon: XCircle, cls: TONE.critical },
  no_expiry: { label: "No expiry", icon: CircleDashed, cls: TONE.neutral },
  missing: { label: "Missing", icon: AlertTriangle, cls: TONE.serious },
};

/** User account status. */
export const USER_STATUS: Record<string, StatusStyle> = {
  active: { label: "Active", icon: CheckCircle2, cls: TONE.good },
  invited: { label: "Invited", icon: Clock, cls: TONE.warning },
  disabled: { label: "Disabled", icon: CircleDashed, cls: TONE.neutral },
};

export const DEVICE_STATUS: Record<string, StatusStyle> = {
  installed: { label: "Installed", icon: CheckCircle2, cls: TONE.good },
  in_stock: { label: "In stock", icon: CircleDot, cls: TONE.neutral },
  faulty: { label: "Faulty", icon: AlertTriangle, cls: TONE.critical },
  retired: { label: "Retired", icon: CircleDashed, cls: TONE.neutral },
};

/** Trip lifecycle status. */
export const TRIP_STATUS: Record<string, StatusStyle> = {
  draft: { label: "Draft", icon: CircleDashed, cls: TONE.neutral },
  scheduled: { label: "Scheduled", icon: CalendarClock, cls: TONE.info },
  assigned: { label: "Assigned", icon: UserCheck, cls: TONE.info },
  dispatched: { label: "Dispatched", icon: Send, cls: TONE.info },
  running: { label: "In transit", icon: Navigation, cls: TONE.moving },
  arrived: { label: "Arrived", icon: MapPinCheck, cls: TONE.good },
  completed: { label: "Completed", icon: CheckCircle2, cls: TONE.good },
  cancelled: { label: "Cancelled", icon: XCircle, cls: TONE.neutral },
  aborted: { label: "Aborted", icon: OctagonX, cls: TONE.critical },
  on_hold: { label: "On hold", icon: PauseCircle, cls: TONE.warning },
};

/** Live connectivity of a GPS device. */
export const CONNECTIVITY_STATUS: Record<string, StatusStyle> = {
  online: { label: "Online", icon: CheckCircle2, cls: TONE.good },
  stale: { label: "Stale", icon: Clock, cls: TONE.warning },
  offline: { label: "Offline", icon: CircleOff, cls: TONE.critical },
  never: { label: "No data yet", icon: CircleDashed, cls: TONE.neutral },
};

/** A status as a tinted pill. `marker`: the status icon (default), a small dot, or none (label only). */
export function StatusPill({
  styles,
  value,
  label,
  className,
  marker = "icon",
}: {
  styles: Record<string, StatusStyle>;
  value: string;
  label?: string;
  className?: string;
  marker?: "icon" | "dot" | "none";
}) {
  const s = styles[value] ?? { label: value, icon: CircleDot, cls: TONE.neutral };
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex h-[1.375rem] items-center gap-1 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap", s.cls, className)}>
      {marker === "icon" && <Icon className="size-3.5" aria-hidden />}
      {marker === "dot" && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {label ?? s.label}
    </span>
  );
}

/** "Docs OK" / "2 expired" / "1 expiring" badge for vehicles. */
export function DocAlertBadge({ expired, expiringSoon }: { expired: number; expiringSoon: number }) {
  if (expired > 0) return <StatusPill styles={EXPIRY_STATUS} value="expired" label={`${expired} doc${expired > 1 ? "s" : ""} expired`} />;
  if (expiringSoon > 0) return <StatusPill styles={EXPIRY_STATUS} value="expiring_soon" label={`${expiringSoon} expiring`} />;
  return <StatusPill styles={EXPIRY_STATUS} value="valid" label="Docs OK" />;
}

/**
 * Filter pills (DESIGN-SYSTEM.md 3.16): one choice from a few, with optional counts. Selected is ink,
 * not orange, because a screen often has both navigation and filters and only one may be orange.
 */
export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  label,
  scrollOnPhone,
}: {
  options: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** Phones: one sideways-scrolling row instead of several wrapped rows (put it in an overflow-x-auto box). */
  scrollOnPhone?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex flex-wrap gap-2", scrollOnPhone && "max-sm:w-max max-sm:flex-nowrap")}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn("vms-chip", on && "vms-chip-on")}
          >
            {o.label}
            {o.count !== undefined && <span className="vms-chip-count">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Segmented control (DESIGN-SYSTEM.md 3.5): a small switch between views of the same data
 * (Chart / Table, Daily / Weekly / Monthly). The selected item is a white pill on an inset track.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
  size = "default",
}: {
  options: readonly { value: T; label: React.ReactNode; disabled?: boolean; title?: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
  size?: "default" | "sm";
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("vms-seg", size === "sm" && "vms-seg-sm", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
