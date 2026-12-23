"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ADVANCE_TYPE_LABELS, type AdvanceItem, type AdvanceType, type Page, type TripDetail } from "@vms/contracts";
import { summarizeTripAdvances, type TripAdvanceSummary } from "@vms/domain";
import { Banknote, CheckCheck, Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { Panel } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { useAdvanceLimits, useInvalidateAdvances } from "@/components/operations/advance-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Reasons a driver pays out of pocket while unloading. Each maps to an advance type. */
const REASONS: { label: string; type: AdvanceType }[] = [
  { label: "Unloading labour", type: "unloading" },
  { label: "Waiting / detention", type: "unloading" },
  { label: "Union / mamool charges", type: "unloading" },
  { label: "Weighbridge", type: "unloading" },
  { label: "Food", type: "food" },
  { label: "Repair", type: "maintenance" },
  { label: "Something else", type: "other" },
];

const STATUS: Record<string, string> = { requested: "Waiting for accounts", paid: "Paid", rejected: "Rejected", cancelled: "Cancelled" };

/** Every advance on this trip (loading, trip, unloading) plus a quick way to pay a driver at unloading. */
export function TripAdvances({ trip }: { trip: TripDetail }) {
  const tenant = useTenantKey();
  const can = useCan();
  const [open, setOpen] = useState(false);
  const list = useQuery({
    queryKey: [tenant, "advances", "trip", trip.id],
    queryFn: () => api<Page<AdvanceItem>>("/advances", { query: { tripId: trip.id, limit: 50 } }),
  });
  const items = list.data?.items ?? [];
  const summary = summarizeTripAdvances(items);
  const canRequest = can("advance.request") && !!trip.driver && !["cancelled", "planned"].includes(trip.status);
  return (
    <Panel title="Advances & payments" description="Money given to the driver for this trip, at loading, on the road and at unloading.">
      {list.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : list.isError && !list.data ? (
        <QueryError query={list} what="Advances" card={false} />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No advance on this trip yet.</p>
      ) : (
        <ul className="grid gap-2">
          {items.map((a) => (
            <li key={a.id} className="flex min-w-0 items-start justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="font-medium">{ADVANCE_TYPE_LABELS[a.type]} · {formatMoney(a.amount)}</p>
                <p className="truncate text-xs text-muted-foreground">{a.narration ?? a.code} · {a.requestDate}</p>
              </div>
              <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs", a.status === "paid" ? "bg-status-good/15 text-status-good" : "bg-muted text-muted-foreground")}>{STATUS[a.status] ?? a.status}</span>
            </li>
          ))}
        </ul>
      )}
      {items.length > 0 && <TripSettlement trip={trip} summary={summary} />}
      {canRequest && (
        <Button className="mt-3" size="sm" onClick={() => setOpen(true)}>
          <Plus aria-hidden /> Pay driver at unloading
        </Button>
      )}
      {open && <UnloadingPayDialog trip={trip} onClose={() => setOpen(false)} />}
    </Panel>
  );
}

/** What was given for the trip, what is accounted for, and what is still with the driver. Finance can settle the lot. */
function TripSettlement({ trip, summary }: { trip: TripDetail; summary: TripAdvanceSummary }) {
  const can = useCan();
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const invalidate = useInvalidateAdvances();
  const settle = useMutation({
    mutationFn: () => api<{ approved: number; summary: TripAdvanceSummary }>(`/trips/${trip.id}/settle-advances`, { method: "POST" }),
    onSuccess: (r) => {
      invalidate();
      void qc.invalidateQueries({ queryKey: [tenant, "advances"] });
      toast.success(`${r.approved} settlement${r.approved === 1 ? "" : "s"} approved. Balance left with the driver: ${formatMoney(r.summary.balance)}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cells: [string, string, boolean][] = [
    ["Total given", summary.given, true],
    ["Settled", summary.settled, false],
    ["Pending approval", summary.pending, false],
    ["Recovered", summary.recovered, false],
    ["Balance", summary.balance, true],
  ];
  return (
    <div className="mt-3 border-t border-border pt-3" data-testid="trip-settlement">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm sm:grid-cols-3">
        {cells.map(([k, v, strong]) => (
          <div key={k}>
            <dt className="text-[0.8125rem] text-ink-3">{k}</dt>
            <dd className={cn("num", strong && "font-semibold")}>{formatMoney(v)}</dd>
          </div>
        ))}
      </dl>
      {Number(summary.balance) > 0 && summary.pendingCount === 0 && (
        <p className="mt-2 text-sm font-medium text-status-warning" data-testid="trip-recoverable">
          {formatMoney(summary.balance)} to recover{trip.driver ? ` from ${trip.driver.name}` : " from the driver"}. It is deducted from the next advance, or recorded when the driver returns it.
        </p>
      )}
      {Number(summary.requested) > 0 && <p className="mt-2 text-xs text-muted-foreground">{formatMoney(summary.requested)} requested, not paid yet.</p>}
      {can("advance.pay") && summary.pendingCount > 0 && (
        <Button className="mt-3 print:hidden" size="sm" disabled={settle.isPending} onClick={() => settle.mutate()}>
          {settle.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCheck aria-hidden />} Settle trip
        </Button>
      )}
    </div>
  );
}

function UnloadingPayDialog({ trip, onClose }: { trip: TripDetail; onClose: () => void }) {
  const [reason, setReason] = useState(REASONS[0]!);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [key] = useState(() => `unl-${trip.id}-${Date.now()}`);
  const limits = useAdvanceLimits();
  const invalidate = useInvalidateAdvances();
  const limit = limits.data?.[reason.type];
  const m = useMutation({
    mutationFn: () =>
      api<AdvanceItem>("/advances", {
        method: "POST",
        idempotencyKey: key,
        body: {
          driverId: trip.driver!.id,
          vehicleId: trip.vehicle?.id,
          tripId: trip.id,
          type: reason.type,
          amount: Number(amount),
          narration: `Unloading at ${trip.destination.short ?? trip.destination.name}: ${reason.label}${note.trim() ? ` – ${note.trim()}` : ""}`,
        },
      }),
    onSuccess: () => {
      invalidate();
      toast.success("Sent to accounts. They will pay the driver and add the payment reference.");
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const n = Number(amount);
  const bad = !(n > 0) || (limit ? n < Number(limit.min) || n > Number(limit.max) : false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Pay driver at unloading</DialogTitle>
          <DialogDescription>
            {trip.driver?.name} · {trip.code}. Accounts get this request, pay it and add the payment reference. The driver then sends the bills, or returns what is left.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="grid gap-3">
          <div>
            <p className="mb-1.5 text-sm font-medium">What is it for?</p>
            <div className="flex flex-wrap gap-1.5">
              {REASONS.map((r) => (
                <button key={r.label} type="button" onClick={() => setReason(r)} aria-pressed={reason.label === r.label}
                  className={cn("rounded-full border px-3 py-1 text-xs", reason.label === r.label ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:bg-muted")}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <Field label="Amount (₹)" hint={limit ? `Allowed ${formatMoney(String(limit.min))} to ${formatMoney(String(limit.max))}` : undefined}>
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="numeric" autoFocus value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} placeholder="500" />}
          </Field>
          <Field label="Note (optional)">
            {(id, d) => <TextInput id={id} aria-describedby={d} value={note} onChange={(e) => setNote(e.target.value)} maxLength={150} placeholder="4 labourers, 2 hours" />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Back</Button>
            <Button type="submit" disabled={m.isPending || bad}>
              {m.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Banknote aria-hidden />} Send to accounts
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
