import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A headline figure with its label (DESIGN-SYSTEM.md 3.7): label, a large regular-weight value, an
 * optional line naming the baseline, an optional footer. No tinted icon disc and no colour tint: a
 * KPI that needs attention says so in its text. A clickable card filters and shows `aria-pressed`.
 */
export function KpiCard({
  label,
  value,
  sub,
  foot,
  icon: Icon,
  active,
  onClick,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  foot?: React.ReactNode;
  icon?: LucideIcon;
  active?: boolean;
  onClick?: () => void;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      aria-pressed={onClick ? active : undefined}
      className={cn(
        // h-full + footer pinned: every card in a row has the same height, with or without a footer.
        "vms-card group relative flex h-full w-full flex-col p-5 text-left sm:p-6",
        onClick && "vms-interactive cursor-pointer",
        active && "bg-brand-soft! text-brand-soft-foreground",
      )}
    >
      <span className="flex items-start justify-between gap-3">
        <span className={cn("min-w-0 text-sm leading-snug", active ? "text-brand-soft-foreground" : "text-ink-3")}>{label}</span>
        {Icon && <Icon className={cn("size-[1.125rem] shrink-0", active ? "text-brand-soft-foreground" : "text-ink-3")} aria-hidden />}
      </span>
      <span className="mt-3 block truncate text-[1.75rem] leading-none font-normal tracking-[-0.03em] sm:text-[2rem]">{value}</span>
      {sub && <span className={cn("mt-2 text-[0.8125rem]", active ? "text-brand-soft-foreground" : "text-ink-3")}>{sub}</span>}
      {foot && (
        <>
          <span className="min-h-3 flex-1" aria-hidden />
          <span className="mt-3 rounded-xl bg-surface-inset px-3 py-2 text-[0.8125rem] text-ink-2">{foot}</span>
        </>
      )}
    </Comp>
  );
}

/**
 * KPI strip: one white card split into inset tiles (no hairlines, no tint, no icon disc). Phones: two
 * columns, an odd last tile spans both; wider screens fill the width and wrap by available space. Clickable tiles filter: hover tone, active brand-soft.
 */
export function SummaryStrip({ items }: { items: { label: string; value: React.ReactNode; onClick?: () => void; active?: boolean }[] }) {
  return (
    <div
      className={cn(
        "vms-card mb-4 grid grid-cols-2 gap-2 p-2 sm:gap-3 sm:p-3 max-sm:[&>*:last-child:nth-child(odd)]:col-span-2",
        // Six cards go 3 + 3 or all in one row, never five and a lone one.
        items.length === 6 ? "sm:grid-cols-3 2xl:grid-cols-6" : "sm:grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))]",
      )}
    >
      {items.map(({ label, value, onClick, active }) => {
        const Comp = onClick ? "button" : "div";
        return (
          <Comp
            key={label}
            type={onClick ? "button" : undefined}
            onClick={onClick}
            aria-pressed={onClick ? active : undefined}
            className={cn(
              "flex min-w-0 flex-col justify-between gap-2 rounded-xl bg-surface-inset px-4 py-3.5 text-left transition-colors duration-[120ms]",
              onClick && "hover:bg-surface-sunken",
              active && "bg-brand-soft text-brand-soft-foreground hover:bg-brand-soft",
            )}
          >
            <span className={cn("block text-sm leading-snug", active ? "text-brand-soft-foreground" : "text-ink-3")}>{label}</span>
            <span className="block truncate text-2xl leading-none font-normal tracking-[-0.02em]">{value}</span>
          </Comp>
        );
      })}
    </div>
  );
}
