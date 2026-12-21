"use client";

import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { ALERT_TYPE_LABELS, ALERT_TYPES, type AlertItem, type AlertSummary, type Page } from "@vms/contracts";
import { AlertOctagon, AlertTriangle, Bell, BellRing, CheckCheck, MessageSquareWarning, Settings2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { ALERT_STATUS, AlertSheet, SEVERITY, SeverityDot, useInvalidateAlerts } from "@/components/alerts/alert-ui";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { NativeSelect } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { FilterChips, StatusPill } from "@/components/common/status";
import { ProgressBar, timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { QueryError } from "@/components/common/query-error";

type StatusFilter = "active" | "open" | "acknowledged" | "resolved" | "all";

function Overview({ s }: { s: AlertSummary }) {
  const rows = s.daily.map((d) => ({ ...d, label: new Date(`${d.date}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }) }));
  return (
    <div className="mb-3 grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel title="Alerts per day" description="Last 14 days, by severity">
        <StackedBarChart
          rows={rows}
          series={[
            { key: "info", label: "Info", slot: 8, color: "var(--muted-foreground)" },
            { key: "warning", label: "Warning", slot: 4, color: "var(--status-warning)" },
            { key: "serious", label: "Serious", slot: 5, color: "var(--status-serious)" },
            { key: "critical", label: "Critical", slot: 6, color: "var(--status-critical)" },
          ]}
          summary="Alerts raised per day by severity"
          valueLabel="alerts"
          height={220}
        />
      </Panel>
      <div className="grid gap-3">
        <Panel title="Active by type">
          {s.byType.length ? (
            <ul className="grid gap-2 text-sm" data-testid="alerts-by-type">
              {s.byType.slice(0, 6).map((t) => (
                <li key={t.type} className="grid grid-cols-[1fr_auto] items-center gap-3">
                  <span>
                    {ALERT_TYPE_LABELS[t.type]}
                    <ProgressBar
                      value={Math.round((t.count / Math.max(...s.byType.map((x) => x.count))) * 100)}
                      segments={12}
                      className="mt-1.5 h-2"
                      label={`${ALERT_TYPE_LABELS[t.type]}, share of the largest type`}
                    />
                  </span>
                  <span className="num font-medium">{t.count}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-3">Nothing active.</p>
          )}
        </Panel>
        <Panel title="Most alerts (14 days)" bodyClassName="p-0">
          <ul className="divide-y divide-border pb-2 text-sm">
            {s.topVehicles.map((v) => (
              <li key={v.vehicle.id} className="flex min-h-11 items-center justify-between px-5 py-2 sm:px-6">
                <Link href={`/vehicles/view?id=${v.vehicle.id}&tab=alerts`} className="font-medium hover:underline">
                  {formatRegistration(v.vehicle.registrationNumber)}
                </Link>
                <span className="num font-medium">{v.count}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

function AlertsScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const params = useSearchParams();
  const openId = params.get("id");
  const invalidate = useInvalidateAlerts();
  const [status, pickStatus] = useState<StatusFilter>("active");
  const [severity, pickSeverity] = useState("");
  const [type, pickType] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Another filter shows other alerts: nothing that is out of sight stays ticked.
  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPicked(new Set());
  };
  const setStatus = filter(pickStatus);
  const setSeverity = filter(pickSeverity);
  const setType = filter(pickType);
  const summary = useQuery({ queryKey: [tenant, "alerts", "summary"], queryFn: () => api<AlertSummary>("/alerts/summary"), refetchInterval: 60_000 });
  const list = useInfiniteQuery({
    queryKey: [tenant, "alerts", "list", status, severity, type],
    queryFn: ({ pageParam }) => api<Page<AlertItem>>("/alerts", { query: { status: status === "all" ? undefined : status, severity: severity || undefined, type: type || undefined, limit: 100, ...(pageParam ? { cursor: pageParam } : {}) } }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 60_000,
  });
  const bulk = useMutation({
    mutationFn: (action: "acknowledge" | "resolve") => api<{ updated: number }>("/alerts/bulk", { method: "POST", body: { ids: [...picked], action } }),
    onSuccess: (r, action) => {
      invalidate();
      setPicked(new Set());
      toast.success(`${r.updated} alerts ${action === "acknowledge" ? "acknowledged" : "resolved"}`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const act = useMutation({
    mutationFn: ({ a, action }: { a: AlertItem; action: "acknowledge" | "resolve" }) => api(`/alerts/${a.id}/${action}`, { method: "POST", body: { version: a.version } }),
    onSuccess: () => invalidate(),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const s = summary.data;
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const selectable = items.filter((a) => a.status !== "resolved");
  return (
    <>
      <PageHeader
        title="Alerts"
        description="Everything that needs attention across the fleet: detected, notified, acknowledged and resolved."
        actions={
          can("alert.manage") || can("notification.manage") ? (
            <Button variant="outline" nativeButton={false} render={<Link href="/settings/alerts" />}>
              <Settings2 aria-hidden /> Alert settings
            </Button>
          ) : undefined
        }
      />
      <SummaryStrip
        items={[
          { label: "Active", icon: BellRing, tone: "brand", value: s?.active ?? "—", onClick: () => { setStatus("active"); setSeverity(""); }, active: status === "active" && !severity },
          { label: "Not acknowledged", icon: Bell, tone: "warn", value: s?.unacknowledged ?? "—", onClick: () => { setStatus("open"); setSeverity(""); }, active: status === "open" },
          { label: "Critical", icon: AlertOctagon, tone: "bad", value: s?.bySeverity.critical ?? "—", onClick: () => { setStatus("active"); setSeverity("critical"); }, active: severity === "critical" },
          { label: "Serious", icon: AlertTriangle, tone: "warn", value: s?.bySeverity.serious ?? "—", onClick: () => { setStatus("active"); setSeverity("serious"); }, active: severity === "serious" },
          { label: "Messages failed (7 d)", icon: MessageSquareWarning, tone: "bad", value: s ? s.deliveries.failed : "—", onClick: can("notification.manage") ? () => router.push("/settings/alerts?tab=log") : undefined },
        ]}
      />
      {s ? <Overview s={s} /> : <Skeleton className="mb-3 h-[16.25rem] rounded-2xl" />}
      <Panel
        title="Alerts"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <FilterChips
              label="Status"
              value={status}
              onChange={setStatus}
              options={[
                { value: "active", label: "Active" },
                { value: "open", label: "Open" },
                { value: "acknowledged", label: "Acknowledged" },
                { value: "resolved", label: "Resolved" },
                { value: "all", label: "All" },
              ]}
            />
            <NativeSelect aria-label="Severity" value={severity} onChange={(e) => setSeverity(e.target.value)} className="w-36">
              <option value="">All severities</option>
              {Object.entries(SEVERITY).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect aria-label="Type" value={type} onChange={(e) => setType(e.target.value)} className="w-44">
              <option value="">All types</option>
              {ALERT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ALERT_TYPE_LABELS[t]}
                </option>
              ))}
            </NativeSelect>
          </div>
        }
        bodyClassName="p-0"
      >
        {picked.size > 0 && can("alert.acknowledge") && (
          <div className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-surface-inset px-4 py-2 text-sm sm:mx-4" role="region" aria-label="Selected alerts">
            <span className="num mr-auto font-medium">{picked.size} selected</span>
            <Button size="sm" variant="outline" onClick={() => bulk.mutate("acknowledge")} disabled={bulk.isPending}>
              Acknowledge
            </Button>
            <Button size="sm" onClick={() => bulk.mutate("resolve")} disabled={bulk.isPending}>
              <CheckCheck aria-hidden /> Resolve
            </Button>
          </div>
        )}
        {list.isError && !list.data ? (
          <QueryError query={list} what="Alerts" card={false} />
        ) : list.isLoading ? (
          <Skeleton className="mx-5 mb-5 h-40 rounded-xl sm:mx-6" />
        ) : !items.length ? (
          <EmptyState icon={BellRing} title="No alerts" text={status === "active" ? "Nothing needs attention right now." : "No alerts match."} />
        ) : (
          <ul className="divide-y divide-border" data-testid="alert-list">
            {can("alert.acknowledge") && selectable.length > 0 && (
              <li className="flex min-h-10 items-center gap-3 px-5 py-2 text-[0.8125rem] text-ink-3 sm:px-6">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--brand)]"
                  aria-label="Select all active alerts"
                  checked={picked.size > 0 && picked.size === selectable.length}
                  onChange={(e) => setPicked(e.target.checked ? new Set(selectable.map((a) => a.id)) : new Set())}
                />
                Select all
              </li>
            )}
            {items.map((a) => (
              <li key={a.id} className="flex flex-col gap-2 px-5 py-3 transition-colors duration-[120ms] hover:bg-[var(--row-hover)] sm:flex-row sm:items-center sm:px-6">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  {can("alert.acknowledge") && (
                    <input
                      type="checkbox"
                      className="mt-1 size-4 accent-[var(--brand)]"
                      aria-label={`Select ${a.title}`}
                      disabled={a.status === "resolved"}
                      checked={picked.has(a.id)}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(a.id);
                        else next.delete(a.id);
                        setPicked(next);
                      }}
                    />
                  )}
                  <SeverityDot severity={a.severity} className="mt-1.5" />
                  <button type="button" className="min-w-0 text-left text-sm" onClick={() => router.replace(`/alerts/?id=${a.id}`)}>
                    <span className={cn("block hover:underline", a.status === "open" ? "font-semibold" : "font-medium")}>{a.title}</span>
                    <span className="block text-[0.8125rem] text-ink-3">
                      {ALERT_TYPE_LABELS[a.type]} · {timeAgo(a.lastDetectedAt)}
                      {a.vendor && ` · ${a.vendor.name}`}
                      {a.occurrences > 1 && ` · ${a.occurrences}×`}
                      {a.status !== "open" && a.acknowledgedBy && ` · ${a.status === "resolved" ? (a.resolvedBy ?? "") : a.acknowledgedBy}`}
                    </span>
                    <span className="block truncate text-[0.8125rem] text-ink-3">{a.resolution ?? a.message}</span>
                  </button>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <StatusPill styles={SEVERITY} value={a.severity} />
                  <StatusPill styles={ALERT_STATUS} value={a.status} />
                  {a.status === "open" && can("alert.acknowledge") && (
                    <Button size="sm" variant="outline" onClick={() => act.mutate({ a, action: "acknowledge" })} disabled={act.isPending}>
                      Acknowledge
                    </Button>
                  )}
                  {a.status !== "resolved" && can("alert.acknowledge") && (
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ a, action: "resolve" })} disabled={act.isPending}>
                      Resolve
                    </Button>
                  )}
                </div>
              </li>
            ))}
            {list.hasNextPage && (
              <li className="flex justify-center p-4">
                <Button variant="outline" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
                  {list.isFetchingNextPage ? "Loading…" : "Show more"}
                </Button>
              </li>
            )}
          </ul>
        )}
      </Panel>
      {openId && <AlertSheet id={openId} onClose={() => router.replace("/alerts/")} />}
    </>
  );
}

export default function AlertsPage() {
  return (
    <Suspense>
      <AlertsScreen />
    </Suspense>
  );
}
