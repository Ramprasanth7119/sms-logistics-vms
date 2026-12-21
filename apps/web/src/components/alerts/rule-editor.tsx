"use client";

import { useMutation } from "@tanstack/react-query";
import { ALERT_TYPE_LABELS, CHANNEL_LABELS, CHANNELS, type ChannelKey, CONDITION_METRIC_LABELS, type ConditionInput, type RuleItem, SEVERITY_LEVELS } from "@vms/contracts";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useVehicleOptions, useVendorOptions } from "@/lib/api/queries";
import { useSession } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { cn, rowKey } from "@/lib/utils";
import { SEVERITY, useInvalidateAlerts } from "./alert-ui";
import { SearchSelect } from "@/components/common/search-select";

/** Threshold fields of the built-in alert types. */
export const PARAM_FIELDS: Record<string, { key: string; label: string; unit?: string; kind?: "number" | "boolean" | "events" }[]> = {
  gps_offline: [{ key: "minutes", label: "No position for", unit: "min" }],
  gps_stale: [{ key: "minutes", label: "Positions late by", unit: "min" }],
  overspeed: [
    { key: "speedKph", label: "Speed limit", unit: "km/h" },
    { key: "durationS", label: "For at least", unit: "s" },
  ],
  geofence_entry: [{ key: "restrictedOnly", label: "Only restricted zones", kind: "boolean" }],
  trip_delay: [{ key: "minutes", label: "Late by", unit: "min" }],
  trip_deviation: [{ key: "km", label: "Away from the route by", unit: "km" }],
  low_fuel: [{ key: "pct", label: "Tank below", unit: "%" }],
  driver_event: [{ key: "events", label: "Events", kind: "events" }],
  finance_event: [{ key: "overdueDays", label: "Invoice overdue by", unit: "days" }],
};

export const DRIVER_EVENT_OPTIONS = [
  { value: "sos", label: "SOS button" },
  { value: "harsh_braking", label: "Harsh braking" },
  { value: "harsh_acceleration", label: "Harsh acceleration" },
  { value: "harsh_cornering", label: "Harsh cornering" },
  { value: "tamper", label: "Tracker tampering" },
  { value: "power_cut", label: "Tracker power cut" },
];

export const ROLE_OPTIONS = [
  { value: "tenant_admin", label: "Organization admins" },
  { value: "operations_manager", label: "Operations managers" },
  { value: "fleet_manager", label: "Fleet managers" },
  { value: "finance_manager", label: "Finance managers" },
  { value: "vendor_admin", label: "Truck owner admins (their trucks)" },
  { value: "vendor_operator", label: "Truck owner operators (their trucks)" },
  { value: "viewer", label: "Viewers" },
];

/** "80 km/h for 30 s" — a rule's thresholds in a few words. */
export function describeParams(type: string, params: Record<string, unknown> | null | undefined): string {
  if (!params) return "";
  const p = params;
  switch (type) {
    case "overspeed":
      return [p.speedKph != null && `${p.speedKph} km/h`, p.durationS != null && `for ${p.durationS} s`].filter(Boolean).join(" ");
    case "gps_offline":
    case "gps_stale":
    case "trip_delay":
      return p.minutes != null ? `${p.minutes} min` : "";
    case "trip_deviation":
      return p.km != null ? `${p.km} km off route` : "";
    case "low_fuel":
      return p.pct != null ? `below ${p.pct}%` : "";
    case "document_expiry":
      return "reminder days set under Documents";
    case "finance_event":
      return p.overdueDays != null ? `${p.overdueDays} days overdue` : "";
    case "geofence_entry":
      return p.restrictedOnly === true ? "restricted zones only" : p.restrictedOnly === false ? "all geofences" : "";
    case "driver_event":
      return Array.isArray(p.events) ? `${p.events.length} event types` : "";
    default:
      return "";
  }
}

const OPS: Record<string, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "is", neq: "is not", between: "between" };

export function describeConditions(conditions: ConditionInput[] | null | undefined, forSeconds: number | null | undefined): string {
  if (!conditions?.length) return "";
  const text = conditions
    .map((c) => {
      const v = Array.isArray(c.value) ? `${c.value[0]}–${c.value[1]}` : typeof c.value === "boolean" ? (c.value ? "yes" : "no") : String(c.value);
      return `${CONDITION_METRIC_LABELS[c.metric]} ${OPS[c.op]} ${v}`;
    })
    .join(" and ");
  return forSeconds ? `${text}, for ${forSeconds} s` : text;
}

type Mode = { kind: "base"; rule: RuleItem } | { kind: "override"; parent: RuleItem; rule?: RuleItem; vehicle?: { id: string; vendorId: string; label: string } } | { kind: "custom"; rule?: RuleItem };

const inheritOr = <T,>(v: T | null | undefined) => (v === null || v === undefined ? "" : String(v));

/** Create or edit a rule, an override (blank fields inherit) or a custom rule. */
export function RuleEditor({ mode, onClose }: { mode: Mode; onClose: () => void }) {
  const invalidate = useInvalidateAlerts();
  const vendors = useVendorOptions();
  const tenantScope = useSession((s) => s.me?.membership?.scopeType === "tenant");
  const isOverride = mode.kind === "override";
  const type = mode.kind === "base" ? mode.rule.type : mode.kind === "override" ? mode.parent.type : "custom";
  const current = mode.rule;
  const base = mode.kind === "override" ? mode.parent : null;
  const [name, setName] = useState(current?.name ?? (mode.kind === "custom" ? "" : ""));
  const [enabled, setEnabled] = useState<string>(isOverride ? inheritOr(current?.enabled) : String(current?.enabled ?? true));
  const [severity, setSeverity] = useState<string>(isOverride ? (current?.severity ?? "") : (current?.severity ?? "warning"));
  const [params, setParams] = useState<Record<string, unknown>>({ ...(current?.params ?? {}) });
  const [channels, setChannels] = useState<ChannelKey[] | null>(current?.channels ?? (isOverride ? null : ["in_app"]));
  const [roles, setRoles] = useState<string[] | null>(current?.recipients?.roles ?? (isOverride ? null : ["tenant_admin", "operations_manager", "vendor_admin"]));
  const [cooldown, setCooldown] = useState(inheritOr(current?.cooldownMinutes ?? (isOverride ? null : 30)));
  const [escalate, setEscalate] = useState({ after: inheritOr(current?.escalation?.afterMinutes), roles: current?.escalation?.roles ?? ["tenant_admin"] });
  const [conditions, setConditions] = useState<ConditionInput[]>(current?.conditions ?? [{ metric: "speedKph", op: "gt", value: 60 }]);
  // Row keys kept beside the conditions (which are sent as they are).
  const [conditionKeys, setConditionKeys] = useState<string[]>(() => conditions.map(rowKey));
  const [forSeconds, setForSeconds] = useState(inheritOr(current?.forSeconds ?? 60));
  const [scope, setScope] = useState<{ vendorId: string; vehicleId: string }>(() => {
    if (mode.kind === "override" && mode.vehicle) return { vendorId: mode.vehicle.vendorId, vehicleId: mode.vehicle.id };
    return { vendorId: current?.vendor?.id ?? "", vehicleId: current?.vehicle?.id ?? "" };
  });
  const [error, setError] = useState<string | null>(null);
  const fixedScope = !!current || (mode.kind === "override" && !!mode.vehicle);
  const vehicles = useVehicleOptions({ vendorId: scope.vendorId }, { selectedId: scope.vehicleId || null, enabled: !fixedScope && !!scope.vendorId });

  const save = useMutation({
    mutationFn: async () => {
      const cleanParams = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== "" && v !== undefined));
      const body: Record<string, unknown> = {
        enabled: enabled === "" ? null : enabled === "true",
        severity: severity || null,
        params: Object.keys(cleanParams).length ? cleanParams : isOverride ? null : {},
        channels,
        recipients: roles ? { roles, userIds: current?.recipients?.userIds ?? [] } : null,
        cooldownMinutes: cooldown === "" ? null : Number(cooldown),
        escalation: escalate.after === "" ? (isOverride ? null : { afterMinutes: 0, roles: [] }) : { afterMinutes: Number(escalate.after), roles: escalate.roles },
      };
      if (mode.kind === "custom") Object.assign(body, { name: name.trim(), conditions, forSeconds: Number(forSeconds || 0), params: null });
      if (mode.kind === "base") body.name = name.trim() || undefined;
      if (current) return api<RuleItem>(`/alerts/rules/${current.id}`, { method: "PATCH", body: { ...body, version: current.version } });
      return api<RuleItem>("/alerts/rules", {
        method: "POST",
        body: { ...body, ...(mode.kind === "override" ? { parentId: mode.parent.id } : { type: "custom" }), vendorId: scope.vendorId || null, vehicleId: scope.vehicleId || null },
      });
    },
    onSuccess: () => {
      invalidate();
      toast.success("Alert rule saved");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const title = mode.kind === "base" ? `${ALERT_TYPE_LABELS[mode.rule.type]} rule` : mode.kind === "override" ? `${current ? "Edit" : "Add"} override: ${mode.parent.name}` : current ? "Edit custom rule" : "New custom rule";
  const fields = PARAM_FIELDS[type] ?? [];
  const placeholder = (k: string) => (base?.params?.[k] != null ? `${base.params[k]} (inherited)` : "");
  const toggle = <T,>(list: T[] | null, v: T, all: T[] = []) => {
    const l = list ?? [...all];
    return l.includes(v) ? l.filter((x) => x !== v) : [...l, v];
  };
  const missingScope = (mode.kind === "override" && !scope.vendorId && !scope.vehicleId) || (!tenantScope && !scope.vendorId && !current);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {isOverride
              ? "Blank fields keep the organization's setting. The vehicle level wins over the truck owner level."
              : mode.kind === "custom"
                ? "Raise an alert when all conditions hold for the time set, e.g. speed above 60 km/h while on a trip for 60 seconds."
                : (mode.rule.description ?? "")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            save.mutate();
          }}
        >
          {(mode.kind === "custom" || mode.kind === "base") && (
            <Field label="Name">{(id) => <TextInput id={id} value={name} onChange={(e) => setName(e.target.value)} required={mode.kind === "custom"} placeholder="Night driving" />}</Field>
          )}
          {!fixedScope && (mode.kind === "override" || mode.kind === "custom") && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Truck owner" hint={mode.kind === "custom" ? "Empty: every truck owner" : undefined}>
                {(id, d) => (
                  <NativeSelect id={id} aria-describedby={d} value={scope.vendorId} onChange={(e) => setScope({ vendorId: e.target.value, vehicleId: "" })} required={mode.kind === "override" || !tenantScope}>
                    <option value="">{mode.kind === "custom" ? "All truck owners" : "Choose…"}</option>
                    {(vendors.data ?? []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
              <Field label="Vehicle" hint="Empty: all the owner's trucks">
                {(id, d) => (
                  <SearchSelect
                  id={id}
                  aria-describedby={d}
                  value={scope.vehicleId}
                  onChange={(vehicleId) => setScope((s) => ({ ...s, vehicleId }))}
                  disabled={!scope.vendorId}
                  loading={vehicles.isLoading}
                  clearable
                  placeholder={"All of the owner's vehicles"}
                  searchPlaceholder="Vehicle number, e.g. 2165"
                  onSearch={vehicles.setSearch}
                  footnote={vehicles.footnote}
                  options={vehicles.items.map((x) => ({ value: x.id, label: formatRegistration(x.registrationNumber) }))}
                />
                )}
              </Field>
            </div>
          )}
          {mode.kind === "override" && mode.vehicle && <p className="text-sm text-ink-3">For vehicle {mode.vehicle.label} only.</p>}

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Status">
              {(id) => (
                <NativeSelect id={id} value={enabled} onChange={(e) => setEnabled(e.target.value)}>
                  {isOverride && <option value="">Inherit ({base?.enabled ? "on" : "off"})</option>}
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </NativeSelect>
              )}
            </Field>
            <Field label="Severity">
              {(id) => (
                <NativeSelect id={id} value={severity} onChange={(e) => setSeverity(e.target.value)}>
                  {isOverride && <option value="">Inherit ({base?.severity})</option>}
                  {SEVERITY_LEVELS.map((s) => (
                    <option key={s} value={s}>
                      {SEVERITY[s].label}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label="Repeat no sooner than" hint="Minutes before a repeat notifies again">
              {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="numeric" value={cooldown} onChange={(e) => setCooldown(e.target.value.replace(/\D/g, ""))} placeholder={isOverride ? `${base?.cooldownMinutes ?? ""} (inherited)` : "30"} />}
            </Field>
          </div>

          {fields.length > 0 && (
            <fieldset className="grid gap-3 rounded-xl bg-surface-inset px-4 pt-1 pb-4 sm:grid-cols-2">
              <legend className="pt-3 text-[0.9375rem] font-semibold">Thresholds</legend>
              {fields.map((f) =>
                f.kind === "boolean" ? (
                  <label key={f.key} className="flex items-center gap-2 text-sm sm:col-span-2">
                    <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={(params[f.key] ?? base?.params?.[f.key]) === true} onChange={(e) => setParams((p) => ({ ...p, [f.key]: e.target.checked }))} />
                    {f.label}
                  </label>
                ) : f.kind === "events" ? (
                  <div key={f.key} className="flex flex-wrap gap-x-4 gap-y-2 text-sm sm:col-span-2">
                    {DRIVER_EVENT_OPTIONS.map((o) => {
                      const list = (params.events ?? base?.params?.events ?? DRIVER_EVENT_OPTIONS.map((x) => x.value)) as string[];
                      return (
                        <label key={o.value} className="flex items-center gap-2">
                          <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={list.includes(o.value)} onChange={() => setParams((p) => ({ ...p, events: toggle(list, o.value) }))} />
                          {o.label}
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <Field key={f.key} label={`${f.label}${f.unit ? ` (${f.unit})` : ""}`}>
                    {(id) => (
                      <TextInput
                        id={id}
                        inputMode="decimal"
                        value={params[f.key] === undefined || params[f.key] === null ? "" : String(params[f.key])}
                        placeholder={placeholder(f.key)}
                        onChange={(e) => setParams((p) => ({ ...p, [f.key]: e.target.value === "" ? undefined : Number(e.target.value) }))}
                      />
                    )}
                  </Field>
                ),
              )}
            </fieldset>
          )}

          {mode.kind === "custom" && (
            <fieldset className="grid gap-2 rounded-xl bg-surface-inset px-4 pt-1 pb-4">
              <legend className="pt-3 text-[0.9375rem] font-semibold">Conditions (all must hold)</legend>
              {conditions.map((c, i) => (
                <ConditionRow
                  key={conditionKeys[i]}
                  value={c}
                  onChange={(next) => setConditions((list) => list.map((x, j) => (j === i ? next : x)))}
                  onRemove={conditions.length > 1 ? () => {
                          setConditions((list) => list.filter((_, j) => j !== i));
                          setConditionKeys((list) => list.filter((_, j) => j !== i));
                        } : undefined}
                />
              ))}
              <div className="flex flex-wrap items-end gap-3">
                <Button type="button" size="sm" variant="outline" onClick={() => {
                    setConditions((l) => [...l, { metric: "tripActive", op: "eq", value: true }]);
                    setConditionKeys((l) => [...l, rowKey()]);
                  }} disabled={conditions.length >= 6}>
                  <Plus aria-hidden /> Condition
                </Button>
                <Field label="For at least (seconds)" className="w-48">
                  {(id) => <TextInput id={id} inputMode="numeric" value={forSeconds} onChange={(e) => setForSeconds(e.target.value.replace(/\D/g, ""))} />}
                </Field>
              </div>
            </fieldset>
          )}

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-[0.9375rem] font-semibold">Notify on</legend>
            {isOverride && (
              <label className="flex items-center gap-2 text-sm text-ink-3">
                <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={channels === null} onChange={(e) => setChannels(e.target.checked ? null : (base?.channels ?? ["in_app"]))} />
                Same channels as the organization ({(base?.channels ?? []).map((c) => CHANNEL_LABELS[c]).join(", ")})
              </label>
            )}
            <div className={cn("flex flex-wrap gap-x-5 gap-y-2 text-sm", channels === null && "pointer-events-none opacity-50")}>
              {CHANNELS.map((c) => (
                <label key={c} className="flex items-center gap-2">
                  <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={(channels ?? base?.channels ?? []).includes(c)} onChange={() => setChannels(toggle(channels, c, base?.channels ?? []))} />
                  {CHANNEL_LABELS[c]}
                </label>
              ))}
            </div>
            <p className="text-[0.8125rem] text-ink-3">Telegram and WhatsApp go to the groups and numbers under Destinations; email goes to the people below and mapped mailboxes.</p>
          </fieldset>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-[0.9375rem] font-semibold">People</legend>
            {isOverride && (
              <label className="flex items-center gap-2 text-sm text-ink-3">
                <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={roles === null} onChange={(e) => setRoles(e.target.checked ? null : (base?.recipients?.roles ?? []))} />
                Same people as the organization
              </label>
            )}
            <div className={cn("grid gap-2 text-sm sm:grid-cols-2", roles === null && "pointer-events-none opacity-50")}>
              {ROLE_OPTIONS.map((r) => (
                <label key={r.value} className="flex items-center gap-2">
                  <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={(roles ?? base?.recipients?.roles ?? []).includes(r.value)} onChange={() => setRoles(toggle(roles, r.value, base?.recipients?.roles ?? []))} />
                  {r.label}
                </label>
              ))}
            </div>
          </fieldset>

          {!isOverride && (
            <fieldset className="grid gap-3 rounded-xl bg-surface-inset px-4 pt-1 pb-4 sm:grid-cols-[12rem_1fr]">
              <legend className="pt-3 text-[0.9375rem] font-semibold">Escalation</legend>
              <Field label="If not acknowledged in (min)" hint="Empty: no escalation">
                {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="numeric" value={escalate.after} onChange={(e) => setEscalate((x) => ({ ...x, after: e.target.value.replace(/\D/g, "") }))} />}
              </Field>
              <div className="flex flex-wrap content-end gap-x-4 gap-y-2 text-sm">
                {ROLE_OPTIONS.slice(0, 4).map((r) => (
                  <label key={r.value} className="flex items-center gap-2">
                    <input type="checkbox" className="size-4 accent-[var(--brand)]" disabled={escalate.after === ""} checked={escalate.roles.includes(r.value)} onChange={() => setEscalate((x) => ({ ...x, roles: toggle(x.roles, r.value) }))} />
                    {r.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {error && (
            <p className="text-sm text-status-critical" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || missingScope || (mode.kind === "custom" && !name.trim())}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConditionRow({ value, onChange, onRemove }: { value: ConditionInput; onChange: (c: ConditionInput) => void; onRemove?: () => void }) {
  const kind = value.metric === "ignition" || value.metric === "tripActive" ? "boolean" : value.metric === "motion" ? "enum" : "number";
  const ops = kind === "number" ? ["gt", "gte", "lt", "lte", "between"] : ["eq", "neq"];
  const setMetric = (metric: ConditionInput["metric"]) => {
    const k = metric === "ignition" || metric === "tripActive" ? "boolean" : metric === "motion" ? "enum" : "number";
    onChange(k === "boolean" ? { metric, op: "eq", value: true } : k === "enum" ? { metric, op: "eq", value: "moving" } : metric === "localHour" ? { metric, op: "between", value: [22, 5] } : { metric, op: "gt", value: 0 });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect aria-label="Measure" value={value.metric} onChange={(e) => setMetric(e.target.value as ConditionInput["metric"])} className="w-44">
        {Object.entries(CONDITION_METRIC_LABELS).map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Comparison"
        value={value.op}
        onChange={(e) => {
          const op = e.target.value as ConditionInput["op"];
          onChange({ ...value, op, value: op === "between" ? [0, 0] : Array.isArray(value.value) ? value.value[0] : value.value } as ConditionInput);
        }}
        className="w-28"
      >
        {ops.map((o) => (
          <option key={o} value={o}>
            {OPS[o]}
          </option>
        ))}
      </NativeSelect>
      {kind === "boolean" ? (
        <NativeSelect aria-label="Value" value={String(value.value)} onChange={(e) => onChange({ ...value, value: e.target.value === "true" })} className="w-24">
          <option value="true">Yes</option>
          <option value="false">No</option>
        </NativeSelect>
      ) : kind === "enum" ? (
        <NativeSelect aria-label="Value" value={String(value.value)} onChange={(e) => onChange({ ...value, value: e.target.value as "moving" })} className="w-32">
          <option value="moving">Moving</option>
          <option value="idle">Idling</option>
          <option value="stopped">Stopped</option>
        </NativeSelect>
      ) : Array.isArray(value.value) ? (
        <>
          <TextInput aria-label="From" inputMode="decimal" className="w-20" value={String(value.value[0])} onChange={(e) => onChange({ ...value, value: [Number(e.target.value) || 0, (value.value as [number, number])[1]] })} />
          <span className="text-sm text-ink-3">and</span>
          <TextInput aria-label="To" inputMode="decimal" className="w-20" value={String(value.value[1])} onChange={(e) => onChange({ ...value, value: [(value.value as [number, number])[0], Number(e.target.value) || 0] })} />
        </>
      ) : (
        <TextInput aria-label="Value" inputMode="decimal" className="w-24" value={String(value.value)} onChange={(e) => onChange({ ...value, value: Number(e.target.value) || 0 })} />
      )}
      {onRemove && (
        <Button type="button" size="icon" variant="ghost" aria-label="Remove condition" onClick={onRemove}>
          <Trash2 aria-hidden />
        </Button>
      )}
    </div>
  );
}
