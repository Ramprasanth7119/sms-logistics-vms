import * as React from "react"

import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-24 w-full rounded-md border border-input bg-card px-4 py-3 text-[0.9375rem] text-foreground outline-none transition-[border-color] duration-[120ms] placeholder:text-subtle hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-ink-4 aria-invalid:border-status-critical",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
