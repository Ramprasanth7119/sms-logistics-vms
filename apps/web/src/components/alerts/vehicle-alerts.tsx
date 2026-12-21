"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { CHANNEL_LABELS, type AlertItem, type EffectiveRule, type Page, type RuleItem } from "@vms/contracts";
import { BellRing } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { ALERT_STATUS, AlertSheet, SEVERITY, SeverityDot, useInvalidateAlerts } from "./alert-ui";
import { describeConditions, describeParams, RuleEditor } from "./rule-editor";
import { QueryError } from "@/components/common/query-error";

/** Vehicle 360: the alert rules as they apply to this vehicle, its own overrides, and its alerts. */
export function VehicleAlertsPanel({ vehicle }: { vehicle: { id: string; vendorId: string; registrationNumber: string } }) {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateAlerts();
  const [editing, setEditing] = useState<{ parent: RuleItem; rule?: RuleItem } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const label = formatRegistration(vehicle.registrationNumber);
  const rules = useQuery({ queryKey: [tenant, "alerts", "effective", vehicle.id], queryFn: () => api<EffectiveRule[]>("/alerts/rules/effective", { query: { vehicleId: vehicle.id } }) });
  const list = useQuery({ queryKey: [tenant, "alerts", "vehicle", vehicle.id], queryFn: () => api<Page<AlertItem>>("/alerts", { query: { vehicleId: vehicle.id, limit: 25 } }) });
  const toggle = useMutation({
    mutationFn: async (e: EffectiveRule) => {
      const enabled = !e.effective.enabled;
      if (e.vehicleOverride) return api(`/alerts/rules/${e.vehicleOverride.id}`, { method: "PATCH", body: { enabled, version: e.vehicleOverride.version } });
      return api("/alerts/rules", { method: "POST", body: { parentId: e.rule.id, vehicleId: vehicle.id, enabled } });
    },
    onSuccess: () => {
      invalidate();
      toast.success("Saved for this vehicle");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const manage = can("alert.manage");
  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel title="Alert rules for this vehicle" description="Organization settings, changed by truck owner and vehicle overrides. Switch a rule off or tune it for this vehicle only." bodyClassName="p-0">
        {rules.isError && !rules.data ? (
          <QueryError query={rules} what="Alert rules" card={false} />
        ) : rules.isLoading ? (
          <Skeleton className="mx-5 mb-5 h-64 rounded-xl sm:mx-6" />
        ) : (
          <ul className="divide-y divide-border pb-2" data-testid="vehicle-rules">
            {(rules.data ?? []).map((e) => {
              const source = e.vehicleOverride ? "This vehicle" : e.vendorOverride ? `Truck owner ${e.vendorOverride.vendor?.name ?? ""}` : "Organization";
              return (
                <li key={e.rule.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:px-6">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium">{e.rule.name}</p>
                    <p className="text-[0.8125rem] text-ink-3">
                      {(e.rule.type === "custom" ? describeConditions(e.rule.conditions, e.rule.forSeconds) : describeParams(e.rule.type, e.effective.params)) || "—"} · {e.effective.channels.map((c) => CHANNEL_LABELS[c]).join(", ")} ·{" "}
                      <span className={e.vehicleOverride ? "font-semibold text-foreground" : ""}>{source}</span>
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusPill styles={SEVERITY} value={e.effective.severity} />
                    <Switch checked={e.effective.enabled} disabled={!manage || toggle.isPending} onCheckedChange={() => toggle.mutate(e)} aria-label={`${e.rule.name} for ${label}`} />
                    {manage && (
                      <Button size="sm" variant="ghost" onClick={() => setEditing({ parent: e.rule, rule: e.vehicleOverride ?? undefined })}>
                        Customise
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      <Panel title="Recent alerts" bodyClassName="p-0">
        {!list.data?.items.length ? (
          <EmptyState icon={BellRing} title="No alerts" text="Alerts for this vehicle appear here." />
        ) : (
          <ul className="divide-y divide-border pb-2 text-sm" data-testid="vehicle-alerts">
            {list.data.items.map((a) => (
              <li key={a.id}>
                <button type="button" className="flex min-h-12 w-full items-start gap-3 px-5 py-3 text-left transition-colors duration-[120ms] hover:bg-[var(--row-hover)] sm:px-6" onClick={() => setOpen(a.id)}>
                  <SeverityDot severity={a.severity} className="mt-1.5" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{a.title}</span>
                    <span className="num block text-[0.8125rem] text-ink-3">{timeAgo(a.lastDetectedAt)}</span>
                  </span>
                  <StatusPill styles={ALERT_STATUS} value={a.status} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {editing && <RuleEditor mode={{ kind: "override", parent: editing.parent, rule: editing.rule, vehicle: { id: vehicle.id, vendorId: vehicle.vendorId, label } }} onClose={() => setEditing(null)} />}
      {open && <AlertSheet id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
