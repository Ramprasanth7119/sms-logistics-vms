"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CategoryItem, type EntryItem, type Page, type PnlResponse, type VehicleListItem } from "@vms/contracts";
import { Ban, CheckCircle2, CircleDashed, Clock, Loader2, Send, Wallet, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney, formatRegistration } from "@/lib/format";
import { orNull } from "@/lib/forms";
import { cn } from "@/lib/utils";

export const ENTRY_STATUS = {
  draft: { label: "Draft", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
  submitted: { label: "Waiting for approval", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  approved: { label: "Approved", icon: CheckCircle2, cls: "bg-primary/10 text-primary" },
  posted: { label: "Posted", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  rejected: { label: "Rejected", icon: XCircle, cls: "bg-status-critical/12 text-status-critical" },
};

export const INVOICE_STATUS = {
  draft: { label: "Draft", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
  issued: { label: "Issued", icon: Send, cls: "bg-primary/10 text-primary" },
  partially_paid: { label: "Part paid", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  paid: { label: "Paid", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  cancelled: { label: "Cancelled", icon: Ban, cls: "bg-muted text-muted-foreground" },
};

export const BILL_STATUS = {
  draft: { label: "To approve", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  approved: { label: "Approved", icon: CheckCircle2, cls: "bg-primary/10 text-primary" },
  partially_paid: { label: "Part paid", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  paid: { label: "Paid", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  cancelled: { label: "Cancelled", icon: Ban, cls: "bg-muted text-muted-foreground" },
};

/** Local calendar day (yyyy-mm-dd). */
export function localDay(d = new Date()): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export type PeriodKey = "this_month" | "last_month" | "last_90" | "this_fy";
export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "last_90", label: "Last 90 days" },
  { key: "this_fy", label: "This financial year" },
];

export function periodRange(key: PeriodKey, now = new Date()): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  if (key === "last_month") return { from: localDay(new Date(y, m - 1, 1)), to: localDay(new Date(y, m, 0)) };
  if (key === "last_90") return { from: localDay(new Date(now.getTime() - 89 * 86_400_000)), to: localDay(now) };
  if (key === "this_fy") return { from: localDay(new Date(m >= 3 ? y : y - 1, 3, 1)), to: localDay(now) };
  return { from: localDay(new Date(y, m, 1)), to: localDay(now) };
}

/** Compact Indian money for axes: ₹12.4L, ₹1.2Cr. */
export function compactMoney(v: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1 }).format(v);
}

export function SignedMoney({ value, className }: { value: string; className?: string }) {
  const n = Number(value);
  return <span className={cn("tabular-nums", n < 0 && "text-status-critical", className)}>{formatMoney(value)}</span>;
}

export function useInvalidateFinance() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    void qc.invalidateQueries({ queryKey: [tenant, "finance"] });
  };
}

export function useCategories() {
  const tenant = useTenantKey();
  const can = useCan();
  return useQuery({ queryKey: [tenant, "finance", "categories"], queryFn: () => api<CategoryItem[]>("/finance/categories"), enabled: can("finance.read") || can("finance.create"), staleTime: 5 * 60_000 });
}

/** Record income or an expense against a vendor, optionally a vehicle. */
export function EntryDialog({ vehicle, onClose }: { vehicle?: { id: string; vendorId: string }; onClose: () => void }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateFinance();
  const vendors = useVendorOptions();
  const cats = useCategories();
  const [v, setV] = useState({ kind: "expense" as "income" | "expense", categoryId: "", vendorId: vehicle?.vendorId ?? "", vehicleId: vehicle?.id ?? "", entryDate: localDay(), amount: "", taxAmount: "", reference: "", description: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const vehicles = useQuery({
    queryKey: [tenant, "vehicles", "list", { vendorId: v.vendorId, picker: "finance" }],
    queryFn: () => api<Page<VehicleListItem>>("/vehicles", { query: { vendorId: v.vendorId, limit: 200 } }),
    enabled: !vehicle && !!v.vendorId,
  });
  const options = (cats.data ?? []).filter((c) => c.kind === v.kind && c.status === "active");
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
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: (saved) => {
      invalidate();
      toast.success(saved.status === "submitted" ? "Sent for approval" : "Saved as draft");
      onClose();
    },
    onError: (err) => {
      const fields = (err as { fieldErrors?: () => Record<string, string> }).fieldErrors?.();
      if (fields && Object.keys(fields).length) setErrors(fields);
      else setError(errorMessage(err));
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
            setErrors({});
            setError(null);
            save.mutate(true);
          }}
        >
          <div className="inline-flex rounded-lg bg-muted p-0.5 sm:col-span-2" role="radiogroup" aria-label="Type">
            {(["expense", "income"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={v.kind === k}
                onClick={() => setV((x) => ({ ...x, kind: k, categoryId: "" }))}
                className={cn("h-8 flex-1 rounded-md text-sm font-medium text-muted-foreground", v.kind === k && "bg-card text-foreground shadow-sm")}
              >
                {k === "expense" ? "Expense" : "Income"}
              </button>
            ))}
          </div>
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
              <Field label="Vehicle" hint="Leave empty for vendor-level costs" error={errors.vehicleId}>
                {(id, d) => (
                  <NativeSelect id={id} aria-describedby={d} value={v.vehicleId} onChange={set("vehicleId")} disabled={!v.vendorId}>
                    <option value="">Whole vendor</option>
                    {(vehicles.data?.items ?? []).map((x) => (
                      <option key={x.id} value={x.id}>
                        {formatRegistration(x.registrationNumber)}
                      </option>
                    ))}
                  </NativeSelect>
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
          {error && (
            <p className="text-sm text-status-critical sm:col-span-2" role="alert">
              {error}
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
    <div className="grid gap-4">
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
        {pnl.isLoading ? (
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
              <div key={m.k} className="rounded-lg bg-muted/60 px-3 py-2">
                <dt className="text-xs text-muted-foreground">{m.k}</dt>
                <dd className="font-semibold tabular-nums">{m.v}</dd>
              </div>
            ))}
          </dl>
        )}
      </Panel>
      <Panel title="Recent entries" bodyClassName="p-0">
        {entries.data?.items.length ? (
          <ul className="divide-y divide-border text-sm">
            {entries.data.items.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <span className="min-w-0">
                  {e.category.name} · <span className={cn("tabular-nums", e.kind === "income" && "text-status-good")}>{e.kind === "expense" ? "−" : "+"} {formatMoney(e.total.replace("-", ""))}</span>
                  {Number(e.total) < 0 && <span className="ml-1 text-xs text-status-critical">(reversal)</span>}
                  <span className="block truncate text-xs text-muted-foreground">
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
