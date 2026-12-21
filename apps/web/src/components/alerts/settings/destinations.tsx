"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { CHANNEL_LABELS, SEVERITY_LEVELS, type TargetItem } from "@vms/contracts";
import { Plus, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CHANNEL_ICON, SEVERITY, useInvalidateAlerts } from "@/components/alerts/alert-ui";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVehicleOptions, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SearchSelect } from "@/components/common/search-select";
import { QueryError } from "@/components/common/query-error";
import { scopeLabel } from "@/components/alerts/settings/rules";

export function TargetDialog({ target, onClose }: { target?: TargetItem; onClose: () => void }) {
  const invalidate = useInvalidateAlerts();
  const vendors = useVendorOptions();
  const [v, setV] = useState({ channel: target?.channel ?? "telegram", name: target?.name ?? "", address: target?.address ?? "", vendorId: target?.vendor?.id ?? "", vehicleId: target?.vehicle?.id ?? "", minSeverity: target?.minSeverity ?? "info", enabled: target?.enabled ?? true });
  const [error, setError] = useState<string | null>(null);
  const vehicles = useVehicleOptions({ vendorId: v.vendorId }, { selectedId: v.vehicleId || null, enabled: !!v.vendorId });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...v, vendorId: v.vendorId || null, vehicleId: v.vehicleId || null };
      return target ? api(`/notifications/targets/${target.id}`, { method: "PATCH", body: { ...body, version: target.version } }) : api("/notifications/targets", { method: "POST", body });
    },
    onSuccess: () => {
      invalidate();
      toast.success("Destination saved");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const hint = v.channel === "telegram" ? "Group or chat id, e.g. -1001234567890 (add the bot to the group first)" : v.channel === "whatsapp" ? "Number with country code, e.g. +919876543210" : "Email address";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{target ? "Edit destination" : "Add destination"}</DialogTitle>
          <DialogDescription>A Telegram group, WhatsApp number or shared mailbox. Map it to the whole organization, a truck owner or one vehicle.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            save.mutate();
          }}
        >
          <Field label="Channel">
            {(id) => (
              <NativeSelect id={id} value={v.channel} onChange={(e) => setV((x) => ({ ...x, channel: e.target.value as TargetItem["channel"] }))}>
                <option value="telegram">Telegram</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
              </NativeSelect>
            )}
          </Field>
          <Field label="Name">{(id) => <TextInput id={id} value={v.name} onChange={(e) => setV((x) => ({ ...x, name: e.target.value }))} required placeholder="Chennai control room" />}</Field>
          <Field label="Address" hint={hint} className="sm:col-span-2">
            {(id, d) => <TextInput id={id} aria-describedby={d} value={v.address} onChange={(e) => setV((x) => ({ ...x, address: e.target.value.trim() }))} required />}
          </Field>
          <Field label="Truck owner" hint="Empty: all truck owners">
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={v.vendorId} onChange={(e) => setV((x) => ({ ...x, vendorId: e.target.value, vehicleId: "" }))}>
                <option value="">All truck owners</option>
                {(vendors.data ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Vehicle">
            {(id) => (
              <SearchSelect
                  id={id}
                  value={v.vehicleId}
                  onChange={(vehicleId) => setV((x) => ({ ...x, vehicleId }))}
                  disabled={!v.vendorId}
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
          <Field label="Only alerts at least">
            {(id) => (
              <NativeSelect id={id} value={v.minSeverity} onChange={(e) => setV((x) => ({ ...x, minSeverity: e.target.value as TargetItem["minSeverity"] }))}>
                {SEVERITY_LEVELS.map((s) => (
                  <option key={s} value={s}>
                    {SEVERITY[s].label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={v.enabled} onChange={(e) => setV((x) => ({ ...x, enabled: e.target.checked }))} /> Active
          </label>
          {error && (
            <p className="text-sm text-status-critical sm:col-span-2" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || !v.name.trim() || !v.address}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Destinations() {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateAlerts();
  const [editing, setEditing] = useState<TargetItem | "new" | null>(null);
  const targets = useQuery({ queryKey: [tenant, "alerts", "targets"], queryFn: () => api<TargetItem[]>("/notifications/targets") });
  const remove = useMutation({
    mutationFn: (t: TargetItem) => api(`/notifications/targets/${t.id}`, { method: "DELETE" }),
    onSuccess: () => invalidate(),
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Panel
      title="Destinations"
      description="Where Telegram, WhatsApp and team-mailbox notifications go. Alerts use the destinations of the organization, the alert's truck owner and its vehicle."
      actions={
        can("alert.manage") ? (
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus aria-hidden /> Add destination
          </Button>
        ) : undefined
      }
      bodyClassName="p-0"
    >
      {targets.isError && !targets.data ? (
        <QueryError query={targets} what="Alert recipients" card={false} />
      ) : targets.isLoading ? (
        <Skeleton className="mx-5 mb-5 h-32 rounded-xl sm:mx-6" />
      ) : !targets.data?.length ? (
        <EmptyState icon={Send} title="No destinations" text="Add a Telegram group or WhatsApp number to receive alerts there." />
      ) : (
        <ul className="divide-y divide-border pb-2" data-testid="destinations">
          {targets.data.map((t) => {
            const Icon = CHANNEL_ICON[t.channel];
            return (
              <li key={t.id} className={cn("flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:px-6", !t.enabled && "opacity-60")}>
                <Icon className="size-5 shrink-0 text-ink-3" aria-label={CHANNEL_LABELS[t.channel]} />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium">{t.name}</p>
                  <p className="text-[0.8125rem] text-ink-3">
                    {t.address} · {scopeLabel(t)} · {SEVERITY[t.minSeverity].label} and above{!t.enabled && " · paused"}
                  </p>
                </div>
                {can("alert.manage") && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>
                      Edit
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Remove ${t.name}`} onClick={() => remove.mutate(t)}>
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing && <TargetDialog target={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}
