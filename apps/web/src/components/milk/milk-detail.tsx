"use client";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

/** A record opened from a list, in a side panel. */
export function MilkDetail({ open, onClose, title, description, children }: { open: boolean; onClose: () => void; title: React.ReactNode; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Sheet open={open} onOpenChange={(o: boolean) => !o && onClose()}>
      <SheetContent className="w-full! max-w-full! sm:max-w-xl!">
        <SheetHeader className="pr-16">
          <SheetTitle>{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <div className="grid content-start gap-4 overflow-y-auto px-6 pb-6">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

/** Label and value rows in an inset box. */
export function Facts({ title, rows }: { title: string; rows: [string, React.ReactNode][] }) {
  return (
    <section>
      <h3 className="mb-1.5 text-xs font-semibold text-ink-2">{title}</h3>
      <dl className="divide-y divide-border rounded-xl bg-surface-inset px-4">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3 py-2 text-[0.8125rem]">
            <dt className="text-ink-3">{k}</dt>
            <dd className="num text-right font-medium">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The name in a list row that opens the record. */
export function RowButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-haspopup="dialog" className="text-left font-semibold underline underline-offset-2">
      {children}
    </button>
  );
}

/** Long lists show a first batch and grow on request. */
export function More({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (total <= shown) return null;
  return (
    <div className="border-t border-border px-5 py-2 text-center">
      <Button size="xs" variant="ghost" onClick={onMore}>
        Show more ({total - shown} left)
      </Button>
    </div>
  );
}
