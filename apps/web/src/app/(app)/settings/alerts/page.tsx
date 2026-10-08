"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { CHANNEL_LABELS, type ChannelSettings, type DeliveryItem, type NotificationSettings, type Page, type RuleItem, SEVERITY_LEVELS, type TargetItem, type VehicleListItem } from "@vms/contracts";
import { BellRing, Loader2, Mail, MessageCircle, Moon, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { CHANNEL_ICON, DELIVERY_STATUS, SEVERITY, useInvalidateAlerts } from "@/components/alerts/alert-ui";
import { describeConditions, describeParams, RuleEditor } from "@/components/alerts/rule-editor";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { FilterChips, StatusPill } from "@/components/common/status";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

type Tab = "rules" | "destinations" | "channels" | "log";
type Editing = Parameters<typeof RuleEditor>[0]["mode"] | null;

function scopeLabel(r: { vendor: { name: string } | null; vehicle: { registrationNumber: string } | null }): string {
  if (r.vehicle) return `Vehicle ${formatRegistration(r.vehicle.registrationNumber)}`;
  if (r.vendor) return `Vendor ${r.vendor.name}`;
  return "All vendors";
}

function ChannelIcons({ channels }: { channels: RuleItem["channels"] }) {
  return (
    <span className="inline-flex gap-1.5 text-muted-foreground">
      {(channels ?? []).map((c) => {
        const Icon = CHANNEL_ICON[c];
        return <Icon key={c} className="size-4" aria-label={CHANNEL_LABELS[c]} />;
      })}
    </span>
  );
}

function Rules() {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateAlerts();
  const [editing, setEditing] = useState<Editing>(null);
  const rules = useQuery({ queryKey: [tenant, "alerts", "rules"], queryFn: () => api<RuleItem[]>("/alerts/rules") });
  const toggle = useMutation({
    mutationFn: (r: RuleItem) => api(`/alerts/rules/${r.id}`, { method: "PATCH", body: { enabled: !r.enabled, version: r.version } }),
    onSuccess: () => invalidate(),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (r: RuleItem) => api(`/alerts/rules/${r.id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate();
      toast.success("Removed");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const manage = can("alert.manage");
  if (rules.isLoading) return <Skeleton className="h-96" />;
  const all = rules.data ?? [];
  const bases = all.filter((r) => !r.parentId);
  const overridesOf = (id: string) => all.filter((r) => r.parentId === id);
  const section = (title: string, list: RuleItem[], description: string, action?: React.ReactNode) => (
    <Panel title={title} description={description} actions={action} bodyClassName="p-0" className="mb-3">
      {!list.length ? (
        <EmptyState icon={BellRing} title="No custom rules yet" text="Combine speed, fuel, ignition, trip and time of day into your own alert." />
      ) : (
        <ul className="divide-y divide-border" data-testid={title === "Custom rules" ? "custom-rules" : "builtin-rules"}>
          {list.map((r) => (
            <li key={r.id} className="px-4 py-2.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium">
                    {r.name}
                    {r.type === "custom" && r.vendor && <span className="ml-2 text-xs font-normal text-muted-foreground">{scopeLabel(r)}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.type === "custom" ? describeConditions(r.conditions, r.forSeconds) : describeParams(r.type, r.params) || r.description}
                    {r.cooldownMinutes ? ` · repeats after ${r.cooldownMinutes} min` : ""}
                    {r.escalation?.afterMinutes ? ` · escalates after ${r.escalation.afterMinutes} min` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <ChannelIcons channels={r.channels} />
                  {r.severity && <StatusPill styles={SEVERITY} value={r.severity} />}
                  <Switch checked={!!r.enabled} disabled={!manage || toggle.isPending} onCheckedChange={() => toggle.mutate(r)} aria-label={`${r.name} ${r.enabled ? "on" : "off"}`} />
                  {manage && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(r.type === "custom" ? { kind: "custom", rule: r } : { kind: "base", rule: r })} aria-label={`Edit ${r.name}`}>
                        <Pencil aria-hidden />
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditing({ kind: "override", parent: r })}>
                        Override
                      </Button>
                      {r.type === "custom" && (
                        <Button size="sm" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => remove.mutate(r)}>
                          <Trash2 aria-hidden />
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
              {overridesOf(r.id).length > 0 && (
                <ul className="mt-2 grid gap-1 border-l-2 border-border pl-3">
                  {overridesOf(r.id).map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-medium">{scopeLabel(o)}</span>
                      <span className="text-muted-foreground">
                        {[o.enabled === false && "off", o.enabled === true && "on", o.severity, describeParams(r.type, o.params), o.channels && `channels: ${o.channels.map((c) => CHANNEL_LABELS[c]).join(", ")}`, o.cooldownMinutes != null && `repeat ${o.cooldownMinutes} min`]
                          .filter(Boolean)
                          .join(" · ") || "no changes"}
                      </span>
                      {manage && (
                        <span className="ml-auto flex gap-1">
                          <Button size="xs" variant="ghost" onClick={() => setEditing({ kind: "override", parent: r, rule: o })}>
                            Edit
                          </Button>
                          <Button size="xs" variant="ghost" onClick={() => remove.mutate(o)}>
                            Remove
                          </Button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
  return (
    <>
      {section("Built-in alerts", bases.filter((r) => r.type !== "custom"), "Organization-wide settings. Use an override to change a rule for one vendor or vehicle.")}
      {section(
        "Custom rules",
        bases.filter((r) => r.type === "custom"),
        "Your own conditions, e.g. speed above 60 km/h on a trip for 60 seconds.",
        manage ? (
          <Button size="sm" onClick={() => setEditing({ kind: "custom" })}>
            <Plus aria-hidden /> New rule
          </Button>
        ) : undefined,
      )}
      {editing && <RuleEditor mode={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function TargetDialog({ target, onClose }: { target?: TargetItem; onClose: () => void }) {
  const tenant = useTenantKey();
  const invalidate = useInvalidateAlerts();
  const vendors = useVendorOptions();
  const [v, setV] = useState({ channel: target?.channel ?? "telegram", name: target?.name ?? "", address: target?.address ?? "", vendorId: target?.vendor?.id ?? "", vehicleId: target?.vehicle?.id ?? "", minSeverity: target?.minSeverity ?? "info", enabled: target?.enabled ?? true });
  const [error, setError] = useState<string | null>(null);
  const vehicles = useQuery({
    queryKey: [tenant, "vehicles", "list", { vendorId: v.vendorId, picker: "targets" }],
    queryFn: () => api<Page<VehicleListItem>>("/vehicles", { query: { vendorId: v.vendorId, limit: 200 } }),
    enabled: !!v.vendorId,
  });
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
          <DialogDescription>A Telegram group, WhatsApp number or shared mailbox. Map it to the whole organization, a vendor or one vehicle.</DialogDescription>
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
          <Field label="Vendor" hint="Empty: all vendors">
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={v.vendorId} onChange={(e) => setV((x) => ({ ...x, vendorId: e.target.value, vehicleId: "" }))}>
                <option value="">All vendors</option>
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
              <NativeSelect id={id} value={v.vehicleId} onChange={(e) => setV((x) => ({ ...x, vehicleId: e.target.value }))} disabled={!v.vendorId}>
                <option value="">All of the vendor&apos;s vehicles</option>
                {(vehicles.data?.items ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {formatRegistration(x.registrationNumber)}
                  </option>
                ))}
              </NativeSelect>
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
            <input type="checkbox" checked={v.enabled} onChange={(e) => setV((x) => ({ ...x, enabled: e.target.checked }))} /> Active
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

function Destinations() {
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
      description="Where Telegram, WhatsApp and team-mailbox notifications go. Alerts use the destinations of the organization, the alert's vendor and its vehicle."
      actions={
        can("alert.manage") ? (
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus aria-hidden /> Add destination
          </Button>
        ) : undefined
      }
      bodyClassName="p-0"
    >
      {targets.isLoading ? (
        <Skeleton className="m-5 h-32" />
      ) : !targets.data?.length ? (
        <EmptyState icon={Send} title="No destinations" text="Add a Telegram group or WhatsApp number to receive alerts there." />
      ) : (
        <ul className="divide-y divide-border" data-testid="destinations">
          {targets.data.map((t) => {
            const Icon = CHANNEL_ICON[t.channel];
            return (
              <li key={t.id} className={cn("flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center", !t.enabled && "opacity-60")}>
                <Icon className="size-5 shrink-0 text-muted-foreground" aria-label={CHANNEL_LABELS[t.channel]} />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium">{t.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {t.address} · {scopeLabel(t)} · {SEVERITY[t.minSeverity].label} and above{!t.enabled && " · paused"}
                  </p>
                </div>
                {can("alert.manage") && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Remove ${t.name}`} onClick={() => remove.mutate(t)}>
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

function ChannelCard({ c }: { c: ChannelSettings }) {
  const invalidate = useInvalidateAlerts();
  const [enabled, setEnabled] = useState(c.enabled);
  const [config, setConfig] = useState<Record<string, string>>(Object.fromEntries(Object.entries(c.config).map(([k, v]) => [k, String(v ?? "")])));
  const [secret, setSecret] = useState("");
  const [testTo, setTestTo] = useState("");
  const save = useMutation({
    mutationFn: () => api<ChannelSettings>(`/notifications/channels/${c.channel}`, { method: "PUT", body: { enabled, config, ...(secret ? { secret } : {}) } }),
    onSuccess: () => {
      invalidate();
      setSecret("");
      toast.success(`${CHANNEL_LABELS[c.channel]} saved`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const test = useMutation({
    mutationFn: () => api<{ ok: boolean; error: string | null }>(`/notifications/channels/${c.channel}/test`, { method: "POST", body: { address: testTo } }),
    onSuccess: (r) => (r.ok ? toast.success("Test message sent") : toast.error(r.error ?? "Test failed")),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const Icon = c.channel === "email" ? Mail : c.channel === "telegram" ? Send : MessageCircle;
  const set = (k: string) => (e: { target: { value: string } }) => setConfig((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Panel
      title={CHANNEL_LABELS[c.channel]}
      description={c.channel === "email" ? "Sent through the platform's mail service to people and mailboxes." : c.channel === "telegram" ? "Create a bot with @BotFather, add it to your groups, and paste its token." : "WhatsApp Business (Meta Cloud API). Business-initiated messages need an approved template with two body parameters (title, details)."}
      actions={<Icon className="size-5 text-muted-foreground" aria-hidden />}
    >
      <div className="grid gap-3" data-testid={`channel-${c.channel}`}>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={`${CHANNEL_LABELS[c.channel]} on`} /> {enabled ? "On" : "Off"}
          {c.channel !== "email" && <span className={cn("ml-auto text-xs", c.configured ? "text-status-good" : "text-muted-foreground")}>{c.configured ? "Configured" : "Not set up"}</span>}
        </label>
        {c.channel === "telegram" && (
          <Field label="Bot token" hint={c.configured ? "Stored. Enter a new one to replace it." : undefined}>
            {(id, d) => <TextInput id={id} aria-describedby={d} type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="123456789:AA…" />}
          </Field>
        )}
        {c.channel === "whatsapp" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Provider">
              {(id) => (
                <NativeSelect id={id} value={config.provider ?? "meta"} onChange={set("provider")}>
                  <option value="meta">Meta WhatsApp Cloud API</option>
                  <option value="mock">Demo (mock, sends nothing)</option>
                </NativeSelect>
              )}
            </Field>
            <Field label="Phone number id">{(id) => <TextInput id={id} value={config.phoneNumberId ?? ""} onChange={set("phoneNumberId")} />}</Field>
            <Field label="Template name">{(id) => <TextInput id={id} value={config.templateName ?? ""} onChange={set("templateName")} placeholder="vms_alert" />}</Field>
            <Field label="Language">{(id) => <TextInput id={id} value={config.language ?? ""} onChange={set("language")} placeholder="en" />}</Field>
            <Field label="Access token" hint={c.configured ? "Stored. Enter a new one to replace it." : undefined} className="sm:col-span-2">
              {(id, d) => <TextInput id={id} aria-describedby={d} type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />}
            </Field>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            Save
          </Button>
          <TextInput aria-label="Send a test to" className="w-56" value={testTo} onChange={(e) => setTestTo(e.target.value.trim())} placeholder={c.channel === "telegram" ? "Chat id" : c.channel === "whatsapp" ? "+91…" : "you@company.com"} />
          <Button variant="outline" onClick={() => test.mutate()} disabled={!testTo || test.isPending}>
            {test.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Send test
          </Button>
        </div>
        {(c.lastTestAt || c.lastError) && (
          <p className={cn("text-xs", c.lastError ? "text-status-critical" : "text-muted-foreground")}>
            {c.lastError ? `Last error: ${c.lastError}` : `Last test ${timeAgo(c.lastTestAt)}`}
          </p>
        )}
      </div>
    </Panel>
  );
}

function QuietHours() {
  const tenant = useTenantKey();
  const q = useQuery({ queryKey: [tenant, "alerts", "settings"], queryFn: () => api<NotificationSettings>("/notifications/settings") });
  if (!q.data) return <Skeleton className="h-40" />;
  return <QuietHoursForm initial={q.data} />;
}

function QuietHoursForm({ initial }: { initial: NotificationSettings }) {
  const invalidate = useInvalidateAlerts();
  const [on, setOn] = useState(!!initial.quietHours);
  const [v, setV] = useState(initial.quietHours ?? { start: "22:00", end: "06:00", bypassSeverity: "critical" as const });
  const save = useMutation({
    mutationFn: () => api("/notifications/settings", { method: "PUT", body: { quietHours: on ? v : null } }),
    onSuccess: () => {
      invalidate();
      toast.success("Quiet hours saved");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Panel title="Quiet hours" description="Email, Telegram and WhatsApp wait until quiet hours end (in-app notifications still arrive). Urgent alerts are sent anyway." actions={<Moon className="size-5 text-muted-foreground" aria-hidden />}>
      <div className="grid gap-3 sm:grid-cols-4">
        <label className="flex items-center gap-2 text-sm sm:col-span-4">
          <Switch checked={on} onCheckedChange={setOn} aria-label="Quiet hours on" /> {on ? "On" : "Off"}
        </label>
        <Field label="From">{(id) => <TextInput id={id} type="time" value={v.start} disabled={!on} onChange={(e) => setV((x) => ({ ...x, start: e.target.value }))} />}</Field>
        <Field label="Until">{(id) => <TextInput id={id} type="time" value={v.end} disabled={!on} onChange={(e) => setV((x) => ({ ...x, end: e.target.value }))} />}</Field>
        <Field label="Send anyway from">
          {(id) => (
            <NativeSelect id={id} value={v.bypassSeverity} disabled={!on} onChange={(e) => setV((x) => ({ ...x, bypassSeverity: e.target.value as typeof v.bypassSeverity }))}>
              {SEVERITY_LEVELS.map((s) => (
                <option key={s} value={s}>
                  {SEVERITY[s].label}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <div className="flex items-end">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            Save
          </Button>
        </div>
      </div>
    </Panel>
  );
}

function Channels() {
  const tenant = useTenantKey();
  const channels = useQuery({ queryKey: [tenant, "alerts", "channels"], queryFn: () => api<ChannelSettings[]>("/notifications/channels") });
  if (!channels.data) return <Skeleton className="h-96" />;
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      {channels.data.map((c) => (
        <ChannelCard key={`${c.channel}-${c.version ?? 0}`} c={c} />
      ))}
      <QuietHours />
    </div>
  );
}

function DeliveryLog() {
  const tenant = useTenantKey();
  const [status, setStatus] = useState<"all" | "problem">("all");
  const log = useQuery({
    queryKey: [tenant, "alerts", "deliveries", status],
    queryFn: () => api<Page<DeliveryItem>>("/notifications/deliveries", { query: { status: status === "problem" ? "problem" : undefined, limit: 100 } }),
    refetchInterval: 30_000,
  });
  return (
    <Panel
      title="Delivery log"
      description="Every email, Telegram and WhatsApp message: queued, sent, delivered (when the provider reports it), retried or failed."
      actions={
        <FilterChips
          label="Show"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "All" },
            { value: "problem", label: "Problems" },
          ]}
        />
      }
      bodyClassName="p-0"
    >
      {!log.data?.items.length ? (
        <EmptyState icon={Send} title="Nothing sent yet" text="Messages appear here as alerts are raised." />
      ) : (
        <ul className="divide-y divide-border" data-testid="delivery-log">
          {log.data.items.map((d) => {
            const Icon = CHANNEL_ICON[d.channel];
            return (
              <li key={d.id} className="flex flex-col gap-1 px-4 py-2 sm:flex-row sm:items-center sm:gap-3">
                <Icon className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-label={CHANNEL_LABELS[d.channel]} />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate">{d.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {CHANNEL_LABELS[d.channel]} → {d.recipient} · {timeAgo(d.createdAt)}
                    {d.attempts > 1 && ` · ${d.attempts} attempts`}
                    {d.error && ` · ${d.error}`}
                  </p>
                </div>
                <StatusPill styles={DELIVERY_STATUS} value={d.status} />
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function AlertSettingsScreen() {
  const can = useCan();
  const router = useRouter();
  const tab = (useSearchParams().get("tab") as Tab | null) ?? "rules";
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "rules", label: "Rules", show: can("alert.read") },
    { key: "destinations", label: "Destinations", show: can("alert.read") },
    { key: "channels", label: "Channels & quiet hours", show: can("notification.manage") },
    { key: "log", label: "Delivery log", show: can("notification.manage") },
  ];
  return (
    <>
      <PageHeader title="Alerts & notifications" description="What raises an alert, who hears about it, and how: in-app, email, Telegram and WhatsApp." />
      <div role="tablist" aria-label="Alert settings" className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.key}
              role="tab"
              type="button"
              aria-selected={tab === t.key}
              onClick={() => router.replace(`/settings/alerts?tab=${t.key}`)}
              className={cn("shrink-0 border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground", tab === t.key && "border-primary text-foreground")}
            >
              {t.label}
            </button>
          ))}
      </div>
      {tab === "rules" && <Rules />}
      {tab === "destinations" && <Destinations />}
      {tab === "channels" && can("notification.manage") && <Channels />}
      {tab === "log" && can("notification.manage") && <DeliveryLog />}
    </>
  );
}

export default function AlertSettingsPage() {
  return (
    <Suspense>
      <AlertSettingsScreen />
    </Suspense>
  );
}
