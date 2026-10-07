import { cn } from "@/lib/utils";

/** VMS wordmark: a route mark in the accent colour plus the product name. */
export function BrandMark({ className, inverted = false }: { className?: string; inverted?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5 font-semibold tracking-tight", className)}>
      <span
        aria-hidden
        className={cn(
          "grid size-8 place-items-center rounded-lg",
          inverted ? "bg-white/12 ring-1 ring-white/20" : "bg-primary text-primary-foreground",
        )}
      >
        <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
          <circle cx="6" cy="18" r="2.2" />
          <circle cx="18" cy="6" r="2.2" />
          <path d="M8 18h5.5a3.5 3.5 0 0 0 0-7h-3a3.5 3.5 0 0 1 0-7H16" />
        </svg>
      </span>
      <span className={cn("text-[length:1.05rem]", inverted && "text-white")}>VMS</span>
    </span>
  );
}
