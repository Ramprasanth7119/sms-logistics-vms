import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Page title row. List and form pages use the dense title (28px, no eyebrow); `eyebrow` is for
 * overview screens only, and names scope ("Tuesday 14 December · 36 trucks"), never decoration.
 */
export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  eyebrow?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between", className)}>
      <div className="min-w-0">
        {eyebrow && <p className="mb-2 text-[0.9375rem] text-ink-3">{eyebrow}</p>}
        <h1 className="text-2xl leading-[1.15] font-medium tracking-[-0.01em] sm:text-[1.75rem]">{title}</h1>
        {description && <p className="mt-1 text-sm text-ink-3">{description}</p>}
      </div>
      {actions && <div className="vms-page-actions flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">{actions}</div>}
    </div>
  );
}

/** A white card with an optional header (title, description, actions). No rule under the header. */
export function Panel({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  const header = !!(title || actions);
  return (
    // A flex column: side by side in a stretched grid row, panels share one height.
    <section className={cn("vms-card flex min-w-0 flex-col", className)}>
      {header && (
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 pt-5 pb-3 sm:px-6">
          <div className="min-w-0">
            {title && <h2 className="text-lg leading-snug font-semibold tracking-[-0.005em]">{title}</h2>}
            {description && <p className="mt-0.5 text-sm text-ink-3">{description}</p>}
          </div>
          {actions}
        </header>
      )}
      {/* Padding lives in .vms-panel-body (components layer), so a bodyClassName such as "p-0" clears it at every width. */}
      <div className={cn("vms-panel-body min-h-0 flex-1", !header && "vms-panel-body-top", bodyClassName)}>{children}</div>
    </section>
  );
}

/** Nothing to show yet: a neutral icon disc, a title in the trade's words, one sentence, one action. */
export function EmptyState({ icon: Icon, title, text, action }: { icon: LucideIcon; title: string; text: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-surface-inset text-ink-3">
        <Icon className="size-6" aria-hidden />
      </span>
      <p className="mt-4 text-base font-semibold">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-ink-3">{text}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-surface-sunken motion-reduce:animate-none", className)} />;
}

/** The standard list table: scrolls sideways on small screens, a quiet header band, row rules. */
export function DataTable({ head, children, className }: { head: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className={cn("w-full text-sm", className)}>
        <thead className="bg-surface-inset text-left text-xs text-ink-3">
          <tr>{head}</tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

/** Header band classes for hand-built tables, so every table reads as one family. */
export const TABLE_HEAD = "bg-surface-inset text-left text-xs text-ink-3";
