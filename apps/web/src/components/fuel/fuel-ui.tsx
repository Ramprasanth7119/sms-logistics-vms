"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FuelEventItem, type FuelTransactionItem, type Page, PAYMENT_MODE_LABELS, PAYMENT_MODES, type TripListItem } from "@vms/contracts";
import { AlertTriangle, CheckCircle2, Clock, Fuel, Loader2, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { fromLocalInput, toLocalInput } from "@/components/trips/trip-time";
import { tenantTimeZone } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVehicleOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { orNull } from "@/lib/forms";
import { uploadOrQueue } from "@/lib/upload";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { SearchSelect } from "@/components/common/search-select";

export const FUEL_STATUS = {
  pending: { label: "Pending approval", icon: Clock, cls: "tone-warning" },
  approved: { label: "Approved", icon: CheckCircle2, cls: "tone-good" },
  rejected: { label: "Rejected", icon: XCircle, cls: "tone-neutral" },
};

export const FUEL_EVENT_STATUS = {
  open: { label: "Open", icon: AlertTriangle, cls: "tone-critical" },
  matched: { label: "Matched to bill", icon: CheckCircle2, cls: "tone-good" },
  explained: { label: "Explained", icon: CheckCircle2, cls: "tone-neutral" },
  confirmed: { label: "Loss confirmed", icon: XCircle, cls: "tone-critical" },
};

export function useInvalidateFuel() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    void qc.invalidateQueries({ queryKey: [tenant, "fuel"] });
    void qc.invalidateQueries({ queryKey: [tenant, "vehicle"] });
  };
}

function localNow(): string {
  return toLocalInput(new Date().toISOString(), tenantTimeZone());
}

/** Record a fuel fill, with an optional photo or PDF of the bill. */
export function FuelDialog({ vehicleId, onClose }: { vehicleId?: string; onClose: () => void }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateFuel();
  const can = useCan();
  const [v, setV] = useState({ vehicleId: vehicleId ?? "", filledAt: localNow(), litres: "", pricePerLitre: "", totalCost: "", stationName: "", odometerKm: "", paymentMode: "fleet_card", billNumber: "", notes: "" });
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  /** The server thinks this is the same fill as one already recorded; the person can confirm it is not. */
  const [possibleDuplicate, setPossibleDuplicate] = useState(false);
  const [separateFill, setSeparateFill] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const fleet = can("vehicle.read");
  const vehicles = useVehicleOptions({ lifecycle: "active" }, { selectedId: v.vehicleId || null, enabled: !vehicleId && fleet });
  // Drivers cannot list the fleet: offer the vehicles of their own trips.
  const myTrips = useQuery({
    queryKey: [tenant, "trips", "list", { view: "all", picker: "fuel" }],
    queryFn: () => api<Page<TripListItem>>("/trips", { query: { view: "all", limit: 20 } }),
    enabled: !vehicleId && !can("vehicle.read"),
  });
  const options = fleet
    ? vehicles.items.map((x) => ({ value: x.id, label: formatRegistration(x.registrationNumber), hint: x.vendor.name }))
    : [...new Map((myTrips.data?.items ?? []).filter((t) => t.vehicle).map((t) => [t.vehicle!.id, { value: t.vehicle!.id, label: formatRegistration(t.vehicle!.registrationNumber) }])).values()];
  const computed = v.litres && v.pricePerLitre ? (Number(v.litres) * Number(v.pricePerLitre)).toFixed(2) : "";
  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: async () => {
      const receiptFileId = file ? await uploadOrQueue("vehicle", v.vehicleId, file) : undefined;
      return api<FuelTransactionItem>("/fuel/transactions", {
        method: "POST",
        body: {
          vehicleId: v.vehicleId,
          filledAt: fromLocalInput(v.filledAt, tenantTimeZone()),
          litres: Number(v.litres).toFixed(2),
          pricePerLitre: v.pricePerLitre ? Number(v.pricePerLitre).toFixed(2) : null,
          totalCost: v.totalCost ? Number(v.totalCost).toFixed(2) : null,
          stationName: orNull(v.stationName),
          odometerKm: v.odometerKm ? Number(v.odometerKm).toFixed(1) : null,
          paymentMode: v.paymentMode,
          billNumber: orNull(v.billNumber),
          notes: orNull(v.notes),
          ...(separateFill ? { allowDuplicate: true } : {}),
          ...(receiptFileId ? { receiptFileId, source: "bill" } : {}),
        },
        idempotencyKey: attempt.get(),
      });
    },
    onSuccess: (saved) => {
      attempt.settle();
      invalidate();
      toast.success(saved.status === "approved" ? "Fuel recorded and approved" : saved.flags.length ? "Fuel recorded: needs a check before approval" : "Fuel recorded: waiting for approval");
      onClose();
    },
    onError: (err) => {
      attempt.settle(err);
      const fields = (err as { fieldErrors?: () => Record<string, string> }).fieldErrors?.();
      if (fields && Object.keys(fields).length) setErrors(fields);
      else setError(errorMessage(err));
      if ((err as { status?: number }).status === 409) setPossibleDuplicate(true);
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Record fuel</DialogTitle>
          <DialogDescription>Bills are checked against the tank sensor and the odometer; unusual fills wait for approval.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!v.vehicleId) return setErrors({ vehicleId: "Choose a vehicle." });
            setErrors({});
            setError(null);
            save.mutate();
          }}
        >
          {!vehicleId && (
            <Field label="Vehicle" error={errors.vehicleId} className="sm:col-span-2">
              {(id) => (
                <SearchSelect
                  id={id}
                  value={v.vehicleId}
                  onChange={(vehicleId) => setV((x) => ({ ...x, vehicleId }))}
                  loading={fleet ? vehicles.isLoading : myTrips.isLoading}
                  invalid={!!errors.vehicleId}
                  placeholder="Choose…"
                  searchPlaceholder="Vehicle number, e.g. 2165"
                  onSearch={fleet ? vehicles.setSearch : undefined}
                  footnote={fleet ? vehicles.footnote : undefined}
                  options={options}
                />
              )}
            </Field>
          )}
          <Field label="Filled at" error={errors.filledAt}>
            {(id) => <TextInput id={id} type="datetime-local" value={v.filledAt} onChange={set("filledAt")} required />}
          </Field>
          <Field label="Litres" error={errors.litres}>
            {(id) => <TextInput id={id} inputMode="decimal" value={v.litres} onChange={set("litres")} required placeholder="180" />}
          </Field>
          <Field label="Price per litre (₹)" error={errors.pricePerLitre}>
            {(id) => <TextInput id={id} inputMode="decimal" value={v.pricePerLitre} onChange={set("pricePerLitre")} placeholder="92.40" />}
          </Field>
          <Field label="Total (₹)" hint={computed ? `Calculated: ₹${computed}` : undefined} error={errors.totalCost}>
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={v.totalCost} onChange={set("totalCost")} placeholder={computed || "Optional"} />}
          </Field>
          <Field label="Odometer (km)" error={errors.odometerKm}>
            {(id) => <TextInput id={id} inputMode="decimal" value={v.odometerKm} onChange={set("odometerKm")} />}
          </Field>
          <Field label="Fuel station">{(id) => <TextInput id={id} value={v.stationName} onChange={set("stationName")} placeholder="IOCL Poonamallee" />}</Field>
          <Field label="Payment">
            {(id) => (
              <NativeSelect id={id} value={v.paymentMode} onChange={set("paymentMode")}>
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_MODE_LABELS[m]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Bill number">{(id) => <TextInput id={id} value={v.billNumber} onChange={set("billNumber")} />}</Field>
          <Field label="Receipt" hint="Photo or PDF of the bill (optional)" className="sm:col-span-2">
            {(id, d) => <input id={id} aria-describedby={d} type="file" accept="image/*,application/pdf" capture="environment" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm text-ink-3 file:mr-3 file:h-9 file:cursor-pointer file:rounded-full file:border-0 file:bg-surface-warm file:px-4 file:text-sm file:font-medium file:text-foreground" />}
          </Field>
          {error && (
            <p className="tone-critical rounded-2xl px-4 py-3 text-sm sm:col-span-2" role="alert">
              {error}
            </p>
          )}
          {possibleDuplicate && (
            <label className="tone-warning flex items-start gap-2 rounded-2xl px-4 py-3 text-sm sm:col-span-2">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={separateFill} onChange={(e) => setSeparateFill(e.target.checked)} />
              <span>Separate fill — this is not the one already recorded</span>
            </label>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || !v.vehicleId || !v.litres}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
              <Fuel aria-hidden /> Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RejectDialog({ item, onClose }: { item: FuelTransactionItem; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const invalidate = useInvalidateFuel();
  const m = useMutation({
    mutationFn: () => api(`/fuel/transactions/${item.id}/reject`, { method: "POST", body: { reason, version: item.version } }),
    onSuccess: () => {
      invalidate();
      toast.success("Fuel record rejected");
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reject fuel record</DialogTitle>
          <DialogDescription>
            {item.litres} L for {formatRegistration(item.vehicle.registrationNumber)}. The person who entered it sees the reason.
          </DialogDescription>
        </DialogHeader>
        <Field label="Reason">{(id) => <TextInput id={id} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Bill does not match the sensor" />}</Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>
            Reject
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ResolveDialog({ event, onClose }: { event: FuelEventItem; onClose: () => void }) {
  const [outcome, setOutcome] = useState<"explained" | "confirmed">("explained");
  const [resolution, setResolution] = useState("");
  const invalidate = useInvalidateFuel();
  const m = useMutation({
    mutationFn: () => api(`/fuel/events/${event.id}/resolve`, { method: "POST", body: { outcome, resolution } }),
    onSuccess: () => {
      invalidate();
      toast.success("Anomaly resolved");
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Resolve anomaly</DialogTitle>
          <DialogDescription>Record what happened. The outcome is kept for audits and driver reviews.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field label="Outcome">
            {(id) => (
              <NativeSelect id={id} value={outcome} onChange={(e) => setOutcome(e.target.value as "explained" | "confirmed")}>
                <option value="explained">Explained (legitimate reason)</option>
                <option value="confirmed">Loss confirmed (theft / leak)</option>
              </NativeSelect>
            )}
          </Field>
          <Field label="Details">{(id) => <TextInput id={id} value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="Sensor recalibrated; no fuel lost" />}</Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={resolution.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>
            Resolve
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
