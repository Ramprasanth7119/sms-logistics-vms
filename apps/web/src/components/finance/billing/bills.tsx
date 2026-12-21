"use client";

import { useMutation } from "@tanstack/react-query";
import type { BillItem } from "@vms/contracts";
import { Loader2, Receipt } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { FilterChips, StatusPill } from "@/components/common/status";
import { BILL_STATUS, localDay, ShowMore, useCategories, useCursorList, useInvalidateFinance } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVehicleOptions, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney, formatRegistration } from "@/lib/format";
import { orNull, useFormState } from "@/lib/forms";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { PartyForm } from "@/components/master/party-form";
import { SearchSelect } from "@/components/common/search-select";
import { QueryError } from "@/components/common/query-error";
import { INVOICE_VIEWS, Overdue, useParties } from "@/components/finance/billing/shared";

export function BillDialog({ onClose }: { onClose: () => void }) {
  const can = useCan();
  const [addingSupplier, setAddingSupplier] = useState(false);
  const invalidate = useInvalidateFinance(INVOICE_VIEWS);
  const suppliers = useParties("suppliers");
  const vendors = useVendorOptions();
  const cats = useCategories();
  const f = useFormState({ supplierId: "", vendorId: "", vehicleId: "", categoryId: "", billNumber: "", billDate: localDay(), dueDate: "", amount: "", taxAmount: "", description: "" });
  const { values: v, errors, set } = f;
  const vehicles = useVehicleOptions({ vendorId: v.vendorId }, { selectedId: v.vehicleId || null, enabled: !!v.vendorId });
  const attempt = useAttemptKey();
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
        idempotencyKey: attempt.get(),
      }),
    onSuccess: () => {
      attempt.settle();
      invalidate();
      toast.success("Bill recorded: waiting for approval");
      onClose();
    },
    onError: (err) => {
      attempt.settle(err);
      f.fail(err);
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
            f.clearErrors();
            save.mutate();
          }}
        >
          <Field
            label="Supplier"
            error={errors.supplierId}
            hint={suppliers.data && !can("supplier.manage") ? (suppliers.data.length ? "Not in the list? Ask the admin to add it." : "No suppliers yet. Ask the admin to add one under Suppliers.") : undefined}
          >
            {(id, d) => (
              <>
              <NativeSelect id={id} aria-describedby={d} value={v.supplierId} onChange={set("supplierId")} required>
                <option value="">Choose…</option>
                {(suppliers.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
              {can("supplier.manage") && (
                <button type="button" className="justify-self-start text-[0.8125rem] font-medium underline underline-offset-2" onClick={() => setAddingSupplier(true)}>
                  Add a new supplier
                </button>
              )}
              </>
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
          <Field label="Truck owner" error={errors.vendorId}>
            {(id) => (
              <NativeSelect id={id} value={v.vendorId} onChange={(e) => {
                  f.setValue("vendorId", e.target.value);
                  f.setValue("vehicleId", "");
                }} required>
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
              <SearchSelect
                  id={id}
                  value={v.vehicleId}
                  onChange={(vehicleId) => f.setValue("vehicleId", vehicleId)}
                  disabled={!v.vendorId}
                  loading={vehicles.isLoading}
                  clearable
                  placeholder={"Whole vendor"}
                  searchPlaceholder="Vehicle number, e.g. 2165"
                  onSearch={vehicles.setSearch}
                  footnote={vehicles.footnote}
                  options={vehicles.items.map((x) => ({ value: x.id, label: formatRegistration(x.registrationNumber) }))}
                />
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
          {f.formError && (
            <p className="text-sm text-status-critical sm:col-span-2" role="alert">
              {f.formError}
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
        {addingSupplier && <PartyForm kind="supplier" open onOpenChange={setAddingSupplier} onSaved={(s) => f.setValue("supplierId", s.id)} />}
      </DialogContent>
    </Dialog>
  );
}

export function Bills() {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateFinance(INVOICE_VIEWS);
  const [status, setStatus] = useState<"draft" | "outstanding" | "paid" | "all">(can("finance.approve") ? "draft" : "outstanding");
  const [cancelling, setCancelling] = useState<BillItem | null>(null);
  const { list, items } = useCursorList<BillItem>([tenant, "finance", "bills", status], "/finance/bills", { status: status === "all" ? undefined : status });
  const act = useMutation({
    mutationFn: ({ b, action }: { b: BillItem; action: "approve" | "cancel" }) => api<BillItem>(`/finance/bills/${b.id}/${action}`, { method: "POST", body: { version: b.version } }),
    onSuccess: (b) => {
      invalidate();
      setCancelling(null);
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
      {list.isError && !list.data ? (
        <QueryError query={list} what="Records" card={false} />
      ) : list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !items.length ? (
        <EmptyState icon={Receipt} title="No bills" text="No supplier bills match." />
      ) : (
        <ul className="divide-y divide-border" data-testid="bills">
          {items.map((b) => (
            <li key={b.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  {b.supplier.name} · {b.billNumber} · <span className="num">{formatMoney(b.total)}</span>
                </p>
                <p className="text-xs text-ink-3">
                  {formatDate(b.billDate)}
                  {b.status !== "paid" && b.status !== "cancelled" && ` · due ${formatDate(b.dueDate)}`} · {b.category.name} · {b.vendor.name}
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
                  <Button size="sm" variant="ghost" onClick={() => setCancelling(b)} disabled={act.isPending}>
                    Cancel
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ShowMore list={list} />
      {cancelling && (
        <Dialog open onOpenChange={(o) => !o && setCancelling(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Cancel bill {cancelling.billNumber}?</DialogTitle>
              <DialogDescription>
                {cancelling.status === "approved" ? "The expense posted for this bill is reversed. " : ""}
                The bill stays on record as cancelled. This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCancelling(null)}>
                Keep bill
              </Button>
              <Button variant="destructive" onClick={() => act.mutate({ b: cancelling, action: "cancel" })} disabled={act.isPending}>
                {act.isPending && <Loader2 className="animate-spin" aria-hidden />}
                Cancel bill
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Panel>
  );
}

// ── payments ──
