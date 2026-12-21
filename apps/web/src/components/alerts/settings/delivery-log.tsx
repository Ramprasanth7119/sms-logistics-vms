"use client";

import { useQuery } from "@tanstack/react-query";
import { CHANNEL_LABELS, type DeliveryItem, type Page } from "@vms/contracts";
import { Send } from "lucide-react";
import { useState } from "react";
import { CHANNEL_ICON, DELIVERY_STATUS } from "@/components/alerts/alert-ui";
import { EmptyState, Panel } from "@/components/common/page";
import { FilterChips, StatusPill } from "@/components/common/status";
import { timeAgo } from "@/components/trips/trip-ui";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";

export function DeliveryLog() {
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
        <ul className="divide-y divide-border pb-2" data-testid="delivery-log">
          {log.data.items.map((d) => {
            const Icon = CHANNEL_ICON[d.channel];
            return (
              <li key={d.id} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:gap-3 sm:px-6">
                <Icon className="hidden size-4 shrink-0 text-ink-3 sm:block" aria-label={CHANNEL_LABELS[d.channel]} />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate">{d.title}</p>
                  <p className="truncate text-[0.8125rem] text-ink-3">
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
