"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { CHANNEL_LABELS, type RuleItem } from "@vms/contracts";
import { BellRing, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CHANNEL_ICON, SEVERITY, useInvalidateAlerts } from "@/components/alerts/alert-ui";
import { describeConditions, describeParams, RuleEditor } from "@/components/alerts/rule-editor";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { QueryError } from "@/components/common/query-error";

export type Editing = Parameters<typeof RuleEditor>[0]["mode"] | null;

export function scopeLabel(r: { vendor: { name: string } | null; vehicle: { registrationNumber: string } | null }): string {
  if (r.vehicle) return `Vehicle ${formatRegistration(r.vehicle.registrationNumber)}`;
  if (r.vendor) return `Truck owner ${r.vendor.name}`;
  return "All truck owners";
}

export function ChannelIcons({ channels }: { channels: RuleItem["channels"] }) {
  return (
    <span className="inline-flex gap-1.5 text-ink-3">
      {(channels ?? []).map((c) => {
        const Icon = CHANNEL_ICON[c];
        return <Icon key={c} className="size-4" aria-label={CHANNEL_LABELS[c]} />;
      })}
    </span>
  );
}

export function Rules() {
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
  if (rules.isError && !rules.data) return <QueryError query={rules} what="Alert rules" />;
  if (rules.isLoading) return <Skeleton className="h-96 rounded-2xl" />;
  const all = rules.data ?? [];
  const bases = all.filter((r) => !r.parentId);
  const overridesOf = (id: string) => all.filter((r) => r.parentId === id);
  const section = (title: string, list: RuleItem[], description: string, action?: React.ReactNode) => (
    <Panel title={title} description={description} actions={action} bodyClassName="p-0" className="mb-3">
      {!list.length ? (
        <EmptyState icon={BellRing} title="No custom rules yet" text="Combine speed, fuel, ignition, trip and time of day into your own alert." />
      ) : (
        <ul className="divide-y divide-border pb-2" data-testid={title === "Custom rules" ? "custom-rules" : "builtin-rules"}>
          {list.map((r) => (
            <li key={r.id} className="px-5 py-3 sm:px-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium">
                    {r.name}
                    {r.type === "custom" && r.vendor && <span className="ml-2 text-[0.8125rem] font-normal text-ink-3">{scopeLabel(r)}</span>}
                  </p>
                  <p className="text-[0.8125rem] text-ink-3">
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
                      <Button size="icon-sm" variant="ghost" onClick={() => setEditing(r.type === "custom" ? { kind: "custom", rule: r } : { kind: "base", rule: r })} aria-label={`Edit ${r.name}`}>
                        <Pencil aria-hidden />
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditing({ kind: "override", parent: r })}>
                        Override
                      </Button>
                      {r.type === "custom" && (
                        <Button size="icon-sm" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => remove.mutate(r)}>
                          <Trash2 aria-hidden />
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
              {overridesOf(r.id).length > 0 && (
                <ul className="mt-2.5 grid gap-1.5 rounded-lg bg-surface-inset px-3.5 py-2.5">
                  {overridesOf(r.id).map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                      <span className="font-medium">{scopeLabel(o)}</span>
                      <span className="text-ink-3">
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
      {section("Built-in alerts", bases.filter((r) => r.type !== "custom"), "Organization-wide settings. Use an override to change a rule for one truck owner or vehicle.")}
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
