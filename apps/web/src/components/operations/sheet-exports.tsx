"use client";

import { useMutation } from "@tanstack/react-query";
import { FileSpreadsheet, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { downloadFile, errorMessage } from "@/lib/api/client";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";

/**
 * The client's own Excel layouts, filled from the system: the Today Booking sheet (with km,
 * charges and margin filled in), the Indent sheet and the AppSheet Advance book.
 */
const SHEETS = [
  { key: "booking", label: "Today Booking", hint: "All 59 columns, with charges and margin", permission: "trip.read" },
  { key: "indent", label: "Indent sheet", hint: "MRF loads, placed / pending", permission: "trip.read" },
  { key: "advances", label: "Advance book", hint: "As on the AppSheet, with UTR and bank", permission: "advance.read" },
] as const;

export function SheetExports() {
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
    <section className="vms-card mb-3 p-4 print:hidden" aria-label="Excel in your sheet formats">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="min-w-0 lg:mr-auto">
          <h2 className="flex items-center gap-1.5 text-[0.95rem] font-semibold">
            <FileSpreadsheet className="size-4 text-status-good" aria-hidden /> Excel in your sheet formats
          </h2>
          <p className="text-xs text-muted-foreground">Same columns as the sheets you keep today, filled from the system.</p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:w-80">
          <Field label="From">{(id) => <TextInput id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="To">{(id) => <TextInput id={id} type="date" value={to} min={from} max={localToday()} onChange={(e) => setTo(e.target.value)} />}</Field>
        </div>
        <div className="flex flex-wrap gap-2">
          {sheets.map((s) => (
            <Button key={s.key} variant="outline" title={s.hint} disabled={download.isPending || !from || !to} onClick={() => download.mutate(s.key)}>
              {download.isPending && download.variables === s.key ? <Loader2 className="animate-spin" aria-hidden /> : <FileSpreadsheet aria-hidden />}
              {s.label}
            </Button>
          ))}
        </div>
      </div>
    </section>
  );
}
