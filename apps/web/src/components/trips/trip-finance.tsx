"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MAX_CREDIT_DAYS, PART_PAID_DESK_HINT, TRIP_PAYMENT_LABELS, type TripBilling, type TripBillingUpdate, type TripDetail, UNBILLED_REASON_LABELS, UNBILLED_REASONS, type UnbilledReason } from "@vms/contracts";
import { Banknote, CircleCheck, CircleDollarSign, Clock, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { Panel } from "@/components/common/page";
import { TripPaymentQuestion } from "@/components/trips/payment-questions";
import { StatusPill, TONE } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";
import { formatDate, formatMoneyExact } from "@/lib/format";

const PAYMENT_STATUS = {
  unbilled: { label: "Unbilled", icon: Clock, cls: TONE.warning },
  billed: { label: "Billed", icon: Banknote, cls: TONE.info },
  billed_soon: { label: "Billed", icon: Banknote, cls: TONE.warning },
  part_paid: { label: "Partially billed", icon: CircleDollarSign, cls: TONE.info },
  part_paid_soon: { label: "Partially billed", icon: CircleDollarSign, cls: TONE.warning },
  paid: { label: "Paid", icon: CircleCheck, cls: TONE.good },
};

/** "Billed · 2 days left", "Billed · due today", "Billed · 3 days overdue", "Partially billed · 2 days left", "Unbilled", "Paid". */
export function paymentLabel(b: TripBilling): string {
  const open = b.status === "billed" || b.status === "part_paid";
  if (!open || b.daysLeft === null) return TRIP_PAYMENT_LABELS[b.status];
  const name = TRIP_PAYMENT_LABELS[b.status];
  if (b.daysLeft < 0) return `${name} · ${-b.daysLeft} day${b.daysLeft === -1 ? "" : "s"} overdue`;
  if (b.daysLeft === 0) return `${name} · due today`;
  return `${name} · ${b.daysLeft} day${b.daysLeft === 1 ? "" : "s"} left`;
}

/**
 * Why a trip is "Partially billed", in plain words: "Billed · ₹2,000 received of ₹5,000 · ₹3,000 still due by 25 Dec 2026".
 * A Trip Desk login has no amounts, so it gets "Some payment received, balance due". Null for any other status.
 */
export function paymentHint(b: TripBilling | undefined): string | null {
  if (!b || b.status !== "part_paid") return null;
  if (!b.receivedAmount || !b.billedAmount) return PART_PAID_DESK_HINT;
  const due = formatMoneyExact(String(Math.max(Number(b.billedAmount) - Number(b.receivedAmount), 0).toFixed(2)));
  return `Billed · ${formatMoneyExact(b.receivedAmount)} received of ${formatMoneyExact(b.billedAmount)} · ${due} still due${b.dueDate ? ` by ${formatDate(b.dueDate)}` : ""}`;
}

/** The payment status as a pill (trips list and trip page). Hover shows why a trip is Partially billed; `hint` prints it below. */
export function PaymentPill({ billing, className, hint = false }: { billing: TripBilling | undefined; className?: string; hint?: boolean }) {
  if (!billing) return null;
  const open = billing.status === "billed" || billing.status === "part_paid";
  const warn = open && billing.daysLeft !== null && billing.daysLeft <= 3;
  const value = warn ? `${billing.status}_soon` : billing.status;
  const why = paymentHint(billing);
  const pill = <StatusPill styles={PAYMENT_STATUS} value={value} label={paymentLabel(billing)} className={className} />;
  if (!why) return pill;
  return hint ? (
    <span className="grid gap-1">
      {pill}
      <span className="text-[0.8125rem] text-muted-foreground">{why}</span>
    </span>
  ) : (
    <span title={why}>{pill}</span>
  );
}

/** Finance section of a trip: Unbilled (with a reason), Billed (bill date, invoice no., credit days) or Paid. */
export function TripFinance({ trip }: { trip: TripDetail }) {
  const can = useCan();
  const b = trip.billing;
  const [editing, setEditing] = useState(false);
  if (!b || trip.status !== "completed") return null;
  const canEdit = can("invoice.manage") && b.source === "manual";
  return (
    <Panel title="Payment status" description="Billing and payment follow-up for this trip.">
      <div className="grid gap-2 text-sm">
        <PaymentPill billing={b} className="w-fit" hint />
        {b.status === "unbilled" && <p className="text-muted-foreground">{b.unbilledReason ? `Reason: ${b.unbilledReason === "other" ? (b.unbilledNote ?? "Other") : UNBILLED_REASON_LABELS[b.unbilledReason]}` : "No reason noted yet."}</p>}
        {b.status !== "unbilled" && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">Bill date</dt>
            <dd>{formatDate(b.billDate)}</dd>
            <dt className="text-muted-foreground">Invoice no.</dt>
            <dd>{b.invoiceNumber}</dd>
            <dt className="text-muted-foreground">Credit days</dt>
            <dd>{b.creditDays}</dd>
            <dt className="text-muted-foreground">Due date</dt>
            <dd>{formatDate(b.dueDate)}</dd>
            {b.status === "part_paid" && (
              <>
                <dt className="text-muted-foreground">Received so far</dt>
                <dd>{formatMoneyExact(b.receivedAmount ?? "0")}</dd>
                <dt className="text-muted-foreground">Balance due</dt>
                <dd>{formatMoneyExact(Math.max(Number(b.billedAmount ?? 0) - Number(b.receivedAmount ?? 0), 0).toFixed(2))}</dd>
              </>
            )}
            {b.status === "paid" && (
              <>
                <dt className="text-muted-foreground">Paid on</dt>
                <dd>{formatDate(b.paidDate)}</dd>
              </>
            )}
          </dl>
        )}
        {b.source === "invoice" && <p className="text-xs text-muted-foreground">Follows the VMS invoice {b.invoiceNumber}.</p>}
        <TripPaymentQuestion tripId={trip.id} />
        {canEdit && !editing && (
          <Button className="w-fit" size="sm" variant="outline" onClick={() => setEditing(true)}>
            Update payment status
          </Button>
        )}
        {canEdit && editing && <BillingForm trip={trip} billing={b} onDone={() => setEditing(false)} />}
      </div>
    </Panel>
  );
}

function BillingForm({ trip, billing, onDone }: { trip: TripDetail; billing: TripBilling; onDone: () => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const [status, setStatus] = useState<TripBilling["status"]>(billing.status);
  const [reason, setReason] = useState<UnbilledReason>(billing.unbilledReason ?? "pod_not_received");
  const [note, setNote] = useState(billing.unbilledNote ?? "");
  const [billDate, setBillDate] = useState(billing.billDate ?? localToday());
  const [invoiceNumber, setInvoiceNumber] = useState(billing.invoiceNumber ?? "");
  const [creditDays, setCreditDays] = useState(String(billing.creditDays ?? 0));
  const [paidDate, setPaidDate] = useState(billing.paidDate ?? localToday());
  const [received, setReceived] = useState(billing.receivedAmount ?? "");
  const body = (): TripBillingUpdate =>
    status === "unbilled"
      ? { status, unbilledReason: reason, ...(reason === "other" ? { unbilledNote: note.trim() } : {}), version: trip.version }
      : status === "part_paid"
        ? { status, billDate, invoiceNumber: invoiceNumber.trim(), creditDays: Number(creditDays), receivedAmount: received.trim(), version: trip.version }
        : status === "billed"
        ? { status, billDate, invoiceNumber: invoiceNumber.trim(), creditDays: Number(creditDays), version: trip.version }
        : { status, billDate, invoiceNumber: invoiceNumber.trim(), creditDays: Number(creditDays), paidDate, version: trip.version };
  const m = useMutation({
    mutationFn: () => api<TripBilling>(`/trips/${trip.id}/billing`, { method: "PUT", body: body(), online: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "trip", trip.id] });
      void qc.invalidateQueries({ queryKey: [tenant, "trips"] });
      toast.success("Payment status saved.");
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const credit = Number(creditDays);
  const invalid =
    (status === "unbilled" && reason === "other" && !note.trim()) ||
    (status !== "unbilled" && (!invoiceNumber.trim() || !billDate || !Number.isInteger(credit) || credit < 0 || credit > MAX_CREDIT_DAYS)) ||
    (status === "paid" && (!paidDate || paidDate < billDate)) ||
    (status === "part_paid" && (!/^\d{1,12}(\.\d{1,2})?$/.test(received.trim()) || Number(received) <= 0 || (!!trip.incomeAmount && Number(received) >= Number(trip.incomeAmount))));
  return (
    <form
      className="grid gap-3 rounded-md border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <Field label="Status">
        {(id) => (
          <NativeSelect id={id} value={status} onChange={(e) => setStatus(e.target.value as TripBilling["status"])}>
            <option value="unbilled">Unbilled</option>
            <option value="billed">Billed</option>
            <option value="part_paid">Partially billed (some money received)</option>
            <option value="paid">Paid</option>
          </NativeSelect>
        )}
      </Field>
      {status === "unbilled" && (
        <>
          <Field label="Reason">
            {(id) => (
              <NativeSelect id={id} value={reason} onChange={(e) => setReason(e.target.value as UnbilledReason)}>
                {UNBILLED_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {UNBILLED_REASON_LABELS[r]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          {reason === "other" && <Field label="Say what">{(id, d) => <TextInput id={id} aria-describedby={d} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>}
        </>
      )}
      {status !== "unbilled" && (
        <>
          <Field label="Bill date">{(id, d) => <TextInput id={id} aria-describedby={d} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />}</Field>
          <Field label="Invoice number">{(id, d) => <TextInput id={id} aria-describedby={d} value={invoiceNumber} maxLength={60} onChange={(e) => setInvoiceNumber(e.target.value)} />}</Field>
          <Field label="Credit days" hint={`0 to ${MAX_CREDIT_DAYS}`}>
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={creditDays} onChange={(e) => setCreditDays(e.target.value)}>
                {Array.from({ length: MAX_CREDIT_DAYS + 1 }, (_, i) => (
                  <option key={i} value={i}>
                    {i}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
        </>
      )}
      {status === "part_paid" && (
        <Field label="Amount received so far (₹)" hint={trip.incomeAmount ? `Trip freight is ${formatMoneyExact(trip.incomeAmount)}. If all of it is received, choose Paid.` : "Enter the trip freight first."}>
          {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} />}
        </Field>
      )}
      {status === "paid" && <Field label="Paid date">{(id, d) => <TextInput id={id} aria-describedby={d} type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />}</Field>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={m.isPending || invalid}>
          {m.isPending && <Loader2 className="animate-spin" aria-hidden />} Save
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
