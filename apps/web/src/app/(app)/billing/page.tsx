"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { type BillItem, type FinanceSummary, type InvoiceDetail, type InvoiceItem, type Page, PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentItem, type VehicleListItem } from "@vms/contracts";
import { ArrowDownLeft, ArrowUpRight, Banknote, FileText, Landmark, Loader2, Plus, Receipt, Scale } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { toast } from "sonner";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { FilterChips, StatusPill } from "@/components/common/status";
import { BILL_STATUS, compactMoney, INVOICE_STATUS, localDay, ReasonDialog, useCategories, useInvalidateFinance } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useBranches, useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney, formatRegistration } from "@/lib/format";
import { orNull } from "@/lib/forms";
import { cn } from "@/lib/utils";

type Tab = "invoices" | "bills" | "payments" | "gst";
/** Lines per invoice (the API limit). */
const MAX_LINES = 200;
type Party = { id: string; name: string; gstin?: string | null };

function useParties(kind: "customers" | "suppliers") {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, kind, "options"], queryFn: async () => (await api<Page<Party>>(`/${kind}`, { query: { limit: 200 } })).items, staleTime: 5 * 60_000 });
}

function Overdue({ days }: { days: number }) {
  if (days <= 0) return null;
  return <span className="text-xs font-medium text-status-critical"> · {days} days overdue</span>;
}

function fieldErrors(err: unknown): Record<string, string> {
  return (err as { fieldErrors?: () => Record<string, string> }).fieldErrors?.() ?? {};
}

// ── invoices ──

function NewInvoiceDialog({ onClose }: { onClose: () => void }) {
  const tenant = useTenantKey();
  const router = useRouter();
  const invalidate = useInvalidateFinance();
  const customers = useParties("customers");
  const branches = useBranches();
  const [customerId, setCustomerId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(localDay());
  const [gstRate, setGstRate] = useState("12");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const trips = useQuery({
    queryKey: [tenant, "finance", "unbilled", customerId],
    queryFn: () => api<{ id: string; code: string; completedAt: string | null; incomeAmount: string | null; lrNumber: string | null }[]>(`/finance/customers/${customerId}/unbilled-trips`),
    enabled: !!customerId,
  });
  const total = (trips.data ?? []).filter((t) => picked.has(t.id)).reduce((s, t) => s + Number(t.incomeAmount ?? 0), 0);
  const save = useMutation({
    mutationFn: () => api<InvoiceDetail>("/finance/invoices", { method: "POST", body: { customerId, branchId: branchId || null, invoiceDate, gstRate, tripIds: [...picked] }, idempotencyKey: crypto.randomUUID() }),
    onSuccess: (inv) => {
      invalidate();
      toast.success("Draft invoice created");
      router.push(`/billing/invoice?id=${inv.id}`);
    },
    onError: (err) => setError(Object.values(fieldErrors(err))[0] ?? errorMessage(err)),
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
              <NativeSelect
                id={id}
                value={customerId}
                onChange={(e) => {
                  setCustomerId(e.target.value);
                  setPicked(new Set());
                }}
              >
                <option value="">Choose…</option>
                {(customers.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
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
          <div className="mt-1 rounded-lg border border-border">
            <div className="flex items-center justify-between border-b border-border px-3 py-2 text-sm">
              <span className="font-medium">Completed trips not yet billed</span>
              {!!trips.data?.length && (
                <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setPicked(picked.size ? new Set() : new Set(trips.data!.slice(0, MAX_LINES).map((t) => t.id)))}>
                  {picked.size ? "Clear" : trips.data.length > MAX_LINES ? `Select oldest ${MAX_LINES}` : "Select all"}
                </button>
              )}
            </div>
            <ul className="max-h-64 divide-y divide-border overflow-auto text-sm" data-testid="unbilled-trips">
              {trips.isLoading && <li className="px-3 py-3 text-muted-foreground">Loading…</li>}
              {trips.data?.length === 0 && <li className="px-3 py-3 text-muted-foreground">Every completed trip of this customer is billed.</li>}
              {trips.data?.map((t) => (
                <li key={t.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50">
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
                      <span className="block text-xs text-muted-foreground">
                        {t.completedAt ? formatDate(t.completedAt.slice(0, 10)) : ""}
                        {t.lrNumber && ` · LR ${t.lrNumber}`}
                      </span>
                    </span>
                    <span className="tabular-nums">{formatMoney(t.incomeAmount)}</span>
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
          <span className="mr-auto self-center text-sm text-muted-foreground">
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

function Invoices() {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateFinance();
  const [status, setStatus] = useState<"outstanding" | "draft" | "paid" | "cancelled" | "all">("outstanding");
  const [cancelling, setCancelling] = useState<InvoiceItem | null>(null);
  const list = useQuery({
    queryKey: [tenant, "finance", "invoices", status],
    queryFn: () => api<Page<InvoiceItem>>("/finance/invoices", { query: { status: status === "all" ? undefined : status, limit: 100 } }),
  });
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
        <FilterChips
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "outstanding", label: "Unpaid" },
            { value: "draft", label: "Drafts" },
            { value: "paid", label: "Paid" },
            { value: "cancelled", label: "Cancelled" },
            { value: "all", label: "All" },
          ]}
        />
      }
      bodyClassName="p-0"
    >
      {list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !list.data?.items.length ? (
        <EmptyState icon={FileText} title="No invoices" text={status === "outstanding" ? "Every issued invoice is paid." : "No invoices match."} />
      ) : (
        <ul className="divide-y divide-border" data-testid="invoices">
          {list.data.items.map((i) => (
            <li key={i.id} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  <Link href={`/billing/invoice?id=${i.id}`} className="hover:underline">
                    {i.number ?? "Draft invoice"}
                  </Link>{" "}
                  · {i.customer.name} · <span className="tabular-nums">{formatMoney(i.total)}</span>
                </p>
                <p className="text-xs text-muted-foreground">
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

function BillDialog({ onClose }: { onClose: () => void }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateFinance();
  const suppliers = useParties("suppliers");
  const vendors = useVendorOptions();
  const cats = useCategories();
  const [v, setV] = useState({ supplierId: "", vendorId: "", vehicleId: "", categoryId: "", billNumber: "", billDate: localDay(), dueDate: "", amount: "", taxAmount: "", description: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const vehicles = useQuery({
    queryKey: [tenant, "vehicles", "list", { vendorId: v.vendorId, picker: "bill" }],
    queryFn: () => api<Page<VehicleListItem>>("/vehicles", { query: { vendorId: v.vendorId, limit: 200 } }),
    enabled: !!v.vendorId,
  });
  const save = useMutation({
    mutationFn: () =>
      api<BillItem>("/finance/bills", {
        method: "POST",
        body: {
          supplierId: v.supplierId,
          vendorId: v.vendorId,
          vehicleId: v.vehicleId || null,
          categoryId: v.categoryId,
          billNumber: v.billNumber.trim(),
          billDate: v.billDate,
          ...(v.dueDate ? { dueDate: v.dueDate } : {}),
          amount: Number(v.amount).toFixed(2),
          taxAmount: Number(v.taxAmount || 0).toFixed(2),
          description: orNull(v.description),
        },
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: () => {
      invalidate();
      toast.success("Bill recorded: waiting for approval");
      onClose();
    },
    onError: (err) => {
      const f = fieldErrors(err);
      if (Object.keys(f).length) setErrors(f);
      else setError(errorMessage(err));
    },
  });
  const ready = v.supplierId && v.vendorId && v.categoryId && v.billNumber.trim() && Number(v.amount) > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Record supplier bill</DialogTitle>
          <DialogDescription>Workshops, tyres, parts and services. Approving the bill posts the expense; GST on it is input credit.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setErrors({});
            setError(null);
            save.mutate();
          }}
        >
          <Field label="Supplier" error={errors.supplierId}>
            {(id) => (
              <NativeSelect id={id} value={v.supplierId} onChange={set("supplierId")} required>
                <option value="">Choose…</option>
                {(suppliers.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Category" error={errors.categoryId}>
            {(id) => (
              <NativeSelect id={id} value={v.categoryId} onChange={set("categoryId")} required>
                <option value="">Choose…</option>
                {(cats.data ?? [])
                  .filter((c) => c.kind === "expense" && c.status === "active")
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Vendor" error={errors.vendorId}>
            {(id) => (
              <NativeSelect id={id} value={v.vendorId} onChange={(e) => setV((x) => ({ ...x, vendorId: e.target.value, vehicleId: "" }))} required>
                <option value="">Choose…</option>
                {(vendors.data ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Vehicle" error={errors.vehicleId}>
            {(id) => (
              <NativeSelect id={id} value={v.vehicleId} onChange={set("vehicleId")} disabled={!v.vendorId}>
                <option value="">Whole vendor</option>
                {(vehicles.data?.items ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {formatRegistration(x.registrationNumber)}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Bill number" error={errors.billNumber}>
            {(id) => <TextInput id={id} value={v.billNumber} onChange={set("billNumber")} required />}
          </Field>
          <Field label="Bill date" error={errors.billDate}>
            {(id) => <TextInput id={id} type="date" value={v.billDate} onChange={set("billDate")} required />}
          </Field>
          <Field label="Amount before tax (₹)" error={errors.amount}>
            {(id) => <TextInput id={id} inputMode="decimal" value={v.amount} onChange={set("amount")} required />}
          </Field>
          <Field label="GST (₹)" error={errors.taxAmount}>
            {(id) => <TextInput id={id} inputMode="decimal" value={v.taxAmount} onChange={set("taxAmount")} placeholder="0" />}
          </Field>
          <Field label="Due date" hint="Default: 30 days after the bill" error={errors.dueDate}>
            {(id, d) => <TextInput id={id} aria-describedby={d} type="date" value={v.dueDate} onChange={set("dueDate")} />}
          </Field>
          <Field label="Description" error={errors.description}>
            {(id) => <TextInput id={id} value={v.description} onChange={set("description")} />}
          </Field>
          {error && (
            <p className="text-sm text-status-critical sm:col-span-2" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Save bill
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Bills() {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateFinance();
  const [status, setStatus] = useState<"draft" | "outstanding" | "paid" | "all">(can("finance.approve") ? "draft" : "outstanding");
  const list = useQuery({
    queryKey: [tenant, "finance", "bills", status],
    queryFn: () => api<Page<BillItem>>("/finance/bills", { query: { status: status === "all" ? undefined : status, limit: 100 } }),
  });
  const act = useMutation({
    mutationFn: ({ b, action }: { b: BillItem; action: "approve" | "cancel" }) => api<BillItem>(`/finance/bills/${b.id}/${action}`, { method: "POST", body: { version: b.version } }),
    onSuccess: (b) => {
      invalidate();
      toast.success(b.status === "cancelled" ? "Bill cancelled" : "Bill approved and expense posted");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Panel
      title="Supplier bills"
      actions={
        <FilterChips
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "draft", label: "To approve" },
            { value: "outstanding", label: "Unpaid" },
            { value: "paid", label: "Paid" },
            { value: "all", label: "All" },
          ]}
        />
      }
      bodyClassName="p-0"
    >
      {list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !list.data?.items.length ? (
        <EmptyState icon={Receipt} title="No bills" text="No supplier bills match." />
      ) : (
        <ul className="divide-y divide-border" data-testid="bills">
          {list.data.items.map((b) => (
            <li key={b.id} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  {b.supplier.name} · {b.billNumber} · <span className="tabular-nums">{formatMoney(b.total)}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(b.billDate)} · {b.category.name} · {b.vendor.name}
                  {b.vehicle && ` · ${formatRegistration(b.vehicle.registrationNumber)}`}
                  {b.description && ` · ${b.description}`}
                  {Number(b.paid) > 0 && b.status !== "paid" && ` · balance ${formatMoney(b.balance)}`}
                  {(b.status === "approved" || b.status === "partially_paid") && <Overdue days={b.overdueDays} />}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <StatusPill styles={BILL_STATUS} value={b.status} />
                {b.status === "draft" && can("finance.approve") && (
                  <Button size="sm" onClick={() => act.mutate({ b, action: "approve" })} disabled={act.isPending}>
                    Approve
                  </Button>
                )}
                {(b.status === "draft" || b.status === "approved") && Number(b.paid) === 0 && can("finance.approve") && (
                  <Button size="sm" variant="ghost" onClick={() => act.mutate({ b, action: "cancel" })} disabled={act.isPending}>
                    Cancel
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ── payments ──

function PaymentDialog({ onClose }: { onClose: () => void }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateFinance();
  const [direction, setDirection] = useState<"received" | "paid">("received");
  const customers = useParties("customers");
  const suppliers = useParties("suppliers");
  const [partyId, setPartyId] = useState("");
  const [v, setV] = useState({ amount: "", paymentDate: localDay(), mode: "bank_transfer", reference: "" });
  const [apply, setApply] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const open = useQuery({
    queryKey: [tenant, "finance", "open-docs", direction, partyId],
    queryFn: async () =>
      direction === "received"
        ? (await api<Page<InvoiceItem>>("/finance/invoices", { query: { customerId: partyId, status: "outstanding", limit: 100 } })).items.map((i) => ({ id: i.id, label: i.number ?? "Draft", date: i.invoiceDate, balance: i.balance }))
        : (await api<Page<BillItem>>("/finance/bills", { query: { supplierId: partyId, status: "outstanding", limit: 100 } })).items.map((b) => ({ id: b.id, label: b.billNumber, date: b.billDate, balance: b.balance })),
    enabled: !!partyId,
  });
  const docs = useMemo(() => [...(open.data ?? [])].sort((a, b) => a.date.localeCompare(b.date)), [open.data]);
  const applied = Object.values(apply).reduce((s, x) => s + (Number(x) || 0), 0);
  /** Oldest first, up to the amount. */
  const autoApply = (amount: string) => {
    let left = Number(amount) || 0;
    const next: Record<string, string> = {};
    for (const d of docs) {
      if (left <= 0) break;
      const take = Math.min(left, Number(d.balance));
      next[d.id] = take.toFixed(2);
      left = Math.round((left - take) * 100) / 100;
    }
    setApply(next);
  };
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
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: () => {
      invalidate();
      toast.success(direction === "received" ? "Receipt recorded" : "Payment recorded");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const parties = direction === "received" ? customers.data : suppliers.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Record payment</DialogTitle>
          <DialogDescription>Money received from a customer or paid to a supplier, applied to open invoices or bills. Anything left over stays as an advance.</DialogDescription>
        </DialogHeader>
        <div className="inline-flex rounded-lg bg-muted p-0.5" role="radiogroup" aria-label="Direction">
          {(["received", "paid"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={direction === k}
              onClick={() => {
                setDirection(k);
                setPartyId("");
                setApply({});
              }}
              className={cn("h-8 flex-1 rounded-md text-sm font-medium text-muted-foreground", direction === k && "bg-card text-foreground shadow-sm")}
            >
              {k === "received" ? "Received from customer" : "Paid to supplier"}
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={direction === "received" ? "Customer" : "Supplier"}>
            {(id) => (
              <NativeSelect
                id={id}
                value={partyId}
                onChange={(e) => {
                  setPartyId(e.target.value);
                  setApply({});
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
                  autoApply(e.target.value);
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
          <div className="rounded-lg border border-border">
            <p className="border-b border-border px-3 py-2 text-sm font-medium">Apply to {direction === "received" ? "invoices" : "bills"} (oldest first)</p>
            <ul className="max-h-56 divide-y divide-border overflow-auto text-sm">
              {docs.length === 0 && <li className="px-3 py-3 text-muted-foreground">Nothing is open. The payment is kept as an advance.</li>}
              {docs.map((d) => (
                <li key={d.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="flex-1">
                    {d.label}
                    <span className="block text-xs text-muted-foreground">
                      {formatDate(d.date)} · balance {formatMoney(d.balance)}
                    </span>
                  </span>
                  <TextInput aria-label={`Apply to ${d.label}`} inputMode="decimal" className="w-28 text-right" value={apply[d.id] ?? ""} onChange={(e) => setApply((a) => ({ ...a, [d.id]: e.target.value }))} />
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
          <span className={cn("mr-auto self-center text-sm text-muted-foreground", applied > Number(v.amount || 0) && "text-status-critical")}>
            Applied {formatMoney(applied.toFixed(2))}
            {Number(v.amount) > applied && ` · advance ${formatMoney((Number(v.amount) - applied).toFixed(2))}`}
          </span>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={!partyId || !(Number(v.amount) > 0) || applied > Number(v.amount) || save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Payments() {
  const tenant = useTenantKey();
  const [direction, setDirection] = useState<"all" | "received" | "paid">("all");
  const list = useQuery({
    queryKey: [tenant, "finance", "payments", direction],
    queryFn: () => api<Page<PaymentItem>>("/finance/payments", { query: { direction: direction === "all" ? undefined : direction, limit: 100 } }),
  });
  return (
    <Panel
      title="Payments"
      actions={
        <FilterChips
          label="Direction"
          value={direction}
          onChange={setDirection}
          options={[
            { value: "all", label: "All" },
            { value: "received", label: "Received" },
            { value: "paid", label: "Paid" },
          ]}
        />
      }
      bodyClassName="p-0"
    >
      {list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !list.data?.items.length ? (
        <EmptyState icon={Banknote} title="No payments" text="Receipts and supplier payments appear here." />
      ) : (
        <ul className="divide-y divide-border" data-testid="payments">
          {list.data.items.map((p) => (
            <li key={p.id} className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="flex items-center gap-1.5 font-medium">
                  {p.direction === "received" ? <ArrowDownLeft className="size-4 text-status-good" aria-label="Received" /> : <ArrowUpRight className="size-4 text-muted-foreground" aria-label="Paid" />}
                  {p.party.name} · <span className="tabular-nums">{formatMoney(p.amount)}</span>
                </p>
                <p className="text-xs text-muted-foreground">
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
    </Panel>
  );
}

// ── GST and ageing ──

const BUCKETS = [
  { key: "current", label: "Not due" },
  { key: "d1_30", label: "1–30 days" },
  { key: "d31_60", label: "31–60 days" },
  { key: "d61_90", label: "61–90 days" },
  { key: "d90plus", label: "Over 90 days" },
] as const;

function Ageing({ title, data }: { title: string; data: FinanceSummary["receivables"] }) {
  const total = Number(data.total) || 1;
  return (
    <Panel title={title} description={`${formatMoney(data.total)} outstanding`}>
      <ul className="grid gap-2 text-sm">
        {BUCKETS.map((b, i) => (
          <li key={b.key} className="grid grid-cols-[7rem_1fr_auto] items-center gap-3">
            <span className="text-muted-foreground">{b.label}</span>
            <div className="h-2 rounded-full bg-muted">
              <div className={cn("h-2 rounded-full", i === 0 ? "bg-[var(--series-1)]" : i < 3 ? "bg-status-warning" : "bg-status-critical")} style={{ width: `${(Number(data[b.key]) / total) * 100}%` }} />
            </div>
            <span className="tabular-nums">{formatMoney(data[b.key])}</span>
          </li>
        ))}
      </ul>
      {data.top.length > 0 && (
        <>
          <p className="mt-4 mb-1 text-xs font-medium text-muted-foreground">Largest balances</p>
          <ul className="divide-y divide-border text-sm">
            {data.top.map((t) => (
              <li key={t.id} className="flex justify-between py-1.5">
                <span>{t.name}</span>
                <span className="tabular-nums">{formatMoney(t.balance)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

function Gst({ data }: { data: FinanceSummary }) {
  const g = data.gst;
  const cash = data.cashflow.map((c) => ({ label: new Date(`${c.month}-01T00:00:00`).toLocaleDateString(undefined, { month: "short", year: "2-digit" }), received: Number(c.received), paid: Number(c.paid) }));
  return (
    <>
      <div className="grid gap-3 xl:grid-cols-2">
        <Ageing title="Receivables (customers owe)" data={data.receivables} />
        <Ageing title="Payables (owed to suppliers)" data={data.payables} />
      </div>
      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Panel title="GST this month" description={`${formatDate(g.from)} to ${formatDate(g.to)}. Output on issued invoices; input from approved bills and expenses.`}>
          <dl className="grid grid-cols-2 gap-3 text-sm" data-testid="gst-summary">
            {[
              { k: "Output CGST", v: g.outputCgst },
              { k: "Output SGST", v: g.outputSgst },
              { k: "Output IGST", v: g.outputIgst },
              { k: "Input tax credit", v: g.inputTax },
            ].map((m) => (
              <div key={m.k} className="rounded-lg bg-muted/60 px-3 py-2">
                <dt className="text-xs text-muted-foreground">{m.k}</dt>
                <dd className="font-semibold tabular-nums">{formatMoney(m.v)}</dd>
              </div>
            ))}
            <div className="col-span-2 rounded-lg border border-border px-3 py-2">
              <dt className="text-xs text-muted-foreground">Net GST payable (estimate)</dt>
              <dd className="text-lg font-semibold tabular-nums">{formatMoney(g.net)}</dd>
            </div>
          </dl>
          {g.byRate.length > 0 && (
            <table className="mt-4 w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Rate</th>
                  <th className="py-1 text-right font-medium">Taxable</th>
                  <th className="py-1 text-right font-medium">Tax</th>
                </tr>
              </thead>
              <tbody>
                {g.byRate.map((r) => (
                  <tr key={r.rate} className="border-t border-border">
                    <td className="py-1.5">{r.rate}%</td>
                    <td className="py-1.5 text-right tabular-nums">{formatMoney(r.taxable)}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatMoney(r.tax)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
        <Panel title="Cash flow" description="Money received and paid per month">
          {cash.length ? (
            <StackedBarChart
              rows={cash}
              grouped
              format={compactMoney}
              series={[
                { key: "received", label: "Received", slot: 1 },
                { key: "paid", label: "Paid", slot: 2 },
              ]}
              summary="Payments received and made per month"
              valueLabel="rupees"
            />
          ) : (
            <EmptyState icon={Landmark} title="No payments yet" text="Record receipts and supplier payments to see the cash flow." />
          )}
        </Panel>
      </div>
    </>
  );
}

function BillingScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const tab = (useSearchParams().get("tab") as Tab | null) ?? "invoices";
  const [dialog, setDialog] = useState<"invoice" | "bill" | "payment" | null>(null);
  const summary = useQuery({ queryKey: [tenant, "finance", "summary"], queryFn: () => api<FinanceSummary>("/finance/summary") });
  const s = summary.data;
  const tabs: { key: Tab; label: string }[] = [
    { key: "invoices", label: "Invoices" },
    { key: "bills", label: "Supplier bills" },
    { key: "payments", label: "Payments" },
    { key: "gst", label: "GST & ageing" },
  ];
  return (
    <>
      <PageHeader
        title="Billing & payments"
        description="GST invoices for completed trips, supplier bills, payments and what is owed."
        actions={
          <>
            {can("payment.manage") && (
              <Button variant="outline" onClick={() => setDialog("payment")}>
                <Banknote aria-hidden /> Record payment
              </Button>
            )}
            {can("finance.create") && (
              <Button variant="outline" onClick={() => setDialog("bill")}>
                <Receipt aria-hidden /> Add bill
              </Button>
            )}
            {can("invoice.manage") && (
              <Button onClick={() => setDialog("invoice")}>
                <Plus aria-hidden /> New invoice
              </Button>
            )}
          </>
        }
      />
      <SummaryStrip
        items={[
          { label: "Receivable", value: s ? formatMoney(s.receivables.total) : "—", icon: ArrowDownLeft, tone: "emerald" },
          { label: "Overdue receivable", value: s ? formatMoney(String(Number(s.receivables.total) - Number(s.receivables.current))) : "—", icon: Scale, tone: "amber" },
          { label: "Payable", value: s ? formatMoney(s.payables.total) : "—", icon: ArrowUpRight, tone: "violet" },
          { label: "Net GST (month)", value: s ? formatMoney(s.gst.net) : "—", icon: Landmark, tone: "blue" },
          { label: "Trips to bill", value: s?.unbilledTrips ?? "—", icon: FileText, tone: "cyan", onClick: can("invoice.manage") ? () => setDialog("invoice") : undefined },
        ]}
      />
      <div role="tablist" aria-label="Billing sections" className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            onClick={() => router.replace(`/billing?tab=${t.key}`)}
            className={cn("shrink-0 border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground", tab === t.key && "border-primary text-foreground")}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "invoices" && <Invoices />}
      {tab === "bills" && <Bills />}
      {tab === "payments" && <Payments />}
      {tab === "gst" && (s ? <Gst data={s} /> : <Skeleton className="h-[420px] rounded-[var(--radius)]" />)}
      {dialog === "invoice" && <NewInvoiceDialog onClose={() => setDialog(null)} />}
      {dialog === "bill" && <BillDialog onClose={() => setDialog(null)} />}
      {dialog === "payment" && <PaymentDialog onClose={() => setDialog(null)} />}
    </>
  );
}

export default function BillingPage() {
  return (
    <Suspense>
      <BillingScreen />
    </Suspense>
  );
}
