"use client";

import { useQuery } from "@tanstack/react-query";
import type { ActivityResponse, AuditLogItem, OverviewResponse, Page } from "@vms/contracts";
import { formatDistanceToNow } from "date-fns";
import { Activity, CheckCircle2, Circle, Handshake, KeyRound, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { EmptyState, PageHeader, Panel, Skeleton, StatTile } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { describeAction } from "@/lib/audit-labels";
import { useCan, useSession } from "@/lib/auth/session";

const ROADMAP = [
  { phase: 1, title: "Foundation", text: "Sign-in, organizations, roles, audit trail" },
  { phase: 2, title: "Vendors, vehicles & drivers", text: "Fleet master data and Vehicle 360" },
  { phase: 3, title: "Offline engine", text: "Work without signal, automatic sync" },
  { phase: 4, title: "Trips & live tracking", text: "GPS, geofences, trip lifecycle" },
  { phase: 5, title: "Fuel & efficiency", text: "Sensors, mileage, anomalies" },
  { phase: 6, title: "Finance & GST", text: "Expenses, invoices, P&L" },
  { phase: 7, title: "Alerts", text: "In-app, Telegram, WhatsApp, email" },
];

const CURRENT_PHASE = 1;

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function DashboardPage() {
  const me = useSession((s) => s.me)!;
  const can = useCan();
  const overview = useQuery({ queryKey: ["overview", me.tenant?.id], queryFn: () => api<OverviewResponse>("/overview") });
  const activity = useQuery({
    queryKey: ["activity", me.tenant?.id],
    queryFn: () => api<ActivityResponse>("/audit-logs/activity", { query: { days: 14 } }),
    enabled: can("audit.read"),
  });
  const recent = useQuery({
    queryKey: ["audit", "recent", me.tenant?.id],
    queryFn: () => api<Page<AuditLogItem>>("/audit-logs", { query: { limit: 6 } }),
    enabled: can("audit.read"),
  });

  const o = overview.data;
  const tiles = [
    o?.vendors && { label: "Vendors", value: o.vendors.active, sub: `${o.vendors.total} registered`, icon: Handshake, tone: "brand" as const },
    o?.users && {
      label: "Active users",
      value: o.users.active,
      sub: o.users.invited ? `${o.users.invited} invitation${o.users.invited === 1 ? "" : "s"} pending` : "No pending invitations",
      icon: Users,
      tone: "brand" as const,
    },
    o?.security && {
      label: "Sign-ins (24 h)",
      value: o.security.signInsLast24h,
      sub: `${o.security.failedSignInsLast24h} failed · ${o.security.lockoutsLast7d} lockouts this week`,
      icon: KeyRound,
      tone: o.security.failedSignInsLast24h > 10 ? ("warning" as const) : ("good" as const),
    },
    o?.security &&
      o.users && {
        label: "Two-factor adoption",
        value: `${o.users.active ? Math.round((o.security.usersWithMfa / o.users.active) * 100) : 0}%`,
        sub: `${o.security.usersWithMfa} of ${o.users.active} active users`,
        icon: ShieldCheck,
        tone: "good" as const,
      },
  ].filter(Boolean) as Parameters<typeof StatTile>[0][];

  const rows =
    activity.data?.days.map((d) => ({
      ...d,
      label: new Date(`${d.date}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    })) ?? [];

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${me.user.name.split(" ")[0]}`}
        description={me.tenant ? `${me.tenant.name} · ${me.membership?.roleName}` : undefined}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {overview.isLoading
          ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[110px] rounded-[var(--radius)]" />)
          : tiles.map((t) => <StatTile key={t.label} {...t} />)}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {can("audit.read") ? (
          <Panel title="Organization activity" description={`Audited actions per day · last 14 days (${activity.data?.timezone ?? me.tenant?.timezone})`}>
            {activity.isLoading ? (
              <Skeleton className="h-[300px]" />
            ) : (
              <StackedBarChart
                rows={rows}
                series={[
                  { key: "security", label: "Sign-in & security", slot: 1 },
                  { key: "access", label: "Access changes", slot: 2 },
                  { key: "files", label: "Files", slot: 3 },
                  { key: "other", label: "Other", slot: 4 },
                ]}
                summary="Audited actions per day for the last 14 days, by category"
                valueLabel="actions"
              />
            )}
          </Panel>
        ) : (
          <Panel title="Your access">
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">Role</dt>
                <dd className="mt-0.5 font-medium">{me.membership?.roleName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Scope</dt>
                <dd className="mt-0.5 font-medium capitalize">{me.membership?.scopeType}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Permissions</dt>
                <dd className="mt-0.5 font-medium">{me.permissions.length}</dd>
              </div>
            </dl>
          </Panel>
        )}

        <Panel title="Rollout" description="Modules arrive phase by phase">
          <ol className="grid gap-3">
            {ROADMAP.map((r) => {
              const done = r.phase <= CURRENT_PHASE;
              return (
                <li key={r.phase} className="flex gap-3">
                  {done ? (
                    <CheckCircle2 className="mt-0.5 size-[18px] shrink-0 text-status-good" aria-label="Available" />
                  ) : (
                    <Circle className="mt-0.5 size-[18px] shrink-0 text-subtle" aria-label="Planned" />
                  )}
                  <div>
                    <p className="text-sm font-medium">
                      <span className="text-muted-foreground">Phase {r.phase} · </span>
                      {r.title}
                    </p>
                    <p className="text-xs text-muted-foreground">{r.text}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </Panel>
      </div>

      {can("audit.read") && (
        <Panel
          className="mt-4"
          title="Recent activity"
          actions={
            <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/audit" />}>
              View audit log
            </Button>
          }
          bodyClassName="p-0"
        >
          {recent.data?.items.length ? (
            <ul className="divide-y divide-border">
              {recent.data.items.map((item) => (
                <li key={item.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                    <Activity className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{item.actor.name ?? "System"}</span>{" "}
                    <span className="text-muted-foreground">{describeAction(item.action)}</span>
                  </span>
                  <time className="shrink-0 text-xs text-muted-foreground" dateTime={item.occurredAt} title={new Date(item.occurredAt).toLocaleString()}>
                    {formatDistanceToNow(new Date(item.occurredAt), { addSuffix: true })}
                  </time>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={Activity} title="No activity yet" text="Sign-ins, access changes and uploads will appear here." />
          )}
        </Panel>
      )}
    </>
  );
}
