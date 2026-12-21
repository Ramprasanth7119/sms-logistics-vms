import { cn } from "@/lib/utils";

/**
 * SMS Logistics VMS wordmark: a route mark plus the product name.
 * - default: on page backgrounds (primary-coloured mark, foreground text)
 * - sidebar: follows the sidebar's own colours, so it reads on the brand and the light sidebar
 * - inverted: on an ink panel (the sign-in page; the panel is paper in dark mode, so this follows it)
 */
export function BrandMark({ className, variant = "default", hideLabel = false }: { className?: string; variant?: "default" | "sidebar" | "inverted"; hideLabel?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2.5",
        variant === "sidebar" && "text-[var(--sb-fg-strong)]",
        variant === "inverted" && "text-primary-foreground",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-8 place-items-center rounded-[10px]",
          variant === "default" && "bg-primary text-primary-foreground",
          variant === "sidebar" && "bg-primary text-primary-foreground",
          variant === "inverted" && "bg-primary-foreground text-primary",
        )}
      >
        <svg viewBox="0 0 24 24" className="size-[1.125rem]" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
          <circle cx="6" cy="18" r="2.2" />
          <circle cx="18" cy="6" r="2.2" />
          <path d="M8 18h5.5a3.5 3.5 0 0 0 0-7h-3a3.5 3.5 0 0 1 0-7H16" />
        </svg>
      </span>
      {!hideLabel && (
        <span className="text-[1.1875rem] leading-none tracking-[-0.02em]">
          <span className="font-bold">SMS</span> <span className="font-normal opacity-75">Logistics</span>
        </span>
      )}
    </span>
  );
}
