"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type ComplianceCalendar,
  type ComplianceSettings,
  DOCUMENT_TYPE_LABELS,
} from "@vms/contracts";
import { BellRing } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { Panel, Skeleton } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Sequential scale (one hue, light → dark) for documents expiring on a day. */
const STEPS = [
  "bg-muted",
  "bg-[color-mix(in_oklab,var(--series-1)_25%,var(--card))]",
  "bg-[color-mix(in_oklab,var(--series-1)_50%,var(--card))]",
  "bg-[color-mix(in_oklab,var(--series-1)_75%,var(--card))]",
  "bg-[var(--series-1)]",
];
const step = (n: number) =>
  n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4;

function ReminderDialog({ onClose }: { onClose: () => void }) {
  const tenant = useTenantKey();
  const q = useQuery({
    queryKey: [tenant, "compliance", "settings"],
    queryFn: () => api<ComplianceSettings>("/compliance/settings"),
  });
  const [text, setText] = useState<string | null>(null);
  const value = text ?? q.data?.reminderDays.join(", ") ?? "";
  const m = useMutation({
    mutationFn: () =>
      api<ComplianceSettings>("/compliance/settings", {
        method: "PUT",
        body: {
          reminderDays: value
            .split(/[,\s]+/)
            .filter(Boolean)
            .map(Number),
        },
      }),
    onSuccess: (r) => {
      toast.success(`Reminders at ${r.reminderDays.join(", ")} days`);
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Expiry reminders</DialogTitle>
          <DialogDescription>
            Days before expiry at which an alert goes out (0 = on the expiry
            day). Who is told and how is set in Alert settings.
          </DialogDescription>
        </DialogHeader>
        <Field label="Remind at (days)" hint="e.g. 30, 15, 7, 1, 0">
          {(id, d) => (
            <TextInput
              id={id}
              aria-describedby={d}
              value={value}
              onChange={(e) => setText(e.target.value)}
            />
          )}
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => m.mutate()}
            disabled={m.isPending || !/\d/.test(value)}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Expiry heatmap for the coming months, the next expiries and missing documents. */
export function ComplianceCalendarPanel() {
  const tenant = useTenantKey();
  const can = useCan();
  const [reminders, setReminders] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [tenant, "compliance", "calendar"],
    queryFn: () =>
      api<ComplianceCalendar>("/compliance/calendar", { query: { days: 120 } }),
  });
  const c = q.data;
  if (!c) return <Skeleton className="mb-4 h-56 rounded-[var(--radius)]" />;
  // Columns are weeks (Monday first), rows weekdays.
  const first = new Date(`${c.from}T00:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  const cells = [...Array(offset).fill(null), ...c.days];
  const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, i) =>
    cells.slice(i * 7, i * 7 + 7),
  );
  const upcoming = c.items
    .filter((i) => i.daysLeft >= 0 && (picked ? i.expiresOn === picked : true))
    .slice(0, picked ? 50 : 8);
  const owner = (i: ComplianceCalendar["items"][number]) =>
    i.ownerType === "vehicle" ? formatRegistration(i.ownerName) : i.ownerName;
  const href = (t: string, id: string) =>
    t === "vehicle"
      ? `/vehicles/view?id=${id}&tab=documents`
      : t === "driver"
        ? `/drivers/view?id=${id}`
        : `/vendors/view?id=${id}`;
  return (
    <Panel
      className="mb-3"
      title="Expiry calendar"
      description={`Next 120 days. ${c.expired} already expired; ${c.missing.length} required documents missing.`}
      actions={
        can("tenant.settings.update") ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setReminders(true)}
          >
            <BellRing aria-hidden /> Reminders
          </Button>
        ) : undefined
      }
    >
      <div className="grid gap-6 xl:grid-cols-[auto_minmax(0,1fr)]">
        <div>
          <div
            className="flex gap-[3px] overflow-x-auto pb-1"
            role="grid"
            aria-label="Documents expiring per day"
            data-testid="expiry-heatmap"
          >
            {weeks.map((w, i) => (
              <div key={i} className="grid grid-rows-7 gap-[3px]" role="row">
                {w.map((d, j) =>
                  d ? (
                    <button
                      key={d.date}
                      type="button"
                      role="gridcell"
                      title={`${formatDate(d.date)}: ${d.count} expiring`}
                      aria-label={`${formatDate(d.date)}: ${d.count} documents expiring`}
                      onClick={() =>
                        setPicked(
                          picked === d.date || d.count === 0 ? null : d.date,
                        )
                      }
                      className={cn(
                        "size-3.5 rounded-[3px] ring-offset-1",
                        STEPS[step(d.count)],
                        picked === d.date && "ring-2 ring-primary",
                      )}
                    />
                  ) : (
                    <span key={`e${j}`} className="size-3.5" />
                  ),
                )}
              </div>
            ))}
          </div>
          <div
            className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"
            aria-hidden
          >
            Fewer
            {STEPS.map((s, i) => (
              <span key={i} className={cn("size-3 rounded-[3px]", s)} />
            ))}
            More
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {picked ? `Expiring ${formatDate(picked)}` : "Next to expire"}
            </p>
            <ul
              className="divide-y divide-border text-sm"
              data-testid="next-expiries"
            >
              {upcoming.map((i) => (
                <li key={i.id} className="flex justify-between gap-2 py-1.5">
                  <Link
                    href={href(i.ownerType, i.ownerId)}
                    className="min-w-0 truncate hover:underline"
                  >
                    {owner(i)} · {DOCUMENT_TYPE_LABELS[i.docType] ?? i.docType}
                  </Link>
                  <span
                    className={cn(
                      "shrink-0 tabular-nums",
                      i.daysLeft <= 7
                        ? "text-status-warning"
                        : "text-muted-foreground",
                    )}
                  >
                    {i.daysLeft === 0 ? "today" : `${i.daysLeft} d`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Missing
            </p>
            <ul className="divide-y divide-border text-sm">
              {c.missing.slice(0, 8).map((m) => (
                <li
                  key={`${m.ownerId}${m.docType}`}
                  className="flex justify-between gap-2 py-1.5"
                >
                  <Link
                    href={href(m.ownerType, m.ownerId)}
                    className="truncate hover:underline"
                  >
                    {formatRegistration(m.ownerName)}
                  </Link>
                  <span className="shrink-0 text-status-critical">
                    {DOCUMENT_TYPE_LABELS[m.docType] ?? m.docType}
                  </span>
                </li>
              ))}
              {c.missing.length > 8 && (
                <li className="py-1.5 text-xs text-muted-foreground">
                  and {c.missing.length - 8} more
                </li>
              )}
              {!c.missing.length && (
                <li className="py-1.5 text-muted-foreground">
                  Nothing missing.
                </li>
              )}
            </ul>
          </div>
        </div>
      </div>
      {reminders && <ReminderDialog onClose={() => setReminders(false)} />}
    </Panel>
  );
}
