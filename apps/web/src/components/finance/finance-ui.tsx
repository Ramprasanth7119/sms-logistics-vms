"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CategoryItem, type EntryItem, type Page, type PnlResponse } from "@vms/contracts";
import { Ban, CheckCircle2, CircleDashed, Clock, Loader2, Send, Wallet, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { Segmented, StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVehicleOptions, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney, formatRegistration } from "@/lib/format";
import { orNull, useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { addDays, addMonths, lastDayOfMonth } from "@vms/domain";
import { localDay, localToday } from "@/lib/dates";
import { SearchSelect } from "@/components/common/search-select";
import { QueryError } from "@/components/common/query-error";

export const ENTRY_STATUS = {
  draft: { label: "Draft", icon: CircleDashed, cls: "tone-neutral" },
  submitted: { label: "Waiting for approval", icon: Clock, cls: "tone-warning" },
  approved: { label: "Approved", icon: CheckCircle2, cls: "tone-info" },
  posted: { label: "Posted", icon: CheckCircle2, cls: "tone-good" },
  rejected: { label: "Rejected", icon: XCircle, cls: "tone-critical" },
};

export const INVOICE_STATUS = {
  draft: { label: "Draft", icon: CircleDashed, cls: "tone-neutral" },
  issued: { label: "Issued", icon: Send, cls: "tone-info" },
  partially_paid: { label: "Part paid", icon: Clock, cls: "tone-warning" },
  paid: { label: "Paid", icon: CheckCircle2, cls: "tone-good" },
  cancelled: { label: "Cancelled", icon: Ban, cls: "tone-neutral" },
};

export const BILL_STATUS = {
  draft: { label: "To approve", icon: Clock, cls: "tone-warning" },
  approved: { label: "Approved", icon: CheckCircle2, cls: "tone-info" },
  partially_paid: { label: "Part paid", icon: Clock, cls: "tone-warning" },
  paid: { label: "Paid", icon: CheckCircle2, cls: "tone-good" },
  cancelled: { label: "Cancelled", icon: Ban, cls: "tone-neutral" },
};

export { localDay };

export type PeriodKey = "this_month" | "last_month" | "last_90" | "this_fy";
export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "last_90", label: "Last 90 days" },
  { key: "this_fy", label: "This financial year" },
];

/** Calendar arithmetic on the company's "today", so the laptop's own time zone never shifts a range. */
export function periodRange(key: PeriodKey, today = localToday()): { from: string; to: string } {
  const month = today.slice(0, 7);
  if (key === "last_month") {
    const prev = addMonths(month, -1);
    return { from: `${prev}-01`, to: lastDayOfMonth(prev) };
  }
  if (key === "last_90") return { from: addDays(today, -89), to: today };
  if (key === "this_fy") {
    const y = Number(today.slice(0, 4));
    return { from: `${Number(today.slice(5, 7)) >= 4 ? y : y - 1}-04-01`, to: today };
  }
  return { from: `${month}-01`, to: today };
}

/** Compact Indian money for axes: ₹12.4L, ₹1.2Cr. */
export function compactMoney(v: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1 }).format(v);
}

/** Inherits font and size from where it sits (a `.num` cell gives it Inter); pass `num` or a size via className to set them. */
export function SignedMoney({ value, className }: { value: string; className?: string }) {
  const n = Number(value);
  return <span className={cn("tabular-nums", n < 0 && "text-status-critical", className)}>{formatMoney(value)}</span>;
}

/** Refresh the finance views, and `also` the other key families a change shows in (e.g. trips for invoices). */
export function useInvalidateFinance(also: readonly string[] = []) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    for (const family of ["finance", "dashboard", ...also]) void qc.invalidateQueries({ queryKey: [tenant, family] });
  };
}

/** A list that loads 100 rows at a time: `items` so far and the query, for {@link ShowMore}. */
export function useCursorList<T>(key: readonly unknown[], path: string, query: Record<string, string | number | undefined | null>, enabled = true) {
  const list = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam, signal }) => api<Page<T>>(path, { query: { ...query, limit: 100, ...(pageParam ? { cursor: pageParam } : {}) }, signal }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return { list, items };
}

/** Keeps loading pages until the list is complete (for a total or a filter that must see every row). */
export function useLoadAll(list: { hasNextPage: boolean; isFetchingNextPage: boolean; isError?: boolean; fetchNextPage: () => unknown }, on = true) {
  useEffect(() => {
    if (on && list.hasNextPage && !list.isFetchingNextPage && !list.isError) void list.fetchNextPage();
  });
}

/** "Show more" under a list that has another page. */
export function ShowMore({ list }: { list: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown } }) {
  if (!list.hasNextPage) return null;
  return (
    <div className="flex justify-center border-t border-border p-3">
      <Button variant="outline" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
        {list.isFetchingNextPage ? "Loading…" : "Show more"}
      </Button>
    </div>
  );
}

export function useCategories() {
  const tenant = useTenantKey();
  const can = useCan();
  return useQuery({ queryKey: [tenant, "finance", "categories"], queryFn: () => api<CategoryItem[]>("/finance/categories"), enabled: can("finance.read") || can("finance.create"), staleTime: 5 * 60_000 });
}

/** Record income or an expense against a vendor, optionally a vehicle. */
export function EntryDialog({ vehicle, categoryId, onClose }: { vehicle?: { id: string; vendorId: string }; /** An expense category already chosen (e.g. Toll). */ categoryId?: string; onClose: () => void }) {
  const invalidate = useInvalidateFinance();
  const vendors = useVendorOptions();
  const cats = useCategories();
  const f = useFormState({ kind: "expense", categoryId: categoryId ?? "", vendorId: vehicle?.vendorId ?? "", vehicleId: vehicle?.id ?? "", entryDate: localDay(), amount: "", taxAmount: "", reference: "", description: "" });
  const { values: v, errors, set } = f;
  const vehicles = useVehicleOptions({ vendorId: v.vendorId }, { selectedId: v.vehicleId || null, enabled: !vehicle && !!v.vendorId });
  const options = (cats.data ?? []).filter((c) => c.kind === v.kind && c.status === "active");
  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: (submit: boolean) =>
      api<EntryItem>("/finance/entries", {
        method: "POST",
        body: {
          kind: v.kind,
          categoryId: v.categoryId,
          vendorId: v.vendorId,
          vehicleId: v.vehicleId || null,
          entryDate: v.entryDate,
          amount: Number(v.amount).toFixed(2),
          ...(v.taxAmount ? { taxAmount: Number(v.taxAmount).toFixed(2) } : {}),
          reference: orNull(v.reference),
          description: orNull(v.description),
          submit,
        },
        idempotencyKey: attempt.get(),
      }),
    onSuccess: (saved) => {
      attempt.settle();
      invalidate();
      toast.success(saved.status === "submitted" ? "Sent for approval" : "Saved as draft");
      onClose();
    },
    onError: (err) => {
      attempt.settle(err);
      f.fail(err);
    },
  });
  const ready = v.categoryId && v.vendorId && v.amount && Number(v.amount) > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add income or expense</DialogTitle>
          <DialogDescription>Entries are approved, then posted to the books. Fuel, bills and trip freight are posted automatically.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            f.clearErrors();
            save.mutate(true);
          }}
        >
          <Segmented
            label="Type"
            className="grid grid-cols-2 sm:col-span-2 [&>button]:justify-center"
            value={v.kind}
            onChange={(k) => {
              f.setValue("kind", k);
              f.setValue("categoryId", "");
            }}
            options={[
              { value: "expense", label: "Expense" },
              { value: "income", label: "Income" },
            ]}
          />
          <Field label="Category" error={errors.categoryId}>
            {(id) => (
              <NativeSelect id={id} value={v.categoryId} onChange={set("categoryId")} required>
                <option value="">Choose…</option>
                {options.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Date" error={errors.entryDate}>
            {(id) => <TextInput id={id} type="date" value={v.entryDate} max={localDay()} onChange={set("entryDate")} required />}
          </Field>
          {!vehicle && (
            <>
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
              <Field label="Vehicle" hint="Leave empty for vendor-level costs" error={errors.vehicleId}>
                {(id, d) => (
                  <SearchSelect
                  id={id}
                  aria-describedby={d}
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
            </>
          )}
          <Field label="Amount (₹, before tax)" error={errors.amount}>
            {(id) => <TextInput id={id} inputMode="decimal" value={v.amount} onChange={set("amount")} required placeholder="1500" />}
          </Field>
          <Field label="GST (₹)" error={errors.taxAmount}>
            {(id) => <TextInput id={id} inputMode="decimal" value={v.taxAmount} onChange={set("taxAmount")} placeholder="0" />}
          </Field>
          <Field label="Reference" error={errors.reference}>
            {(id) => <TextInput id={id} value={v.reference} onChange={set("reference")} placeholder="Receipt / voucher no." />}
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
            <Button type="button" variant="outline" disabled={save.isPending || !ready} onClick={() => save.mutate(false)}>
              Save draft
            </Button>
            <Button type="submit" disabled={save.isPending || !ready}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Submit for approval
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Asks for a reason, then runs the action (reject, reverse, cancel). */
export function ReasonDialog({ title, description, confirm, placeholder, destructive = true, onConfirm, onClose }: { title: string; description: string; confirm: string; placeholder?: string; destructive?: boolean; onConfirm: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => onConfirm(reason.trim()),
    onSuccess: onClose,
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Field label="Reason">{(id) => <TextInput id={id} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder={placeholder} />}</Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={destructive ? "destructive" : "default"} disabled={reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Vehicle 360: profit for the last 90 days and recent entries. */
export function VehicleFinancePanel({ vehicle }: { vehicle: { id: string; vendorId: string } }) {
  const tenant = useTenantKey();
  const can = useCan();
  const [adding, setAdding] = useState(false);
  const range = periodRange("last_90");
  const pnl = useQuery({
    queryKey: [tenant, "finance", "pnl", "vehicle", vehicle.id, range.from],
    queryFn: () => api<PnlResponse>("/finance/pnl", { query: { ...range, groupBy: "vehicle", vehicleId: vehicle.id, vendorId: vehicle.vendorId } }),
    enabled: can("finance.read"),
  });
  const entries = useQuery({
    queryKey: [tenant, "finance", "entries", "vehicle", vehicle.id],
    queryFn: () => api<Page<EntryItem>>("/finance/entries", { query: { vehicleId: vehicle.id, limit: 30 } }),
    enabled: can("finance.read"),
  });
  if (!can("finance.read")) return <EmptyState icon={Wallet} title="No access" text="You do not have access to finance figures." />;
  const row = pnl.data?.rows.find((r) => r.id === vehicle.id);
  return (
    <div className="grid gap-3">
      <Panel
        title="Profit & loss, last 90 days"
        description="Posted entries. Vendor-level costs such as insurance are shared by distance driven."
        actions={
          can("finance.create") && (
            <Button size="sm" onClick={() => setAdding(true)}>
              Add entry
            </Button>
          )
        }
      >
        {pnl.isError && !pnl.data ? (
          <QueryError query={pnl} what="Profit and loss" card={false} />
        ) : pnl.isLoading ? (
          <Skeleton className="h-16" />
        ) : (
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-6" data-testid="vehicle-pnl">
            {[
              { k: "Revenue", v: formatMoney(row?.revenue ?? "0") },
              { k: "Expenses", v: formatMoney(row?.expenses ?? "0") },
              { k: "Shared costs", v: formatMoney(row?.allocated ?? "0") },
              { k: "Profit", v: <SignedMoney value={row?.profit ?? "0"} /> },
              { k: "Margin", v: row?.marginPct != null ? `${row.marginPct.toFixed(1)}%` : "—" },
              { k: "Cost per km", v: row?.costPerKm != null ? `₹${row.costPerKm.toFixed(2)}` : "—" },
            ].map((m) => (
              <div key={m.k} className="vms-tile px-4 py-3">
                <dt className="text-sm text-ink-3">{m.k}</dt>
                <dd className="num mt-1 font-semibold">{m.v}</dd>
              </div>
            ))}
          </dl>
        )}
      </Panel>
      <Panel title="Recent entries" bodyClassName="p-0">
        {entries.data?.items.length ? (
          <ul className="divide-y divide-border text-sm">
            {entries.data.items.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-3 sm:px-6">
                <span className="min-w-0">
                  {e.category.name} · <span className={cn("num", e.kind === "income" && "text-status-good")}>{e.kind === "expense" ? "−" : "+"} {formatMoney(e.total.replace("-", ""))}</span>
                  {Number(e.total) < 0 && <span className="ml-1 text-xs text-status-critical">(reversal)</span>}
                  <span className="block truncate text-xs text-ink-3">
                    {formatDate(e.entryDate)} · {e.description ?? e.reference ?? e.source}
                    {e.trip && ` · ${e.trip.code}`}
                  </span>
                </span>
                <StatusPill styles={ENTRY_STATUS} value={e.status} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={Wallet} title="No entries" text="Freight, fuel, bills and other costs of this vehicle appear here." />
        )}
      </Panel>
      {adding && <EntryDialog vehicle={vehicle} onClose={() => setAdding(false)} />}
    </div>
  );
}
