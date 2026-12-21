"use client";

import { useMutation } from "@tanstack/react-query";
import { ChevronDown, FileSpreadsheet, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { downloadFile, errorMessage } from "@/lib/api/client";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";

/**
 * The client's own Excel layouts, filled from the system: the Today Booking sheet (with km,
 * charges and margin filled in), the Indent sheet and the AppSheet Advance book.
 */
const SHEETS = [
  { key: "booking", label: "Today Booking", hint: "All 59 columns, with charges and margin", permission: "report.export" },
  { key: "indent", label: "Indent sheet", hint: "MRF loads, placed / pending", permission: "report.export" },
  { key: "advances", label: "Advance book", hint: "As on the AppSheet, with UTR and bank", permission: "advance.read" },
] as const;

/**
 * One header button: the dates and the three sheets open under it, so the reports page starts with
 * the reports.
 */
export function SheetExportsMenu() {
  const can = useCan();
  const [from, setFrom] = useState(`${localToday().slice(0, 8)}01`);
  const [to, setTo] = useState(localToday());
  const download = useMutation({
    mutationFn: (key: string) => downloadFile(`/exports/${key}`, { from, to }, `${key}.xlsx`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const sheets = SHEETS.filter((s) => can(s.permission));
  if (!sheets.length) return null;
  return (
    <Popover>
      <PopoverTrigger render={<button type="button" className={buttonVariants({ variant: "outline" })} />}>
        <FileSpreadsheet aria-hidden /> Excel sheets <ChevronDown aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(92vw,23.75rem)] gap-4 p-5">
        <div>
          <h2 className="text-[0.9375rem] font-semibold">Excel in your sheet formats</h2>
          <p className="text-xs text-muted-foreground">Same columns as the sheets you keep today, filled from the system.</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="From">{(id) => <TextInput id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="To">{(id) => <TextInput id={id} type="date" value={to} min={from} max={localToday()} onChange={(e) => setTo(e.target.value)} />}</Field>
        </div>
        <ul className="grid gap-1.5">
          {sheets.map((s) => (
            <li key={s.key}>
              <button
                type="button"
                className="flex w-full items-center gap-3 rounded-2xl bg-surface-inset px-3.5 py-2.5 text-left transition-colors hover:bg-muted disabled:opacity-50"
                disabled={download.isPending || !from || !to}
                onClick={() => download.mutate(s.key)}
              >
                {download.isPending && download.variables === s.key ? <Loader2 className="size-[1.125rem] animate-spin text-ink-3" aria-hidden /> : <FileSpreadsheet className="size-[1.125rem] text-ink-3" aria-hidden />}
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{s.label}</span>
                  <span className="block text-xs text-muted-foreground">{s.hint}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
