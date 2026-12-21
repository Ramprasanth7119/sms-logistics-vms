"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/common/field";

/**
 * Centred pop-up holding a form (full screen on phones): title, scrollable body, footer with
 * Cancel / Save. Same props as SheetForm, for quick daily entries that should not open at the side.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  onSubmit,
  submitLabel = "Save",
  busy,
  error,
  children,
  className,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  onSubmit: () => void;
  submitLabel?: string;
  busy?: boolean;
  error?: string | null;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          "max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none",
          "sm:max-h-[min(92dvh,52rem)] sm:max-w-2xl sm:rounded-[28px]",
          className,
        )}
      >
        <DialogHeader className="gap-1 px-5 pt-6 pb-2 sm:px-6">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) onSubmit();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (!busy) onSubmit();
            }
          }}
        >
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-x-hidden overflow-y-auto px-5 py-4 sm:px-6">
            {error && (
              <FormError>
                {error}
              </FormError>
            )}
            {children}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 px-5 pt-2 pb-6 sm:px-6 max-sm:border-t max-sm:border-border max-sm:pt-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <span className="mr-auto hidden text-xs text-ink-3 sm:inline">Ctrl + Enter</span>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy} aria-busy={busy || undefined} className="min-w-36 max-sm:flex-1">
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              {submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
