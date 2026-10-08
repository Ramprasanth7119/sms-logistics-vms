"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ADVANCE_TYPE_LABELS,
  ADVANCE_TYPES,
  type AdvanceItem,
  type AdvanceLimits,
  type AdvanceType,
  type DriverBankAccount,
  type DriverListItem,
  type Page,
  type VehicleListItem,
} from "@vms/contracts";
import { Ban, CheckCircle2, Clock, Copy, Loader2, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { SearchSelect } from "@/components/common/search-select";
import { FormRow, SheetForm } from "@/components/common/sheet-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { formatMoney, formatPhone } from "@/lib/format";
import { useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";

export const ADVANCE_STATUS = {
  requested: { label: "Waiting for payment", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  paid: { label: "Paid", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  rejected: { label: "Rejected", icon: XCircle, cls: "bg-status-critical/12 text-status-critical" },
  cancelled: { label: "Cancelled", icon: Ban, cls: "bg-muted text-muted-foreground" },
};

export function payeeName(a: AdvanceItem): string {
  return a.driver?.name ?? a.payeeName ?? "—";
}

/** Refresh every view that shows advances (list, summary, board totals, driver statements). */
export function useInvalidateAdvances() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    void qc.invalidateQueries({ queryKey: [tenant, "advances"] });
    void qc.invalidateQueries({ queryKey: [tenant, "board"] });
    void qc.invalidateQueries({ queryKey: [tenant, "finance"] });
  };
}

export function useAdvanceLimits() {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, "advances", "limits"], queryFn: () => api<AdvanceLimits>("/advances/limits"), staleTime: 5 * 60_000 });
}

export interface AdvancePreset {
  driverId?: string;
  vehicleId?: string;
  tripId?: string;
  type?: AdvanceType;
}

/**
 * Raise an advance request. Picking a vehicle fills its driver and picking a driver fills their
 * vehicle (the driver is the default, as on the AppSheet form); the amount shows the allowed range.
 */
export function AdvanceRequestSheet({ open, onOpenChange, preset }: { open: boolean; onOpenChange: (o: boolean) => void; preset?: AdvancePreset }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateAdvances();
  const limits = useAdvanceLimits();
  const [payeeMode, setPayeeMode] = useState<"driver" | "other">("driver");
  const f = useFormState({
    driverId: preset?.driverId ?? "",
    vehicleId: preset?.vehicleId ?? "",
    payeeName: "",
    type: (preset?.type ?? "trip") as string,
    amount: "",
    requestDate: localToday(),
    narration: "",
  });
  const drivers = useQuery({
    queryKey: [tenant, "drivers", "options"],
    queryFn: async () => (await api<Page<DriverListItem>>("/drivers", { query: { status: "active", limit: 200 } })).items,
    staleTime: 60_000,
  });
  const vehicles = useQuery({
    queryKey: [tenant, "vehicles", "options"],
    queryFn: async () => (await api<Page<VehicleListItem>>("/vehicles", { query: { lifecycle: "active", limit: 200 } })).items,
    staleTime: 60_000,
  });
  const save = useMutation({
    mutationFn: () =>
      api<AdvanceItem>("/advances", {
        method: "POST",
        body: {
          ...(payeeMode === "driver" ? { driverId: f.values.driverId || undefined } : { payeeName: f.values.payeeName.trim() || undefined }),
          vehicleId: f.values.vehicleId || undefined,
          tripId: preset?.tripId,
          type: f.values.type,
          amount: Number(f.values.amount),
          requestDate: f.values.requestDate,
          narration: f.values.narration.trim() || undefined,
        },
      }),
    onSuccess: (a) => {
      invalidate();
      toast.success(`${a.code} requested · ${formatMoney(a.amount)} for ${payeeName(a)}`);
      onOpenChange(false);
    },
    onError: f.fail,
  });

  const limit = limits.data?.[f.values.type as AdvanceType];
  const amount = Number(f.values.amount);
  const outOfRange = !!limit && !!f.values.amount && (amount < limit.min || amount > limit.max);
  const driver = drivers.data?.find((d) => d.id === f.values.driverId);

  return (
    <SheetForm
      open={open}
      onOpenChange={onOpenChange}
      title="Request an advance"
      description="Accounts see it in their payment list straight away."
      submitLabel="Send request"
      busy={save.isPending}
      error={f.formError}
      onSubmit={() => save.mutate()}
    >
      <div role="radiogroup" aria-label="Paid to" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm">
        {(["driver", "other"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={payeeMode === m}
            onClick={() => setPayeeMode(m)}
            className={payeeMode === m ? "rounded-md bg-card px-3 py-1.5 font-medium shadow-xs" : "rounded-md px-3 py-1.5 text-muted-foreground"}
          >
            {m === "driver" ? "Driver" : "Someone else (clerk, workshop…)"}
          </button>
        ))}
      </div>
      {payeeMode === "driver" ? (
        <FormRow>
          <Field label="Driver" error={f.errors.driverId}>
            {(id) => (
              <SearchSelect
                id={id}
                value={f.values.driverId}
                loading={drivers.isLoading}
                invalid={!!f.errors.driverId}
                placeholder="Search name or phone"
                options={(drivers.data ?? []).map((d) => ({ value: d.id, label: d.name, hint: [formatPhone(d.phone), d.vehicle?.registrationNumber].filter(Boolean).join(" · ") }))}
                onChange={(v) => {
                  f.setValue("driverId", v);
                  const d = drivers.data?.find((x) => x.id === v);
                  if (d?.vehicle) f.setValue("vehicleId", d.vehicle.id);
                }}
              />
            )}
          </Field>
          <Field label="Vehicle" error={f.errors.vehicleId} hint={driver?.vehicle ? undefined : "Optional"}>
            {(id) => (
              <SearchSelect
                id={id}
                value={f.values.vehicleId}
                loading={vehicles.isLoading}
                clearable
                placeholder="Vehicle number"
                options={(vehicles.data ?? []).map((v) => ({ value: v.id, label: v.registrationNumber, hint: v.driver?.name ?? v.vendor.name }))}
                onChange={(v) => {
                  f.setValue("vehicleId", v);
                  const veh = vehicles.data?.find((x) => x.id === v);
                  if (veh?.driver && !f.values.driverId) f.setValue("driverId", veh.driver.id);
                }}
              />
            )}
          </Field>
        </FormRow>
      ) : (
        <Field label="Paid to" error={f.errors.payeeName}>
          {(id) => <TextInput id={id} value={f.values.payeeName} onChange={f.set("payeeName")} placeholder="Name of the person" />}
        </Field>
      )}
      <FormRow>
        <Field label="Advance type" error={f.errors.type}>
          {(id) => (
            <NativeSelect id={id} value={f.values.type} onChange={f.set("type")}>
              {ADVANCE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ADVANCE_TYPE_LABELS[t]}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field
          label="Amount (₹)"
          error={f.errors.amount ?? (outOfRange && limit ? `Allowed: ${formatMoney(String(limit.min))} – ${formatMoney(String(limit.max))}` : undefined)}
          hint={limit ? `Allowed ${formatMoney(String(limit.min))} – ${formatMoney(String(limit.max))}` : undefined}
        >
          {(id, describedBy) => (
            <TextInput id={id} aria-describedby={describedBy} aria-invalid={outOfRange || !!f.errors.amount} inputMode="decimal" value={f.values.amount} onChange={f.set("amount")} placeholder="1500" />
          )}
        </Field>
      </FormRow>
      <FormRow>
        <Field label="Date" error={f.errors.requestDate}>
          {(id) => <TextInput id={id} type="date" value={f.values.requestDate} max={localToday()} onChange={f.set("requestDate")} />}
        </Field>
        <Field label="Note (optional)" error={f.errors.narration}>
          {(id) => <TextInput id={id} value={f.values.narration} onChange={f.set("narration")} placeholder="e.g. Unloading at Salem FDC" />}
        </Field>
      </FormRow>
    </SheetForm>
  );
}

function CopyValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate font-mono text-sm">{value}</p>
      </div>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-8 shrink-0"
        aria-label={`Copy ${label}`}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => toast.success(`${label} copied`), () => toast.error("Could not copy"));
        }}
      >
        <Copy className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

/** Bank details of the advance's driver; editable when missing or wrong. */
function BankDetails({ advance }: { advance: AdvanceItem }) {
  const invalidate = useInvalidateAdvances();
  if (!advance.driver) return <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">Not a fleet driver — pay as agreed with {advance.payeeName}.</p>;
  return <DriverBankEditor driverId={advance.driver.id} driverName={advance.driver.name} bank={advance.bank} onSaved={invalidate} />;
}

/** A driver's bank account: shown with copy buttons, or a form when missing or being changed. */
export function DriverBankEditor({
  driverId,
  driverName,
  bank,
  onSaved,
  canEdit = true,
  openWhenMissing = true,
}: {
  driverId: string;
  driverName: string;
  bank: DriverBankAccount | null;
  onSaved?: (b: DriverBankAccount) => void;
  canEdit?: boolean;
  /** Start in the form when nothing is on file (paying needs it); off where it is just shown. */
  openWhenMissing?: boolean;
}) {
  const [editing, setEditing] = useState(!bank && canEdit && openWhenMissing);
  const f = useFormState({ accountName: bank?.accountName ?? driverName, accountNumber: "", ifsc: bank?.ifsc ?? "", bankName: bank?.bankName ?? "" });
  const save = useMutation({
    mutationFn: () =>
      api<DriverBankAccount>(`/drivers/${driverId}/bank`, {
        method: "PUT",
        body: { accountName: f.values.accountName.trim(), accountNumber: f.values.accountNumber.trim(), ifsc: f.values.ifsc.trim(), bankName: f.values.bankName.trim() || undefined },
      }),
    onSuccess: (b) => {
      toast.success("Bank details saved");
      setEditing(false);
      onSaved?.(b);
    },
    onError: f.fail,
  });
  if (!editing) {
    if (!bank)
      return (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">No bank account on file.</p>
          {canEdit && (
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
              Add bank details
            </Button>
          )}
        </div>
      );
    return (
      <div className="grid gap-2 rounded-lg border border-border p-3">
        <CopyValue label="Account holder" value={bank.accountName} />
        <CopyValue label="Account number" value={bank.accountNumber} />
        <CopyValue label="IFSC" value={bank.ifsc} />
        {bank.bankName && <p className="text-xs text-muted-foreground">{bank.bankName}</p>}
        {canEdit && (
          <button type="button" className="justify-self-start text-xs font-medium text-primary hover:underline" onClick={() => setEditing(true)}>
            Change bank details
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-3 rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">
        {bank ? "Update" : "Add"} {driverName}&apos;s bank account (kept encrypted).
      </p>
      {f.formError && <p className="text-xs text-status-critical">{f.formError}</p>}
      <FormRow>
        <Field label="Account holder" error={f.errors.accountName}>
          {(id) => <TextInput id={id} value={f.values.accountName} onChange={f.set("accountName")} />}
        </Field>
        <Field label="Account number" error={f.errors.accountNumber}>
          {(id) => <TextInput id={id} inputMode="numeric" autoComplete="off" value={f.values.accountNumber} onChange={f.set("accountNumber")} />}
        </Field>
        <Field label="IFSC" error={f.errors.ifsc}>
          {(id) => <TextInput id={id} className="uppercase" value={f.values.ifsc} onChange={f.set("ifsc")} placeholder="SBIN0001234" />}
        </Field>
        <Field label="Bank (optional)" error={f.errors.bankName}>
          {(id) => <TextInput id={id} value={f.values.bankName} onChange={f.set("bankName")} />}
        </Field>
      </FormRow>
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
          Save bank details
        </Button>
        {(bank || !openWhenMissing) && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}

const limitKey = (t: AdvanceType, k: "min" | "max") => `${t}.${k}`;

/** Lower and upper amount per advance type; the server refuses a request outside its range. */
export function AdvanceLimitsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const limits = useAdvanceLimits();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const value = (t: AdvanceType, k: "min" | "max") => edits[limitKey(t, k)] ?? String(limits.data?.[t][k] ?? "");
  const bad = !limits.data ? [] : ADVANCE_TYPES.filter((t) => {
    const [lo, hi] = [value(t, "min"), value(t, "max")];
    return lo.trim() === "" || hi.trim() === "" || !(Number(lo) >= 0) || !(Number(hi) > 0) || Number(lo) > Number(hi);
  });
  const save = useMutation({
    mutationFn: () =>
      api<AdvanceLimits>("/advances/limits", {
        method: "PUT",
        body: { limits: Object.fromEntries(ADVANCE_TYPES.map((t) => [t, { min: Number(value(t, "min")), max: Number(value(t, "max")) }])) },
      }),
    onSuccess: (l) => {
      qc.setQueryData([tenant, "advances", "limits"], l);
      toast.success("Advance limits saved");
      setEdits({});
      onOpenChange(false);
    },
  });
  const close = (o: boolean) => {
    if (!o) setEdits({});
    onOpenChange(o);
  };
  return (
    <SheetForm
      open={open}
      onOpenChange={close}
      title="Advance limits"
      description="A request below the lower or above the upper amount for its type is refused."
      submitLabel="Save limits"
      busy={save.isPending || limits.isLoading}
      error={
        bad.length
          ? `Check ${bad.map((t) => ADVANCE_TYPE_LABELS[t]).join(", ")}: both amounts are needed and the lower must be at most the upper.`
          : save.isError
            ? errorMessage(save.error)
            : null
      }
      onSubmit={() => !bad.length && save.mutate()}
    >
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="pb-1 font-medium">Type</th>
            <th scope="col" className="pb-1 pl-2 font-medium">Lower (₹)</th>
            <th scope="col" className="pb-1 pl-2 font-medium">Upper (₹)</th>
          </tr>
        </thead>
        <tbody>
          {ADVANCE_TYPES.map((t) => (
            <tr key={t}>
              <th scope="row" className={cn("py-1.5 pr-2 text-left font-medium", bad.includes(t) && "text-status-critical")}>
                {ADVANCE_TYPE_LABELS[t]}
              </th>
              {(["min", "max"] as const).map((k) => (
                <td key={k} className="py-1.5 pl-2">
                  <TextInput
                    aria-label={`${ADVANCE_TYPE_LABELS[t]} ${k === "min" ? "lower" : "upper"} limit`}
                    inputMode="numeric"
                    autoComplete="off"
                    className="px-2.5 tabular-nums"
                    aria-invalid={bad.includes(t) || undefined}
                    disabled={limits.isLoading}
                    value={value(t, k)}
                    onChange={(e) => setEdits({ ...edits, [limitKey(t, k)]: e.target.value.replace(/[^\d]/g, "") })}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">Changes apply to new requests. Requests already waiting for payment keep their amount.</p>
    </SheetForm>
  );
}

/** Accounts: pay from the company account and record the UTR. */
export function PayAdvanceDialog({ advance, onClose }: { advance: AdvanceItem; onClose: () => void }) {
  const invalidate = useInvalidateAdvances();
  const f = useFormState({ paymentReference: "", paymentMode: "bank_transfer", paidOn: localToday() });
  const pay = useMutation({
    mutationFn: () => api<AdvanceItem>(`/advances/${advance.id}/pay`, { method: "POST", body: { ...f.values, paymentReference: f.values.paymentReference.trim(), version: advance.version } }),
    onSuccess: (a) => {
      invalidate();
      toast.success(`${a.code} paid · ${formatMoney(a.amount)} to ${payeeName(a)}`);
      onClose();
    },
    onError: f.fail,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Pay {formatMoney(advance.amount)} to {payeeName(advance)}
          </DialogTitle>
          <DialogDescription>
            {ADVANCE_TYPE_LABELS[advance.type]} advance {advance.code}
            {advance.vehicle ? ` · ${advance.vehicle.registrationNumber}` : ""}
            {Number(advance.payeeMonthTotal) > 0 ? ` · already paid ${formatMoney(advance.payeeMonthTotal)} this month` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            pay.mutate();
          }}
        >
          <BankDetails advance={advance} />
          {f.formError && (
            <p role="alert" className="rounded-lg bg-destructive/8 px-3 py-2 text-sm text-status-critical">
              {f.formError}
            </p>
          )}
          <Field label="UTR / payment reference" error={f.errors.paymentReference}>
            {(id) => <TextInput id={id} autoFocus value={f.values.paymentReference} onChange={f.set("paymentReference")} placeholder="From the bank / UPI app" />}
          </Field>
          <FormRow>
            <Field label="Paid by" error={f.errors.paymentMode}>
              {(id) => (
                <NativeSelect id={id} value={f.values.paymentMode} onChange={f.set("paymentMode")}>
                  <option value="bank_transfer">Bank transfer</option>
                  <option value="upi">UPI</option>
                  <option value="cash">Cash</option>
                </NativeSelect>
              )}
            </Field>
            <Field label="Paid on" error={f.errors.paidOn}>
              {(id) => <TextInput id={id} type="date" max={localToday()} value={f.values.paidOn} onChange={f.set("paidOn")} />}
            </Field>
          </FormRow>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pay.isPending || f.values.paymentReference.trim().length < 4}>
              {pay.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Mark paid
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Reject (accounts) or cancel (the requester) a request that is still waiting. */
export function CloseAdvanceDialog({ advance, mode, onClose }: { advance: AdvanceItem; mode: "reject" | "cancel"; onClose: () => void }) {
  const invalidate = useInvalidateAdvances();
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => api<AdvanceItem>(`/advances/${advance.id}/${mode}`, { method: "POST", body: mode === "reject" ? { reason: reason.trim(), version: advance.version } : { version: advance.version } }),
    onSuccess: (a) => {
      invalidate();
      toast.success(`${a.code} ${mode === "reject" ? "rejected" : "cancelled"}`);
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "reject" ? "Reject" : "Cancel"} {advance.code}?</DialogTitle>
          <DialogDescription>
            {formatMoney(advance.amount)} {ADVANCE_TYPE_LABELS[advance.type].toLowerCase()} advance for {payeeName(advance)}.{" "}
            {mode === "reject" ? "Operations will see the reason." : "Use this when the request is no longer needed."}
          </DialogDescription>
        </DialogHeader>
        {mode === "reject" && (
          <Field label="Reason">
            {(id) => <TextInput id={id} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Already given in cash" />}
          </Field>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="destructive" disabled={m.isPending || (mode === "reject" && reason.trim().length < 3)} onClick={() => m.mutate()}>
            {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
            {mode === "reject" ? "Reject" : "Cancel request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
