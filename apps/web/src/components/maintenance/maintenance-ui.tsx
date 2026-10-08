"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentItem, type Page, PLAN_TEMPLATES, type PlanItem, TYRE_POSITIONS, type VehicleListItem, type WorkOrderDetail } from "@vms/contracts";
import { AlertTriangle, CheckCircle2, CircleDashed, Clock, Loader2, Plus, Trash2, Wrench, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatMoney, formatRegistration } from "@/lib/format";
import { orNull } from "@/lib/forms";

export const DUE_STATUS = {
  ok: { label: "OK", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  due_soon: { label: "Due soon", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  overdue: { label: "Overdue", icon: AlertTriangle, cls: "bg-status-critical/12 text-status-critical" },
};

export const WORK_ORDER_STATUS = {
  open: { label: "Open", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
  in_progress: { label: "In progress", icon: Wrench, cls: "bg-status-warning/15 text-status-warning" },
  completed: { label: "Completed", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  cancelled: { label: "Cancelled", icon: XCircle, cls: "bg-muted text-muted-foreground" },
};

export const CONDITION = {
  good: { label: "Good", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  fair: { label: "Fair", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
  worn: { label: "Worn", icon: AlertTriangle, cls: "bg-status-warning/15 text-status-warning" },
  replace: { label: "Replace", icon: XCircle, cls: "bg-status-critical/12 text-status-critical" },
};

const localDay = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

/** "Every 90 days or 10,000 km". */
export function intervalText(p: { intervalDays: number | null; intervalKm: number | null; intervalHours: number | null }): string {
  const parts = [p.intervalDays && `${p.intervalDays} days`, p.intervalKm && `${p.intervalKm.toLocaleString("en-IN")} km`, p.intervalHours && `${p.intervalHours} engine hours`].filter(Boolean);
  return `Every ${parts.join(" or ")}`;
}

/** "5 days overdue · in 1,200 km". */
export function dueText(p: PlanItem): string {
  const d = p.daysLeft === null ? null : p.daysLeft < 0 ? `${-p.daysLeft} days overdue` : p.daysLeft === 0 ? "due today" : `in ${p.daysLeft} days`;
  const k = p.kmLeft === null ? null : p.kmLeft < 0 ? `${Math.round(-p.kmLeft).toLocaleString("en-IN")} km overdue` : `in ${Math.round(p.kmLeft).toLocaleString("en-IN")} km`;
  return [d, k].filter(Boolean).join(" · ") || "—";
}

export function useInvalidateMaintenance() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    void qc.invalidateQueries({ queryKey: [tenant, "maintenance"] });
    void qc.invalidateQueries({ queryKey: [tenant, "finance"] });
  };
}

function useVehicles(enabled: boolean) {
  const tenant = useTenantKey();
  return useQuery({
    queryKey: [tenant, "vehicles", "list", { lifecycle: "active", picker: "maintenance" }],
    queryFn: () => api<Page<VehicleListItem>>("/vehicles", { query: { lifecycle: "active", limit: 200 } }),
    enabled,
  });
}

function VehiclePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const vehicles = useVehicles(true);
  return (
    <Field label="Vehicle">
      {(id) => (
        <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)} required>
          <option value="">Choose…</option>
          {(vehicles.data?.items ?? []).map((v) => (
            <option key={v.id} value={v.id}>
              {formatRegistration(v.registrationNumber)} · {v.vendor.name}
            </option>
          ))}
        </NativeSelect>
      )}
    </Field>
  );
}

export function PlanDialog({ vehicleId, onClose }: { vehicleId?: string; onClose: () => void }) {
  const invalidate = useInvalidateMaintenance();
  const [v, setV] = useState({ vehicleId: vehicleId ?? "", name: "", intervalDays: "", intervalKm: "", lastDoneOn: "", lastDoneKm: "", remindDays: "7", remindKm: "500" });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () =>
      api<PlanItem>("/maintenance/plans", {
        method: "POST",
        body: {
          vehicleId: v.vehicleId,
          name: v.name.trim(),
          intervalDays: v.intervalDays ? Number(v.intervalDays) : null,
          intervalKm: v.intervalKm ? Number(v.intervalKm) : null,
          lastDoneOn: v.lastDoneOn || null,
          lastDoneKm: v.lastDoneKm ? Number(v.lastDoneKm).toFixed(1) : null,
          remindDays: Number(v.remindDays || 7),
          remindKm: Number(v.remindKm || 500),
        },
      }),
    onSuccess: (p) => {
      invalidate();
      toast.success(`Plan added: next due ${p.nextDueOn ?? ""}${p.nextDueKm ? ` or at ${Number(p.nextDueKm).toLocaleString("en-IN")} km` : ""}`);
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add service plan</DialogTitle>
          <DialogDescription>Due by date or distance, whichever comes first. Reminders go out before it is due.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            save.mutate();
          }}
        >
          {!vehicleId && (
            <div className="sm:col-span-2">
              <VehiclePicker value={v.vehicleId} onChange={(id) => setV((x) => ({ ...x, vehicleId: id }))} />
            </div>
          )}
          <div className="flex flex-wrap gap-1.5 sm:col-span-2" aria-label="Templates">
            {PLAN_TEMPLATES.map((t) => (
              <button
                key={t.name}
                type="button"
                className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted"
                onClick={() => setV((x) => ({ ...x, name: t.name, intervalDays: t.intervalDays ? String(t.intervalDays) : "", intervalKm: t.intervalKm ? String(t.intervalKm) : "" }))}
              >
                {t.name}
              </button>
            ))}
          </div>
          <Field label="Name" className="sm:col-span-2">
            {(id) => <TextInput id={id} value={v.name} onChange={set("name")} required />}
          </Field>
          <Field label="Every (days)">{(id) => <TextInput id={id} inputMode="numeric" value={v.intervalDays} onChange={set("intervalDays")} />}</Field>
          <Field label="Every (km)">{(id) => <TextInput id={id} inputMode="numeric" value={v.intervalKm} onChange={set("intervalKm")} />}</Field>
          <Field label="Last done on" hint="Empty: today">
            {(id, d) => <TextInput id={id} aria-describedby={d} type="date" max={localDay()} value={v.lastDoneOn} onChange={set("lastDoneOn")} />}
          </Field>
          <Field label="Last done at (km)" hint="Empty: current odometer">
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={v.lastDoneKm} onChange={set("lastDoneKm")} />}
          </Field>
          <Field label="Remind days before">{(id) => <TextInput id={id} inputMode="numeric" value={v.remindDays} onChange={set("remindDays")} />}</Field>
          <Field label="Remind km before">{(id) => <TextInput id={id} inputMode="numeric" value={v.remindKm} onChange={set("remindKm")} />}</Field>
          {error && (
            <p className="text-sm text-status-critical sm:col-span-2" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || !v.vehicleId || !v.name.trim() || (!v.intervalDays && !v.intervalKm)}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Line = { kind: "part" | "labour"; description: string; quantity: string; unitCost: string };

/** Create or edit a work order with its parts and labour. */
export function WorkOrderDialog({ order, vehicleId, plan, kind: initialKind, onClose }: { order?: WorkOrderDetail; vehicleId?: string; plan?: PlanItem; kind?: "preventive" | "corrective"; onClose: () => void }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateMaintenance();
  const suppliers = useQuery({ queryKey: [tenant, "suppliers", "options"], queryFn: async () => (await api<Page<{ id: string; name: string }>>("/suppliers", { query: { limit: 200 } })).items, staleTime: 5 * 60_000 });
  const [v, setV] = useState({
    vehicleId: order?.vehicle.id ?? plan?.vehicle.id ?? vehicleId ?? "",
    kind: order?.kind ?? (plan ? "preventive" : (initialKind ?? "corrective")),
    priority: order?.priority ?? "normal",
    title: order?.title ?? plan?.name ?? "",
    description: order?.description ?? "",
    supplierId: order?.supplier?.id ?? "",
    scheduledOn: order?.scheduledOn ?? localDay(),
    taxAmount: order ? order.taxAmount : "",
  });
  const [lines, setLines] = useState<Line[]>(order?.lines.map((l) => ({ kind: l.kind, description: l.description, quantity: String(Number(l.quantity)), unitCost: l.unitCost })) ?? []);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const subtotal = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        priority: v.priority,
        title: v.title.trim(),
        description: orNull(v.description),
        supplierId: v.supplierId || null,
        scheduledOn: v.scheduledOn || null,
        taxAmount: (Number(v.taxAmount) || 0).toFixed(2),
        lines: lines.filter((l) => l.description.trim()).map((l) => ({ kind: l.kind, description: l.description.trim(), quantity: String(Number(l.quantity) || 1), unitCost: (Number(l.unitCost) || 0).toFixed(2) })),
      };
      return order
        ? api<WorkOrderDetail>(`/maintenance/work-orders/${order.id}`, { method: "PATCH", body: { ...body, version: order.version } })
        : api<WorkOrderDetail>("/maintenance/work-orders", { method: "POST", body: { ...body, vehicleId: v.vehicleId, kind: v.kind, planId: plan?.id ?? null } });
    },
    onSuccess: (w) => {
      invalidate();
      toast.success(order ? "Work order saved" : `Work order ${w.number} created`);
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{order ? `Edit ${order.number}` : plan ? `Work order: ${plan.name}` : "New work order"}</DialogTitle>
          <DialogDescription>Parts and labour add up to the cost, which is posted to the vehicle&apos;s P&L when the work is completed.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            save.mutate();
          }}
        >
          {!order && !plan && !vehicleId && (
            <div className="sm:col-span-2">
              <VehiclePicker value={v.vehicleId} onChange={(id) => setV((x) => ({ ...x, vehicleId: id }))} />
            </div>
          )}
          {!order && !plan && (
            <Field label="Type">
              {(id) => (
                <NativeSelect id={id} value={v.kind} onChange={(e) => setV((x) => ({ ...x, kind: e.target.value as "preventive" | "corrective" }))}>
                  <option value="corrective">Repair (corrective)</option>
                  <option value="preventive">Service (preventive)</option>
                </NativeSelect>
              )}
            </Field>
          )}
          <Field label="Priority">
            {(id) => (
              <NativeSelect id={id} value={v.priority} onChange={(e) => setV((x) => ({ ...x, priority: e.target.value as typeof v.priority }))}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent (vehicle off road)</option>
              </NativeSelect>
            )}
          </Field>
          <Field label="Title" className="sm:col-span-2">
            {(id) => <TextInput id={id} value={v.title} onChange={set("title")} required placeholder="Clutch plate replacement" />}
          </Field>
          <Field label="Workshop">
            {(id) => (
              <NativeSelect id={id} value={v.supplierId} onChange={set("supplierId")}>
                <option value="">In-house</option>
                {(suppliers.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Scheduled on">{(id) => <TextInput id={id} type="date" value={v.scheduledOn} onChange={set("scheduledOn")} />}</Field>
          <Field label="Notes" className="sm:col-span-2">
            {(id) => <TextInput id={id} value={v.description} onChange={set("description")} />}
          </Field>
          <fieldset className="grid gap-2 sm:col-span-2">
            <legend className="mb-1 text-sm font-medium">Parts and labour</legend>
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-[6.5rem_1fr_4.5rem_6.5rem_auto] items-center gap-2">
                <NativeSelect aria-label="Kind" value={l.kind} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, kind: e.target.value as Line["kind"] } : x)))}>
                  <option value="part">Part</option>
                  <option value="labour">Labour</option>
                </NativeSelect>
                <TextInput aria-label="Description" value={l.description} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                <TextInput aria-label="Quantity" inputMode="decimal" value={l.quantity} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
                <TextInput aria-label="Unit cost" inputMode="decimal" value={l.unitCost} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, unitCost: e.target.value } : x)))} />
                <Button type="button" size="icon" variant="ghost" aria-label="Remove line" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                  <Trash2 aria-hidden />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setLines((ls) => [...ls, { kind: "part", description: "", quantity: "1", unitCost: "" }])}>
                <Plus aria-hidden /> Part
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setLines((ls) => [...ls, { kind: "labour", description: "Labour", quantity: "1", unitCost: "" }])}>
                <Plus aria-hidden /> Labour
              </Button>
              <span className="ml-auto text-sm text-muted-foreground">Subtotal {formatMoney(subtotal.toFixed(2))}</span>
            </div>
          </fieldset>
          <Field label="GST (₹)">{(id) => <TextInput id={id} inputMode="decimal" value={v.taxAmount} onChange={set("taxAmount")} placeholder="0" />}</Field>
          {error && (
            <p className="text-sm text-status-critical sm:col-span-2" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || !v.vehicleId || v.title.trim().length < 3}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CompleteDialog({ order, onClose }: { order: WorkOrderDetail; onClose: () => void }) {
  const invalidate = useInvalidateMaintenance();
  const [v, setV] = useState({ completedOn: localDay(), odometerKm: order.odometerKm ?? "", resolution: "" });
  const m = useMutation({
    mutationFn: () => api<WorkOrderDetail>(`/maintenance/work-orders/${order.id}/action`, { method: "POST", body: { action: "complete", completedOn: v.completedOn, odometerKm: v.odometerKm ? Number(v.odometerKm).toFixed(1) : null, resolution: orNull(v.resolution), version: order.version } }),
    onSuccess: () => {
      invalidate();
      toast.success(`${order.number} completed: ${formatMoney(order.total)} posted`);
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Complete {order.number}</DialogTitle>
          <DialogDescription>
            {formatMoney(order.total)} is posted as {order.kind === "preventive" ? "maintenance" : "repairs"}
            {order.plan ? ` and the next "${order.plan.name}" is scheduled from this service` : ""}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field label="Completed on">{(id) => <TextInput id={id} type="date" max={localDay()} value={v.completedOn} onChange={(e) => setV((x) => ({ ...x, completedOn: e.target.value }))} />}</Field>
          <Field label="Odometer (km)">{(id) => <TextInput id={id} inputMode="decimal" value={v.odometerKm} onChange={(e) => setV((x) => ({ ...x, odometerKm: e.target.value }))} />}</Field>
          <Field label="Work done">{(id) => <TextInput id={id} value={v.resolution} onChange={(e) => setV((x) => ({ ...x, resolution: e.target.value }))} placeholder="Replaced and road-tested" />}</Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} disabled={m.isPending}>
            Complete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ComponentDialog({ vehicleId, component, onClose }: { vehicleId?: string; component?: ComponentItem; onClose: () => void }) {
  const invalidate = useInvalidateMaintenance();
  const [v, setV] = useState({
    vehicleId: component?.vehicle.id ?? vehicleId ?? "",
    kind: component?.kind ?? ("tyre" as "tyre" | "battery"),
    position: component?.position ?? "FL",
    serialNumber: component?.serialNumber ?? "",
    brand: component?.brand ?? "",
    installedOn: component?.installedOn ?? localDay(),
    installedKm: component?.installedKm ?? "",
    cost: component?.cost ?? "",
    condition: component?.condition ?? "good",
    treadMm: component?.treadMm ?? "",
    removedOn: localDay(),
    removedKm: "",
  });
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () =>
      component
        ? api(`/maintenance/components/${component.id}`, {
            method: "PATCH",
            body: { condition: v.condition, treadMm: v.treadMm ? Number(v.treadMm).toFixed(1) : null, ...(removing ? { remove: { removedOn: v.removedOn, removedKm: v.removedKm ? Number(v.removedKm).toFixed(1) : null } } : {}), version: component.version },
          })
        : api("/maintenance/components", {
            method: "POST",
            body: {
              vehicleId: v.vehicleId,
              kind: v.kind,
              position: v.kind === "tyre" ? v.position : null,
              serialNumber: v.serialNumber.trim(),
              brand: orNull(v.brand),
              installedOn: v.installedOn,
              installedKm: v.installedKm ? Number(v.installedKm).toFixed(1) : null,
              cost: v.cost ? Number(v.cost).toFixed(2) : null,
              condition: v.condition,
              treadMm: v.treadMm ? Number(v.treadMm).toFixed(1) : null,
            },
          }),
    onSuccess: () => {
      invalidate();
      toast.success(component ? (removing ? "Removed" : "Saved") : "Fitted");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{component ? `${component.kind === "tyre" ? "Tyre" : "Battery"} ${component.serialNumber}` : "Fit a tyre or battery"}</DialogTitle>
          <DialogDescription>Track condition and life; remove it when it is replaced.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            save.mutate();
          }}
        >
          {!component && (
            <>
              {!vehicleId && (
                <div className="sm:col-span-2">
                  <VehiclePicker value={v.vehicleId} onChange={(id) => setV((x) => ({ ...x, vehicleId: id }))} />
                </div>
              )}
              <Field label="Type">
                {(id) => (
                  <NativeSelect id={id} value={v.kind} onChange={(e) => setV((x) => ({ ...x, kind: e.target.value as "tyre" | "battery" }))}>
                    <option value="tyre">Tyre</option>
                    <option value="battery">Battery</option>
                  </NativeSelect>
                )}
              </Field>
              {v.kind === "tyre" && (
                <Field label="Position">
                  {(id) => (
                    <NativeSelect id={id} value={v.position} onChange={set("position")}>
                      {TYRE_POSITIONS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </Field>
              )}
              <Field label="Serial number">{(id) => <TextInput id={id} value={v.serialNumber} onChange={set("serialNumber")} required />}</Field>
              <Field label="Brand">{(id) => <TextInput id={id} value={v.brand} onChange={set("brand")} />}</Field>
              <Field label="Fitted on">{(id) => <TextInput id={id} type="date" value={v.installedOn} onChange={set("installedOn")} />}</Field>
              <Field label="Odometer when fitted">{(id) => <TextInput id={id} inputMode="decimal" value={v.installedKm} onChange={set("installedKm")} />}</Field>
              <Field label="Cost (₹)">{(id) => <TextInput id={id} inputMode="decimal" value={v.cost} onChange={set("cost")} />}</Field>
            </>
          )}
          <Field label="Condition">
            {(id) => (
              <NativeSelect id={id} value={v.condition} onChange={(e) => setV((x) => ({ ...x, condition: e.target.value as typeof v.condition }))}>
                {Object.entries(CONDITION).map(([k, c]) => (
                  <option key={k} value={k}>
                    {c.label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          {v.kind === "tyre" && <Field label="Tread depth (mm)">{(id) => <TextInput id={id} inputMode="decimal" value={v.treadMm} onChange={set("treadMm")} />}</Field>}
          {component?.status === "fitted" && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" checked={removing} onChange={(e) => setRemoving(e.target.checked)} /> Removed from the vehicle
            </label>
          )}
          {removing && (
            <>
              <Field label="Removed on">{(id) => <TextInput id={id} type="date" value={v.removedOn} onChange={set("removedOn")} />}</Field>
              <Field label="Odometer when removed">{(id) => <TextInput id={id} inputMode="decimal" value={v.removedKm} onChange={set("removedKm")} />}</Field>
            </>
          )}
          {error && (
            <p className="text-sm text-status-critical sm:col-span-2" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || (!component && (!v.vehicleId || v.serialNumber.trim().length < 2))}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
