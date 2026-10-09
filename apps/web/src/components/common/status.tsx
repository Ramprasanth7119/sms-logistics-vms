import { AlertTriangle, CalendarClock, CheckCircle2, CircleDashed, CircleDot, CircleOff, Clock, MapPinCheck, Navigation, OctagonX, PauseCircle, Send, UserCheck, Wrench, XCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

interface StatusStyle {
  label: string;
  icon: LucideIcon;
  cls: string;
}

/** Vehicle display status: icon + label + tint (never colour alone). */
export const VEHICLE_STATUS: Record<string, StatusStyle> = {
  available: { label: "Available", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  assigned: { label: "Assigned", icon: CircleDot, cls: "bg-[var(--series-1)]/12 text-[var(--series-1)]" },
  running: { label: "On trip", icon: Navigation, cls: "bg-[var(--series-1)]/15 text-[var(--series-1)]" },
  idle: { label: "Idle", icon: PauseCircle, cls: "bg-status-warning/15 text-status-warning" },
  maintenance: { label: "Maintenance", icon: Wrench, cls: "bg-status-serious/15 text-status-serious" },
  offline: { label: "Offline", icon: CircleOff, cls: "bg-muted text-muted-foreground" },
  inactive: { label: "Inactive", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
};

export const DRIVER_STATUS: Record<string, StatusStyle> = {
  active: { label: "Active", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  on_leave: { label: "On leave", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  inactive: { label: "Inactive", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
};

export const EXPIRY_STATUS: Record<string, StatusStyle> = {
  valid: { label: "Valid", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  expiring_soon: { label: "Expiring soon", icon: AlertTriangle, cls: "bg-status-warning/15 text-status-warning" },
  expired: { label: "Expired", icon: XCircle, cls: "bg-status-critical/12 text-status-critical" },
  no_expiry: { label: "No expiry", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
  missing: { label: "Missing", icon: AlertTriangle, cls: "bg-status-serious/15 text-status-serious" },
};

export const DEVICE_STATUS: Record<string, StatusStyle> = {
  installed: { label: "Installed", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  in_stock: { label: "In stock", icon: CircleDot, cls: "bg-muted text-muted-foreground" },
  faulty: { label: "Faulty", icon: AlertTriangle, cls: "bg-status-critical/12 text-status-critical" },
  retired: { label: "Retired", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
};

/** Trip lifecycle status. */
export const TRIP_STATUS: Record<string, StatusStyle> = {
  draft: { label: "Draft", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
  scheduled: { label: "Scheduled", icon: CalendarClock, cls: "bg-muted text-foreground" },
  assigned: { label: "Assigned", icon: UserCheck, cls: "bg-[var(--series-7)]/12 text-[var(--series-7)]" },
  dispatched: { label: "Dispatched", icon: Send, cls: "bg-[var(--series-7)]/15 text-[var(--series-7)]" },
  running: { label: "In transit", icon: Navigation, cls: "bg-[var(--series-1)]/15 text-[var(--series-1)]" },
  arrived: { label: "Arrived", icon: MapPinCheck, cls: "bg-status-good/12 text-status-good" },
  completed: { label: "Completed", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  cancelled: { label: "Cancelled", icon: XCircle, cls: "bg-muted text-muted-foreground" },
  aborted: { label: "Aborted", icon: OctagonX, cls: "bg-status-critical/12 text-status-critical" },
  on_hold: { label: "On hold", icon: PauseCircle, cls: "bg-status-warning/15 text-status-warning" },
};

/** Live connectivity of a GPS device. */
export const CONNECTIVITY_STATUS: Record<string, StatusStyle> = {
  online: { label: "Online", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  stale: { label: "Stale", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  offline: { label: "Offline", icon: CircleOff, cls: "bg-status-critical/12 text-status-critical" },
  never: { label: "No data yet", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
};

export function StatusPill({ styles, value, label, className }: { styles: Record<string, StatusStyle>; value: string; label?: string; className?: string }) {
  const s = styles[value] ?? { label: value, icon: CircleDot, cls: "bg-muted text-muted-foreground" };
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", s.cls, className)}>
      <Icon className="size-3.5" aria-hidden />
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
    <div role="radiogroup" aria-label={label} className={cn("flex flex-wrap gap-1.5", scrollOnPhone && "max-sm:w-max max-sm:flex-nowrap")}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
            value === o.value && "border-primary bg-primary text-primary-foreground hover:text-primary-foreground",
          )}
        >
          {o.label}
          {o.count !== undefined && (
            <span className={cn("rounded-md bg-muted px-1.5 text-xs tabular-nums", value === o.value && "bg-primary-foreground/20")}>{o.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}
