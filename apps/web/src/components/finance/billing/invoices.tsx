"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { InvoiceDetail, InvoiceItem } from "@vms/contracts";
import { FileText, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { FilterChips, StatusPill } from "@/components/common/status";
import { INVOICE_STATUS, localDay, ReasonDialog, ShowMore, useCursorList, useInvalidateFinance, useLoadAll } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useBranches, useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/format";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { ClientSelect } from "@/components/common/client-select";
import { QueryError } from "@/components/common/query-error";
import { fieldErrors, INVOICE_VIEWS, MAX_LINES, Overdue } from "@/components/finance/billing/shared";
import { PaymentDialog } from "@/components/finance/billing/payments";

export function NewInvoiceDialog({ onClose }: { onClose: () => void }) {
  const tenant = useTenantKey();
  const router = useRouter();
  const invalidate = useInvalidateFinance(INVOICE_VIEWS);
  const branches = useBranches();
  const [customerId, setCustomerId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(localDay());
  const [gstRate, setGstRate] = useState("12");
  // Until the user ticks or clears something, every unbilled trip of the customer (up to the invoice limit) is ticked.
  const [manual, setPicked] = useState<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trips = useQuery({
    queryKey: [tenant, "finance", "unbilled", customerId],
    queryFn: () => api<{ id: string; code: string; completedAt: string | null; incomeAmount: string | null; lrNumber: string | null }[]>(`/finance/customers/${customerId}/unbilled-trips`),
    enabled: !!customerId,
  });
  const picked = manual ?? new Set((trips.data ?? []).slice(0, MAX_LINES).map((t) => t.id));
  const total = (trips.data ?? []).filter((t) => picked.has(t.id)).reduce((s, t) => s + Number(t.incomeAmount ?? 0), 0);
  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: () => api<InvoiceDetail>("/finance/invoices", { method: "POST", body: { customerId, branchId: branchId || null, invoiceDate, gstRate, tripIds: [...picked] }, idempotencyKey: attempt.get() }),
    onSuccess: (inv) => {
      attempt.settle();
      invalidate();
      toast.success("Draft invoice created");
      router.push(`/billing/invoice?id=${inv.id}`);
    },
    onError: (err) => {
      attempt.settle(err);
      setError(Object.values(fieldErrors(err))[0] ?? errorMessage(err));
    },
  });
  const withGstin = (branches.data ?? []).filter((b) => b.gstin);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New invoice</DialogTitle>
          <DialogDescription>Bill completed trips. GST is CGST + SGST when the branch and the customer are in the same state, otherwise IGST.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Customer">
            {(id) => (
              <ClientSelect external
                id={id}
                value={customerId}
                emptyLabel="Choose…"
                onChange={(v) => {
                  setCustomerId(v);
                  setPicked(null);
                }}
              />
            )}
          </Field>
          <Field label="Billing branch" hint="Its GSTIN is printed as the supplier's">
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">Head office (default)</option>
                {withGstin.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · {b.gstin}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Invoice date">{(id) => <TextInput id={id} type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />}</Field>
          <Field label="GST rate" hint="Goods transport (SAC 9965): 12% with input credit, 5% without">
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={gstRate} onChange={(e) => setGstRate(e.target.value)}>
                {["0", "5", "12", "18"].map((r) => (
                  <option key={r} value={r}>
                    {r}%
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
        </div>
        {customerId && (
          <div className="mt-1 rounded-[20px] bg-surface-inset">
            <div className="flex items-center justify-between px-4 pt-3 pb-2 text-sm">
              <span className="font-medium">Completed trips not yet billed</span>
              {!!trips.data?.length && (
                <button type="button" className="text-sm font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={() => setPicked(picked.size ? new Set() : new Set(trips.data!.slice(0, MAX_LINES).map((t) => t.id)))}>
                  {picked.size ? "Clear" : trips.data.length > MAX_LINES ? `Select oldest ${MAX_LINES}` : "Select all"}
                </button>
              )}
            </div>
            <ul className="max-h-64 divide-y divide-border overflow-auto text-sm" data-testid="unbilled-trips">
              {trips.isLoading && <li className="px-4 py-3 text-ink-3">Loading…</li>}
              {trips.data?.length === 0 && <li className="px-4 py-3 text-ink-3">Every completed trip of this customer is billed.</li>}
              {trips.data?.map((t) => (
                <li key={t.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-4 py-2 hover:bg-surface-sunken">
                    <input
                      type="checkbox"
                      checked={picked.has(t.id)}
                      disabled={!picked.has(t.id) && picked.size >= MAX_LINES}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(t.id);
                        else next.delete(t.id);
                        setPicked(next);
                      }}
                    />
                    <span className="flex-1">
                      {t.code}
                      <span className="block text-xs text-ink-3">
                        {t.completedAt ? formatDate(localDay(new Date(t.completedAt))) : ""}
                        {t.lrNumber && ` · LR ${t.lrNumber}`}
                      </span>
                    </span>
                    <span className="num">{formatMoney(t.incomeAmount)}</span>
                  </label>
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
          <span className="mr-auto self-center text-sm text-ink-3">
            {picked.size} trips · {formatMoney(String(total))} + GST
          </span>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={!picked.size || picked.size > MAX_LINES || save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Create draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Invoices() {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateFinance(INVOICE_VIEWS);
  const [status, setStatus] = useState<"outstanding" | "overdue" | "draft" | "paid" | "cancelled" | "all">("outstanding");
  const [cancelling, setCancelling] = useState<InvoiceItem | null>(null);
  const [paying, setPaying] = useState<InvoiceItem | null>(null);
  const [customerId, setCustomerId] = useState("");
  const apiStatus = status === "all" ? undefined : status === "overdue" ? "outstanding" : status;
  const { list, items: loaded } = useCursorList<InvoiceItem>([tenant, "finance", "invoices", apiStatus, customerId], "/finance/invoices", { status: apiStatus, customerId: customerId || undefined });
  // "Overdue" is the unpaid invoices past their due date: all pages are loaded so none is missed.
  useLoadAll(list, status === "overdue");
  const items = status === "overdue" ? loaded.filter((i) => i.overdueDays > 0) : loaded;
  const issue = useMutation({
    mutationFn: (i: InvoiceItem) => api<InvoiceDetail>(`/finance/invoices/${i.id}/issue`, { method: "POST", body: { version: i.version } }),
    onSuccess: (i) => {
      invalidate();
      toast.success(`Invoice ${i.number} issued`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Panel
      title="Invoices"
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <ExportExcelButton path="/finance/invoices/export" name="invoices" permission="finance.read" size="sm" query={{ status: apiStatus, customerId: customerId || undefined }} />
          <ClientSelect external aria-label="Client" value={customerId} onChange={setCustomerId} className="w-44 rounded-full" />
          <FilterChips
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "outstanding", label: "Unpaid" },
            { value: "overdue", label: "Overdue" },
            { value: "draft", label: "Drafts" },
            { value: "paid", label: "Paid" },
            { value: "cancelled", label: "Cancelled" },
            { value: "all", label: "All" },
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
      ) : status === "overdue" && list.hasNextPage && !list.isFetchNextPageError ? (
        <Skeleton className="m-5 h-40" />
      ) : !items.length ? (
        <EmptyState icon={FileText} title="No invoices" text={customerId ? "Nothing here for this client. Try another status or client." : status === "outstanding" ? "Every issued invoice is paid." : status === "overdue" ? "No unpaid invoice is past its due date." : "No invoices match."} />
      ) : (
        <ul className="divide-y divide-border" data-testid="invoices">
          {items.map((i) => (
            <li key={i.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  <Link href={`/billing/invoice?id=${i.id}`} className="hover:underline">
                    {i.number ?? "Draft invoice"}
                  </Link>{" "}
                  · {i.customer.name} · <span className="num">{formatMoney(i.total)}</span>
                </p>
                <p className="text-xs text-ink-3">
                  {formatDate(i.invoiceDate)} · due {formatDate(i.dueDate)} · {i.taxType === "intra" ? "CGST + SGST" : "IGST"}
                  {Number(i.paid) > 0 && i.status !== "paid" && ` · balance ${formatMoney(i.balance)}`}
                  {i.status !== "paid" && i.status !== "cancelled" && i.status !== "draft" && <Overdue days={i.overdueDays} />}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <StatusPill styles={INVOICE_STATUS} value={i.status} />
                {i.status === "draft" && can("invoice.manage") && (
                  <Button size="sm" onClick={() => issue.mutate(i)} disabled={issue.isPending}>
                    Issue
                  </Button>
                )}
                {(i.status === "issued" || i.status === "partially_paid") && can("payment.manage") && (
                  <Button size="sm" variant="outline" onClick={() => setPaying(i)}>
                    Record payment
                  </Button>
                )}
                {(i.status === "draft" || i.status === "issued") && Number(i.paid) === 0 && can("invoice.manage") && (
                  <Button size="sm" variant="ghost" onClick={() => setCancelling(i)}>
                    Cancel
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {(status !== "overdue" || list.isFetchNextPageError) && <ShowMore list={list} />}
      {paying && <PaymentDialog prefill={{ customerId: paying.customer.id, invoiceId: paying.id, balance: paying.balance }} onClose={() => setPaying(null)} />}
      {cancelling && (
        <ReasonDialog
          title={`Cancel ${cancelling.number ?? "draft invoice"}`}
          description="The invoice stays on record as cancelled and its trips can be billed again."
          confirm="Cancel invoice"
          placeholder="Wrong rate"
          onConfirm={async (reason) => {
            await api(`/finance/invoices/${cancelling.id}/cancel`, { method: "POST", body: { reason, version: cancelling.version } });
            invalidate();
            toast.success("Invoice cancelled");
          }}
          onClose={() => setCancelling(null)}
        />
      )}
    </Panel>
  );
}

// ── bills ──
