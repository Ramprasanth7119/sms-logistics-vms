import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type KpiTone = "blue" | "violet" | "emerald" | "amber" | "orange" | "cyan" | "red" | "slate";

/**
 * Tinted KPI card in the style of the reference dashboard. Tones are decorative (they group a card
 * with its icon), never data encoding: the label and value always carry the meaning.
 */
const TONES: Record<KpiTone, { card: string; icon: string }> = {
  blue: { card: "kpi-blue", icon: "bg-[#2563eb]/15 text-[#2563eb] dark:bg-[#3b82f6]/20 dark:text-[#7aa8ff]" },
  violet: { card: "kpi-violet", icon: "bg-[#7c3aed]/12 text-[#6d28d9] dark:bg-[#8b5cf6]/22 dark:text-[#b69cff]" },
  emerald: { card: "kpi-emerald", icon: "bg-[#059669]/12 text-[#047857] dark:bg-[#10b981]/20 dark:text-[#4fd9a4]" },
  amber: { card: "kpi-amber", icon: "bg-[#d97706]/12 text-[#b45309] dark:bg-[#f59e0b]/20 dark:text-[#fbbf4c]" },
  orange: { card: "kpi-orange", icon: "bg-[#ea580c]/12 text-[#c2410c] dark:bg-[#f97316]/20 dark:text-[#fb9a5c]" },
  cyan: { card: "kpi-cyan", icon: "bg-[#0891b2]/12 text-[#0e7490] dark:bg-[#06b6d4]/20 dark:text-[#4fd2ea]" },
  red: { card: "kpi-red", icon: "bg-[#dc2626]/12 text-[#b91c1c] dark:bg-[#ef4444]/20 dark:text-[#ff8a8a]" },
  slate: { card: "kpi-slate", icon: "bg-muted text-muted-foreground" },
};

export function KpiCard({
  label,
  value,
  sub,
  foot,
  icon: Icon,
  tone = "blue",
  active,
  onClick,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  foot?: React.ReactNode;
  icon: LucideIcon;
  tone?: KpiTone;
  active?: boolean;
  onClick?: () => void;
}) {
  const t = TONES[tone];
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      aria-pressed={onClick ? active : undefined}
      className={cn(
        // h-full + footer pinned: every card in a row has the same height, with or without a footer.
        "vms-card vms-interactive vms-shine kpi-card group relative flex h-full w-full flex-col p-4 text-left",
        t.card,
        onClick && "cursor-pointer focus-visible:ring-3 focus-visible:ring-primary/30 outline-none",
        active && "ring-2 ring-primary",
      )}
    >
      <span className="flex items-center gap-3">
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", t.icon)}>
          <Icon className="size-5" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-2xl font-semibold leading-tight tracking-tight tabular-nums">{value}</span>
          <span className="block truncate text-sm text-muted-foreground">{label}</span>
        </span>
      </span>
      {sub && <span className="mt-2 text-xs text-muted-foreground">{sub}</span>}
      {foot && (
        <>
          <span className="min-h-3 flex-1" aria-hidden />
          <span className="border-t border-border pt-2.5 text-xs text-muted-foreground">{foot}</span>
        </>
      )}
    </Comp>
  );
}

/**
 * Compact summary strip. Tiles fill the width and wrap by available space (not by fixed
 * breakpoints); hairline gaps act as dividers in any arrangement.
 */
export function SummaryStrip({ items }: { items: { label: string; value: React.ReactNode; tone?: KpiTone; icon?: LucideIcon; onClick?: () => void; active?: boolean }[] }) {
  return (
    <div className="vms-card mb-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-px overflow-hidden bg-border">
      {items.map(({ label, value, tone = "slate", icon: Icon, onClick, active }) => {
        const Comp = onClick ? "button" : "div";
        return (
          <Comp
            key={label}
            type={onClick ? "button" : undefined}
            onClick={onClick}
            aria-pressed={onClick ? active : undefined}
            className={cn(
              "flex min-w-0 items-center gap-3 bg-card px-4 py-3 text-left",
              onClick && "hover:bg-muted/50 focus-visible:bg-muted/60 outline-none",
              active && "bg-brand-soft",
            )}
          >
            {Icon && (
              <span className={cn("grid size-9 place-items-center rounded-lg", TONES[tone].icon)}>
                <Icon className="size-[18px]" aria-hidden />
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-lg font-semibold leading-tight tabular-nums">{value}</span>
              <span className="block truncate text-xs text-muted-foreground" title={label}>{label}</span>
            </span>
          </Comp>
        );
      })}
    </div>
  );
}
