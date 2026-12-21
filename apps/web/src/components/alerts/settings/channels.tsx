"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { CHANNEL_LABELS, type ChannelSettings, type NotificationSettings, SEVERITY_LEVELS } from "@vms/contracts";
import { Loader2, Mail, MessageCircle, Moon, Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SEVERITY, useInvalidateAlerts } from "@/components/alerts/alert-ui";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { Panel, Skeleton } from "@/components/common/page";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { cn } from "@/lib/utils";

export function ChannelCard({ c }: { c: ChannelSettings }) {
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
      actions={<Icon className="size-5 text-ink-3" aria-hidden />}
    >
      <div className="grid gap-3" data-testid={`channel-${c.channel}`}>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={`${CHANNEL_LABELS[c.channel]} on`} /> {enabled ? "On" : "Off"}
          {c.channel !== "email" && <span className={cn("ml-auto inline-flex h-[1.375rem] items-center rounded-full px-2.5 text-xs font-semibold", c.configured ? "tone-good" : "tone-neutral")}>{c.configured ? "Configured" : "Not set up"}</span>}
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
          <p className={cn("text-[0.8125rem]", c.lastError ? "text-status-critical" : "text-ink-3")}>
            {c.lastError ? `Last error: ${c.lastError}` : `Last test ${timeAgo(c.lastTestAt)}`}
          </p>
        )}
      </div>
    </Panel>
  );
}

export function QuietHours() {
  const tenant = useTenantKey();
  const q = useQuery({ queryKey: [tenant, "alerts", "settings"], queryFn: () => api<NotificationSettings>("/notifications/settings") });
  if (!q.data) return <Skeleton className="h-40 rounded-2xl" />;
  return <QuietHoursForm initial={q.data} />;
}

export function QuietHoursForm({ initial }: { initial: NotificationSettings }) {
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
    <Panel title="Quiet hours" description="Email, Telegram and WhatsApp wait until quiet hours end (in-app notifications still arrive). Urgent alerts are sent anyway." actions={<Moon className="size-5 text-ink-3" aria-hidden />}>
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

export function Channels() {
  const tenant = useTenantKey();
  const channels = useQuery({ queryKey: [tenant, "alerts", "channels"], queryFn: () => api<ChannelSettings[]>("/notifications/channels") });
  if (!channels.data) return <Skeleton className="h-96 rounded-2xl" />;
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      {channels.data.map((c) => (
        <ChannelCard key={`${c.channel}-${c.version ?? 0}`} c={c} />
      ))}
      <QuietHours />
    </div>
  );
}
