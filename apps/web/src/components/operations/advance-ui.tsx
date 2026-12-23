"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ADVANCE_TYPE_LABELS,
  ADVANCE_TYPES,
  type AdvanceAccount,
  type AdvanceItem,
  type AdvanceLimits,
  type AdvanceSettings,
  type AdvanceType,
  type DriverBankAccount,
  type LaneCosts,
  type Page,
  type TripListItem,
} from "@vms/contracts";
import { Ban, CheckCircle2, Clock, Copy, Loader2, UserRound, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, FormError, NativeSelect, TextInput } from "@/components/common/field";
import { SearchSelect } from "@/components/common/search-select";
import { Segmented } from "@/components/common/status";
import { FormDialog } from "@/components/common/form-dialog";
import { FormRow, SheetForm } from "@/components/common/sheet-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { prefetchOptions, useDriverOptions, useTenantKey, useVehicleOptions } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney, formatMoneyExact, formatPhone } from "@/lib/format";
import { useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";
import { useAttemptKey } from "@/lib/use-attempt-key";

export const ADVANCE_STATUS = {
  requested: { label: "Waiting for payment", icon: Clock, cls: "tone-warning" },
  paid: { label: "Paid", icon: CheckCircle2, cls: "tone-good" },
  rejected: { label: "Rejected", icon: XCircle, cls: "tone-critical" },
  cancelled: { label: "Cancelled", icon: Ban, cls: "tone-neutral" },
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
    void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
    void qc.invalidateQueries({ queryKey: [tenant, "vehicle"] });
    // the driver's own account page and the dashboard's advance figures
    void qc.invalidateQueries({ queryKey: [tenant, "account"] });
    void qc.invalidateQueries({ queryKey: [tenant, "dashboard"] });
  };
}

export function useAdvanceLimits() {
  const tenant = useTenantKey();
  // One request and one cache entry for both hooks: the limits are part of the settings.
  return useQuery({ queryKey: [tenant, "advances", "settings"], queryFn: () => api<AdvanceSettings>("/advances/settings"), staleTime: 5 * 60_000, select: (s): AdvanceLimits => s.limits });
}

export function useAdvanceSettings() {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, "advances", "settings"], queryFn: () => api<AdvanceSettings>("/advances/settings"), staleTime: 5 * 60_000 });
}

const ACTIVE_DRIVERS = { status: "active" } as const;
const ACTIVE_VEHICLES = { lifecycle: "active" } as const;

/** Load the drivers and vehicles in the background (Advances page), so the request form opens ready. */
export function usePrefetchAdvanceForm(enabled: boolean) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    prefetchOptions(qc, tenant, "drivers", ACTIVE_DRIVERS);
    prefetchOptions(qc, tenant, "vehicles", ACTIVE_VEHICLES);
  }, [enabled, qc, tenant]);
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
 * Accounts can record the payment in the same step when the money has already gone. The request
 * is reviewed before it is sent; sending it is not a payment until accounts record the UTR.
 */
export function AdvanceRequestSheet({ open, onOpenChange, preset }: { open: boolean; onOpenChange: (o: boolean) => void; preset?: AdvancePreset }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateAdvances();
  const limits = useAdvanceLimits();
  const can = useCan();
  const payer = can("advance.pay");
  const [payeeMode, setPayeeMode] = useState<"driver" | "other">("driver");
  const [paidNow, setPaidNow] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const f = useFormState({
    driverId: preset?.driverId ?? "",
    vehicleId: preset?.vehicleId ?? "",
    tripId: preset?.tripId ?? "",
    payeeName: "",
    type: (preset?.type ?? "trip") as string,
    amount: "",
    requestDate: localToday(),
    narration: "",
    paymentReference: "",
    paymentMode: "bank_transfer",
    paidOn: localToday(),
  });
  const drivers = useDriverOptions(ACTIVE_DRIVERS, { selectedId: f.values.driverId || null });
  const vehicles = useVehicleOptions(ACTIVE_VEHICLES, { selectedId: f.values.vehicleId || null });
  const trips = useQuery({
    queryKey: [tenant, "trips", "for-advance", f.values.vehicleId],
    queryFn: async () => (await api<Page<TripListItem>>("/trips", { query: { vehicleId: f.values.vehicleId, view: "all", limit: 8 } })).items,
    enabled: !!f.values.vehicleId,
    staleTime: 30_000,
  });
  const attempt = useAttemptKey();
  // The sheet stays mounted between openings: each opening is a new save attempt.
  useEffect(() => {
    if (open) attempt.reset();
  }, [open, attempt]);
  const save = useMutation({
    mutationFn: () =>
      api<AdvanceItem>("/advances", {
        method: "POST",
        body: {
          ...(payeeMode === "driver" ? { driverId: f.values.driverId || undefined } : { payeeName: f.values.payeeName.trim() || undefined }),
          vehicleId: f.values.vehicleId || undefined,
          tripId: f.values.tripId || undefined,
          type: f.values.type,
          amount: Number(f.values.amount),
          requestDate: f.values.requestDate,
          narration: f.values.narration.trim() || undefined,
          ...(payer && paidNow
            ? { payment: { paymentReference: f.values.paymentReference.trim(), paymentMode: f.values.paymentMode, paidOn: f.values.paidOn } }
            : {}),
        },
        idempotencyKey: attempt.get(),
      }),
    onSuccess: (a) => {
      attempt.settle();
      invalidate();
      toast.success(a.status === "paid" ? `${a.code} paid · ${formatMoney(a.amount)} to ${payeeName(a)}` : `${a.code} requested · ${formatMoney(a.amount)} for ${payeeName(a)}`);
      onOpenChange(false);
    },
    onError: (e) => {
      attempt.settle(e);
      setReviewing(false);
      f.fail(e);
    },
  });

  const limit = limits.data?.[f.values.type as AdvanceType];
  const amount = Number(f.values.amount);
  const tooFine = Math.round(amount * 100) / 100 !== amount && !Number.isNaN(amount);
  const outOfRange = !!limit && !!f.values.amount && (amount < limit.min || amount > limit.max);
  const driver = drivers.items.find((d) => d.id === f.values.driverId);
  const vehicle = vehicles.items.find((v) => v.id === f.values.vehicleId);
  const trip = trips.data?.find((t) => t.id === f.values.tripId);
  // The lane of the trip (chosen, else the vehicle's open trip): what is usually paid on it, from one
  // source — /trips/lane-costs (the rate card where it has the lane, else earlier trips from the sheets).
  const laneTrip = trip ?? trips.data?.find((t) => ["assigned", "dispatched", "running", "arrived"].includes(t.status));
  const laneField = f.values.type === "trip" ? "tripAdvance" : f.values.type === "loading" ? "loading" : f.values.type === "unloading" ? "unloading" : null;
  const laneCosts = useQuery({
    queryKey: [tenant, "trips", "lane-costs", laneTrip?.origin.name, laneTrip?.destination.name, laneTrip?.customer?.id],
    queryFn: () =>
      api<LaneCosts>("/trips/lane-costs", {
        query: { origin: laneTrip!.origin.name, destination: laneTrip!.destination.name, ...(laneTrip!.customer ? { customerId: laneTrip!.customer.id } : {}) },
      }),
    enabled: !!laneTrip && !!laneField,
    staleTime: 60_000,
  });
  const laneCharge = laneField ? laneCosts.data?.charges.find((c) => c.key === laneField) : undefined;
  const laneAmount = Number(laneCharge?.amount ?? 0) || null;
  const laneSource = laneCharge?.source === "rate_card" ? "Rate card" : laneCharge?.source === "all_trips" ? "Usual per trip" : "Usual";
  const [amountTyped, setAmountTyped] = useState(false);
  useEffect(() => {
    if (!amountTyped && laneAmount) f.setValue("amount", String(laneAmount));
    // f.setValue is stable enough for this one-way fill; re-run only when the lane figure changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laneAmount, amountTyped]);
  const recipient = payeeMode === "driver" ? driver?.name : f.values.payeeName.trim();
  const readyToReview = !!recipient && amount > 0 && !outOfRange && !tooFine && (!paidNow || f.values.paymentReference.trim().length >= 4);

  if (reviewing) {
    const rows: [string, string][] = [
      ["Paid to", `${recipient}${driver ? ` · ${formatPhone(driver.phone)}` : ""}`],
      ["Type", ADVANCE_TYPE_LABELS[f.values.type as AdvanceType]],
      ["Amount", formatMoneyExact(String(amount))],
      ["Date", formatDate(f.values.requestDate)],
      ["Vehicle", vehicle?.registrationNumber ?? "—"],
      ["Trip", (() => {
        const t = trip ?? laneTrip;
        return t ? [t.code, t.lrNumber && `LR ${t.lrNumber}`, `${t.origin.short} → ${t.destination.short}`, !trip && "open trip"].filter(Boolean).join(" · ") : "—";
      })()],
      ...(f.values.narration.trim() ? ([["Note", f.values.narration.trim()]] as [string, string][]) : []),
      ...(paidNow
        ? ([
            ["Payment", `${f.values.paymentMode === "upi" ? "UPI" : f.values.paymentMode === "cash" ? "Cash" : "Bank transfer"} on ${formatDate(f.values.paidOn)}`],
            ["UTR / ref.", f.values.paymentReference.trim()],
          ] as [string, string][])
        : []),
    ];
    return (
      <FormDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Check and confirm"
        description={paidNow ? "This records an advance that has already been paid." : "Accounts see it in their payment list. It is not paid until they record the UTR."}
        submitLabel={paidNow ? "Confirm — record as paid" : "Confirm — send request"}
        busy={save.isPending}
        error={f.formError}
        onSubmit={() => save.mutate()}
      >
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl bg-surface-inset p-4 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className={cn("min-w-0 break-words", k === "Amount" && "text-base font-semibold")}>{v}</dd>
            </div>
          ))}
        </dl>
        <Button type="button" variant="outline" className="justify-self-start" onClick={() => setReviewing(false)}>
          Change something
        </Button>
      </FormDialog>
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="New advance"
      description="Check the details on the next step before it is sent."
      submitLabel="Review"
      busy={save.isPending}
      error={f.formError}
      onSubmit={() => {
        if (readyToReview) {
          f.clearErrors();
          setReviewing(true);
        } else f.fail(new Error(!recipient ? "Choose who is paid." : !amount ? "Enter an amount." : outOfRange ? "The amount is outside the allowed range." : tooFine ? "Enter an amount with up to 2 decimals." : "Enter the UTR / payment reference."));
      }}
    >
      <Segmented
        label="Paid to"
        value={payeeMode}
        onChange={setPayeeMode}
        className="grid w-full grid-cols-2 [&>button]:h-auto [&>button]:min-h-9 [&>button]:justify-center [&>button]:py-1.5 [&>button]:text-center [&>button]:whitespace-normal"
        options={[
          { value: "driver", label: "Driver" },
          { value: "other", label: "Someone else (clerk, workshop…)" },
        ]}
      />
      {payeeMode === "driver" ? (
        <>
          <FormRow>
            <Field label="Vehicle" error={f.errors.vehicleId} hint={vehicle ? undefined : "Pick the vehicle: its driver fills in"}>
              {(id) => (
                <SearchSelect
                  id={id}
                  value={f.values.vehicleId}
                  loading={vehicles.isLoading}
                  clearable
                  placeholder="Vehicle number"
                  searchPlaceholder="Vehicle number, e.g. 2165"
                  onSearch={vehicles.setSearch}
                  footnote={vehicles.footnote}
                  options={vehicles.items.map((v) => ({
                    value: v.id,
                    label: v.registrationNumber,
                    hint: [v.currentTrip?.driver?.name ?? v.driver?.name ?? "No driver", v.currentTrip ? v.currentTrip.code : null].filter(Boolean).join(" · "),
                  }))}
                  onChange={(v) => {
                    f.setValue("vehicleId", v);
                    f.setValue("tripId", "");
                    // the driver on the vehicle's trip (may be a replacement), else its regular driver
                    const veh = vehicles.items.find((x) => x.id === v);
                    const d = veh?.currentTrip?.driver ?? veh?.driver;
                    f.setValue("driverId", d?.id ?? "");
                  }}
                />
              )}
            </Field>
            <Field label="Driver" error={f.errors.driverId} hint={vehicle && !driver ? "This vehicle has no driver: choose one" : undefined}>
              {(id) => (
                <SearchSelect
                  id={id}
                  value={f.values.driverId}
                  loading={drivers.isLoading}
                  invalid={!!f.errors.driverId}
                  placeholder="Search name or phone"
                  onSearch={drivers.setSearch}
                  footnote={drivers.footnote}
                  options={drivers.items.map((d) => ({ value: d.id, label: d.name, hint: [formatPhone(d.phone), d.vehicle?.registrationNumber].filter(Boolean).join(" · ") }))}
                  onChange={(v) => {
                    f.setValue("driverId", v);
                    const d = drivers.items.find((x) => x.id === v);
                    if (d?.vehicle && !f.values.vehicleId) f.setValue("vehicleId", d.vehicle.id);
                  }}
                />
              )}
            </Field>
          </FormRow>
          {driver && (
            <div className="flex min-w-0 items-center gap-3 rounded-2xl bg-surface-inset px-4 py-3 text-sm">
              <UserRound className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{driver.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {[formatPhone(driver.phone), driver.code, vehicle?.currentTrip?.driver?.id === driver.id ? `on ${vehicle.currentTrip.code}` : vehicle?.driver?.id === driver.id ? "regular driver" : null]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <a href={`tel:${driver.phone}`} className="shrink-0 rounded-full px-3 py-1.5 text-xs font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">
                Call
              </a>
            </div>
          )}
        </>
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
          hint={[
            laneAmount && laneTrip ? `${laneSource} for ${laneTrip.origin.short} → ${laneTrip.destination.short}: ${formatMoney(String(laneAmount))}` : null,
            limit ? `Allowed ${formatMoney(String(limit.min))} – ${formatMoney(String(limit.max))}` : null,
          ]
            .filter(Boolean)
            .join(" · ") || undefined}
        >
          {(id, describedBy) => (
            <TextInput
              id={id}
              aria-describedby={describedBy}
              aria-invalid={outOfRange || !!f.errors.amount}
              inputMode="decimal"
              value={f.values.amount}
              onChange={(e) => {
                setAmountTyped(true);
                f.set("amount")(e);
              }}
              placeholder="1500"
            />
          )}
        </Field>
      </FormRow>
      <FormRow>
        <Field label="Date" error={f.errors.requestDate}>
          {(id) => <TextInput id={id} type="date" value={f.values.requestDate} max={localToday()} onChange={f.set("requestDate")} />}
        </Field>
        <Field label="Trip (optional)" error={f.errors.tripId} hint={f.values.vehicleId ? "Left empty: the vehicle's open trip" : "Pick a vehicle first"}>
          {(id) => (
            <NativeSelect id={id} value={f.values.tripId} onChange={f.set("tripId")} disabled={!f.values.vehicleId}>
              <option value="">{f.values.vehicleId ? "Open trip of the vehicle" : "—"}</option>
              {(trips.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {[t.code, t.lrNumber && `LR ${t.lrNumber}`, t.destination.short].filter(Boolean).join(" · ")}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      </FormRow>
      <Field label="Note (optional)" error={f.errors.narration}>
        {(id) => <TextInput id={id} value={f.values.narration} onChange={f.set("narration")} placeholder="e.g. Unloading at Salem FDC" />}
      </Field>
      {payer && (
        <div className="grid gap-3 rounded-xl bg-surface-inset p-4">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={paidNow} onChange={(e) => setPaidNow(e.target.checked)} />
            Already paid — record the payment now
          </label>
          {paidNow && (
            <FormRow>
              <Field label="UTR / payment reference" error={f.errors["payment.paymentReference"] ?? f.errors.paymentReference}>
                {(id) => <TextInput id={id} value={f.values.paymentReference} onChange={f.set("paymentReference")} placeholder="From the bank / UPI app" />}
              </Field>
              <Field label="Paid by" error={f.errors["payment.paymentMode"]}>
                {(id) => (
                  <NativeSelect id={id} value={f.values.paymentMode} onChange={f.set("paymentMode")}>
                    <option value="bank_transfer">Bank transfer</option>
                    <option value="upi">UPI</option>
                    <option value="cash">Cash</option>
                  </NativeSelect>
                )}
              </Field>
              <Field label="Paid on" error={f.errors["payment.paidOn"]}>
                {(id) => <TextInput id={id} type="date" min={f.values.requestDate} max={localToday()} value={f.values.paidOn} onChange={f.set("paidOn")} />}
              </Field>
            </FormRow>
          )}
        </div>
      )}
    </FormDialog>
  );
}

function CopyValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="num truncate text-sm">{value}</p>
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
  if (!advance.driver) return <p className="rounded-2xl bg-surface-inset px-4 py-3 text-[0.8125rem] text-ink-3">Not a fleet driver — pay as agreed with {advance.payeeName}.</p>;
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
      <div className="grid gap-2 rounded-xl bg-surface-inset p-4">
        {bank.recentChange && (
          <p role="status" className="tone-warning rounded-xl px-3 py-2 text-[0.8125rem]">
            Bank details changed on {new Date(bank.recentChange.at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}
            {bank.recentChange.by ? ` by ${bank.recentChange.by}` : ""} (was ••••{bank.recentChange.previousLast4}). Confirm the new account with the driver before paying.
          </p>
        )}
        <CopyValue label="Account holder" value={bank.accountName} />
        <CopyValue label="Account number" value={bank.accountNumber} />
        <CopyValue label="IFSC" value={bank.ifsc} />
        {bank.bankName && <p className="text-xs text-muted-foreground">{bank.bankName}</p>}
        {canEdit && (
          <button type="button" className="justify-self-start text-[0.8125rem] font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={() => setEditing(true)}>
            Change bank details
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-3 rounded-xl bg-surface-inset p-4">
      <p className="text-[0.8125rem] text-ink-3">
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
          {(id) => <TextInput id={id} className="" value={f.values.ifsc} onChange={f.set("ifsc")} placeholder="SBIN0001234" />}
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

/**
 * Lower and upper amount per advance type (the server refuses a request outside its range), which
 * types are settled afterwards, and from which day settlement is tracked.
 */
export function AdvanceLimitsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const settings = useAdvanceSettings();
  const limits = { data: settings.data?.limits, isLoading: settings.isLoading };
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [settleEdits, setSettleEdits] = useState<Partial<Record<AdvanceType, boolean>>>({});
  const [settleFrom, setSettleFrom] = useState<string | null>(null);
  const settle = (t: AdvanceType) => settleEdits[t] ?? limits.data?.[t].settle ?? false;
  const value = (t: AdvanceType, k: "min" | "max") => edits[limitKey(t, k)] ?? String(limits.data?.[t][k] ?? "");
  const bad = !limits.data ? [] : ADVANCE_TYPES.filter((t) => {
    const [lo, hi] = [value(t, "min"), value(t, "max")];
    return lo.trim() === "" || hi.trim() === "" || !(Number(lo) >= 0) || !(Number(hi) > 0) || Number(lo) > Number(hi);
  });
  const save = useMutation({
    mutationFn: () =>
      api<AdvanceSettings>("/advances/settings", {
        method: "PUT",
        body: {
          limits: Object.fromEntries(ADVANCE_TYPES.map((t) => [t, { min: Number(value(t, "min")), max: Number(value(t, "max")), settle: settle(t) }])),
          ...(settleFrom ? { settleFrom } : {}),
        },
      }),
    onSuccess: (st) => {
      qc.setQueryData([tenant, "advances", "settings"], st);
      void qc.invalidateQueries({ queryKey: [tenant, "advances"] });
      toast.success("Advance settings saved");
      setEdits({});
      setSettleEdits({});
      setSettleFrom(null);
      onOpenChange(false);
    },
  });
  const close = (o: boolean) => {
    if (!o) {
      setEdits({});
      setSettleEdits({});
      setSettleFrom(null);
    }
    onOpenChange(o);
  };
  return (
    <SheetForm
      open={open}
      onOpenChange={close}
      title="Advance limits and settlement"
      description="A request below the lower or above the upper amount for its type is refused. Types marked Settle carry a balance after payment until it is settled or returned."
      submitLabel="Save"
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
            <th scope="col" className="pb-1 pl-2 text-center font-medium">Settle</th>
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
                    className="num px-3"
                    aria-invalid={bad.includes(t) || undefined}
                    disabled={limits.isLoading}
                    value={value(t, k)}
                    onChange={(e) => setEdits({ ...edits, [limitKey(t, k)]: e.target.value.replace(/[^\d]/g, "") })}
                  />
                </td>
              ))}
              <td className="py-1.5 pl-2 text-center">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--primary)]"
                  aria-label={`${ADVANCE_TYPE_LABELS[t]} advances need settlement`}
                  disabled={limits.isLoading}
                  checked={settle(t)}
                  onChange={(e) => setSettleEdits({ ...settleEdits, [t]: e.target.checked })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">Changes apply to new requests. Requests already waiting for payment keep their amount.</p>
      <Field
        label="Track settlement from"
        hint="Advances paid before this day count as settled (history from before the app). Move it back to settle older advances here too."
      >
        {(id, d) => (
          <TextInput id={id} aria-describedby={d} type="date" className="sm:w-48" max={localToday()} value={settleFrom ?? settings.data?.settleFrom ?? ""} onChange={(e) => setSettleFrom(e.target.value)} />
        )}
      </Field>
    </SheetForm>
  );
}

/** Accounts: pay from the company account and record the UTR. */
export function PayAdvanceDialog({ advance, onClose }: { advance: AdvanceItem; onClose: () => void }) {
  const invalidate = useInvalidateAdvances();
  const tenant = useTenantKey();
  const f = useFormState({ paymentReference: "", paymentMode: "bank_transfer", paidOn: localToday() });
  const [deductText, setDeductText] = useState<string | null>(null);
  // What this driver still owes from earlier advances (trips settled with money left): offered as a deduction.
  const driverId = advance.driver?.id ?? null;
  const owed = useQuery({
    queryKey: [tenant, "advances", "driver-owes", driverId],
    enabled: !!driverId,
    queryFn: () => api<AdvanceAccount>(`/drivers/${driverId}/account`),
    select: (a) => Math.max(0, Math.round((Number(a.totals.outstanding) - Number(a.totals.pending)) * 100) / 100),
  });
  const owedNow = (owed.data ?? 0) > 0 ? Math.min(owed.data ?? 0, Number(advance.amount)) : 0;
  // Pre-filled with what is owed (capped at the advance); finance sees and can change it before saving.
  const deductValue = deductText ?? String(owedNow || "");
  const deduct = Math.max(0, Number(deductValue) || 0);
  const pay = useMutation({
    mutationFn: () => api<AdvanceItem>(`/advances/${advance.id}/pay`, { method: "POST", body: { paymentReference: f.values.paymentReference.trim(), paymentMode: f.values.paymentMode, paidOn: f.values.paidOn, ...(deduct > 0 ? { deduct } : {}), version: advance.version } }),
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
            Pay {formatMoneyExact(advance.amount)} to {payeeName(advance)}
          </DialogTitle>
          <DialogDescription>
            {ADVANCE_TYPE_LABELS[advance.type]} advance {advance.code}
            {advance.vehicle ? ` · ${advance.vehicle.registrationNumber}` : ""}
            {Number(advance.payeeMonthTotal) > 0 ? ` · already paid ${formatMoney(advance.payeeMonthTotal)} this month` : ""}
            <span className="mt-1 block text-xs">Mark paid records a payment you have already made (enter its UTR). It does not send money.</span>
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
            <FormError>
              {f.formError}
            </FormError>
          )}
          {owedNow > 0 && (
            <div className="rounded-lg border border-status-warning/40 bg-status-warning/10 p-3 text-sm" data-testid="pay-deduction">
              <p className="font-medium">
                {advance.driver?.name ?? "This driver"} still owes {formatMoneyExact(String(owed.data))} from earlier advances.
              </p>
              <p className="mt-1 text-xs text-muted-foreground">It is taken from this payment, oldest advance first, so the company does not lose it. Change the amount, or set 0 to pay in full.</p>
              <Field label="Deduct from this payment (₹)" error={f.errors.deduct}>
                {(id) => <TextInput id={id} inputMode="decimal" value={deductValue} onChange={(e) => setDeductText(e.target.value)} />}
              </Field>
              <p className="mt-1 text-sm">
                Send the driver <span className="num font-semibold">{formatMoneyExact(String(Math.max(0, Number(advance.amount) - deduct)))}</span>
              </p>
            </div>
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
