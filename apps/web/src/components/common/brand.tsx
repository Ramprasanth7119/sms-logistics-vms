import { cn } from "@/lib/utils";

/**
 * SMS Logistics VMS wordmark: a route mark plus the product name.
 * - default: on page backgrounds (primary-coloured mark, foreground text)
 * - sidebar: follows the sidebar's own colours, so it reads on the brand and the light sidebar
 * - inverted: on dark brand panels (sign-in page)
 */
export function BrandMark({ className, variant = "default", hideLabel = false }: { className?: string; variant?: "default" | "sidebar" | "inverted"; hideLabel?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2.5 font-semibold tracking-tight",
        variant === "sidebar" && "text-[var(--sb-fg-strong)]",
        variant === "inverted" && "text-white",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-8 place-items-center rounded-lg",
          variant === "default" && "bg-primary text-primary-foreground",
          variant === "sidebar" && "bg-[var(--sidebar-active)] text-white",
          variant === "inverted" && "bg-white/12 ring-1 ring-white/20",
        )}
      >
        <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
          <circle cx="6" cy="18" r="2.2" />
          <circle cx="18" cy="6" r="2.2" />
          <path d="M8 18h5.5a3.5 3.5 0 0 0 0-7h-3a3.5 3.5 0 0 1 0-7H16" />
        </svg>
      </span>
      {!hideLabel && (
        <span className="grid leading-none">
          <span className="text-[1.05rem]">SMS Logistics</span>
          <span className="mt-0.5 text-[0.62rem] font-medium uppercase tracking-[0.14em] opacity-70">Vehicle Management</span>
        </span>
      )}
    </span>
  );
}
