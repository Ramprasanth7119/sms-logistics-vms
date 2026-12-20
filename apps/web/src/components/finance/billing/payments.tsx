"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { type BillItem, type InvoiceItem, type Page, PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentItem } from "@vms/contracts";
import { ArrowDownLeft, ArrowUpRight, Banknote, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { FilterChips, Segmented } from "@/components/common/status";
import { localDay, ShowMore, useCursorList, useInvalidateFinance } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatDate, formatMoney } from "@/lib/format";
import { orNull } from "@/lib/forms";
import { cn } from "@/lib/utils";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { QueryError } from "@/components/common/query-error";
import { ClientSelect } from "@/components/common/client-select";
import { INVOICE_VIEWS, useParties } from "@/components/finance/billing/shared";

const paise = (x: string | number) => Math.round((Number(x) || 0) * 100);

/** Money received or paid. `prefill` opens it for one unpaid invoice: customer, invoice and full balance filled in. */
export function PaymentDialog({ onClose, prefill }: { onClose: () => void; prefill?: { customerId: string; invoiceId: string; balance: string } }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateFinance(INVOICE_VIEWS);
  const [direction, setDirection] = useState<"received" | "paid">("received");
  const customers = useParties("customers");
  const suppliers = useParties("suppliers");
  const [partyId, setPartyId] = useState(prefill?.customerId ?? "");
  const [v, setV] = useState({ amount: prefill?.balance ?? "", paymentDate: localDay(), mode: "bank_transfer", reference: "" });
  // Set once a split is typed by hand; until then the split follows the amount, the party and the open documents.
  const [manual, setManual] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = useQuery({
    queryKey: [tenant, "finance", "open-docs", direction, partyId],
    queryFn: async () =>
      direction === "received"
        ? (await api<Page<InvoiceItem>>("/finance/invoices", { query: { customerId: partyId, status: "outstanding", limit: 100 } })).items.map((i) => ({ id: i.id, label: i.number ?? "Draft", date: i.invoiceDate, balance: i.balance }))
        : (await api<Page<BillItem>>("/finance/bills", { query: { supplierId: partyId, status: "outstanding", limit: 100 } })).items.map((b) => ({ id: b.id, label: b.billNumber, date: b.billDate, balance: b.balance })),
    enabled: !!partyId,
  });
  /** Oldest first; the invoice the dialog was opened for goes first. */
  const docs = useMemo(
    () => [...(open.data ?? [])].sort((a, b) => Number(b.id === prefill?.invoiceId) - Number(a.id === prefill?.invoiceId) || a.date.localeCompare(b.date)),
    [open.data, prefill?.invoiceId],
  );
  const amountPaise = paise(v.amount);
  const auto = useMemo(() => {
    let left = amountPaise;
    const next: Record<string, string> = {};
    for (const d of docs) {
      if (left <= 0) break;
      const take = Math.min(left, paise(d.balance));
      next[d.id] = (take / 100).toFixed(2);
      left -= take;
    }
    return next;
  }, [docs, amountPaise]);
  const apply = manual ?? auto;
  const appliedPaise = Object.values(apply).reduce((sum, x) => sum + paise(x), 0);
  const applied = appliedPaise / 100;
  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: () =>
      api<PaymentItem>("/finance/payments", {
        method: "POST",
        body: {
          direction,
          ...(direction === "received" ? { customerId: partyId } : { supplierId: partyId }),
          paymentDate: v.paymentDate,
          amount: Number(v.amount).toFixed(2),
          mode: v.mode,
          reference: orNull(v.reference),
          allocations: Object.entries(apply)
            .filter(([, a]) => Number(a) > 0)
            .map(([id, a]) => ({ [direction === "received" ? "invoiceId" : "billId"]: id, amount: Number(a).toFixed(2) })),
        },
        idempotencyKey: attempt.get(),
      }),
    onSuccess: () => {
      attempt.settle();
      invalidate();
      toast.success(direction === "received" ? "Receipt recorded" : "Payment recorded");
      onClose();
    },
    onError: (err) => {
      attempt.settle(err);
      setError(errorMessage(err));
    },
  });
  const parties = direction === "received" ? customers.data : suppliers.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Record payment</DialogTitle>
          <DialogDescription>Money received from a customer or paid to a supplier, applied to open invoices or bills. Anything left over stays as an advance.</DialogDescription>
        </DialogHeader>
        <Segmented
          label="Direction"
          className="grid grid-cols-2 [&>button]:justify-center"
          value={direction}
          onChange={(k) => {
            setDirection(k);
            setPartyId(k === "received" ? (prefill?.customerId ?? "") : "");
            setManual(null);
          }}
          options={[
            { value: "received", label: "Received from customer" },
            { value: "paid", label: "Paid to supplier" },
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={direction === "received" ? "Customer" : "Supplier"}>
            {(id) => (
              <NativeSelect
                id={id}
                value={partyId}
                onChange={(e) => {
                  setPartyId(e.target.value);
                  setManual(null);
                }}
              >
                <option value="">Choose…</option>
                {(parties ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Amount (₹)">
            {(id) => (
              <TextInput
                id={id}
                inputMode="decimal"
                value={v.amount}
                onChange={(e) => {
                  setV((x) => ({ ...x, amount: e.target.value }));
                  setManual(null);
                }}
              />
            )}
          </Field>
          <Field label="Date">{(id) => <TextInput id={id} type="date" value={v.paymentDate} max={localDay()} onChange={(e) => setV((x) => ({ ...x, paymentDate: e.target.value }))} />}</Field>
          <Field label="Mode">
            {(id) => (
              <NativeSelect id={id} value={v.mode} onChange={(e) => setV((x) => ({ ...x, mode: e.target.value }))}>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Reference" className="sm:col-span-2">
            {(id) => <TextInput id={id} value={v.reference} onChange={(e) => setV((x) => ({ ...x, reference: e.target.value }))} placeholder="UTR / cheque number" />}
          </Field>
        </div>
        {partyId && (
          <div className="rounded-[20px] bg-surface-inset">
            <p className="px-4 pt-3 pb-2 text-sm font-medium">Apply to {direction === "received" ? "invoices" : "bills"} (oldest first)</p>
            <ul className="max-h-56 divide-y divide-border overflow-auto text-sm">
              {docs.length === 0 && <li className="px-4 py-3 text-ink-3">Nothing is open. The payment is kept as an advance.</li>}
              {docs.map((d) => (
                <li key={d.id} className="flex items-center gap-3 px-4 py-2">
                  <span className="flex-1">
                    {d.label}
                    <span className="block text-xs text-ink-3">
                      {formatDate(d.date)} · balance {formatMoney(d.balance)}
                    </span>
                  </span>
                  <TextInput aria-label={`Apply to ${d.label}`} inputMode="decimal" className="num w-28 text-right" value={apply[d.id] ?? ""} onChange={(e) => setManual({ ...apply, [d.id]: e.target.value })} />
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <p className="text-sm text-status-critical" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <span className={cn("mr-auto self-center text-sm text-ink-3", appliedPaise > amountPaise && "text-status-critical")}>
            Applied {formatMoney(applied.toFixed(2))}
            {amountPaise > appliedPaise && ` · advance ${formatMoney(((amountPaise - appliedPaise) / 100).toFixed(2))}`}
          </span>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={!partyId || !(amountPaise > 0) || appliedPaise > amountPaise || save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Payments() {
  const tenant = useTenantKey();
  const [direction, setDirection] = useState<"all" | "received" | "paid">("all");
  const [customerId, setCustomerId] = useState("");
  const { list, items } = useCursorList<PaymentItem>([tenant, "finance", "payments", direction, customerId], "/finance/payments", {
    direction: direction === "all" ? undefined : direction,
    customerId: customerId || undefined,
  });
  // A client only pays us: choosing one leaves "Paid" (to suppliers), and "Paid" clears the client.
  const chooseClient = (id: string) => {
    setCustomerId(id);
    if (id && direction === "paid") setDirection("received");
  };
  const chooseDirection = (d: typeof direction) => {
    setDirection(d);
    if (d === "paid") setCustomerId("");
  };
  return (
    <Panel
      title="Payments"
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <ClientSelect external aria-label="Client" value={customerId} onChange={chooseClient} className="w-44 rounded-full" />
          <FilterChips
            label="Direction"
            value={direction}
            onChange={chooseDirection}
            options={[
              { value: "all", label: "All" },
              { value: "received", label: "Received" },
              { value: "paid", label: "Paid" },
            ]}
          />
        </span>
      }
      bodyClassName="p-0"
    >
      {list.isError && !list.data ? (
        <QueryError query={list} what="Records" card={false} />
      ) : list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !items.length ? (
        <EmptyState icon={Banknote} title="No payments" text={customerId ? "No payment received from this client." : "Receipts and supplier payments appear here."} />
      ) : (
        <ul className="divide-y divide-border" data-testid="payments">
          {items.map((p) => (
            <li key={p.id} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <div className="min-w-0 text-sm">
                <p className="flex items-center gap-1.5 font-medium">
                  {p.direction === "received" ? <ArrowDownLeft className="size-4 text-status-good" aria-label="Received" /> : <ArrowUpRight className="size-4 text-ink-3" aria-label="Paid" />}
                  {p.party.name} · <span className="num">{formatMoney(p.amount)}</span>
                </p>
                <p className="text-xs text-ink-3">
                  {formatDate(p.paymentDate)} · {PAYMENT_METHOD_LABELS[p.mode]}
                  {p.reference && ` · ${p.reference}`}
                  {p.allocations.length > 0 && ` · for ${p.allocations.map((a) => a.number).join(", ")}`}
                  {Number(p.unallocated) > 0 && ` · advance ${formatMoney(p.unallocated)}`}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ShowMore list={list} />
    </Panel>
  );
}

// ── GST and ageing ──
