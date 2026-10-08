"use client";

import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import type {
  ActivityResponse,
  AuditLogItem,
  OverviewResponse,
  Page,
  TripListItem,
  TripStats,
} from "@vms/contracts";
import { formatDistanceToNow } from "date-fns";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Circle,
  Handshake,
  KeyRound,
  Navigation,
  ShieldCheck,
  Truck,
  Users,
  UserSquare2,
} from "lucide-react";
import { DonutChart } from "@/components/charts/donut-chart";
import { KpiCard } from "@/components/common/kpi";
import Link from "next/link";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import {
  EmptyState,
  PageHeader,
  Panel,
  Skeleton,
} from "@/components/common/page";
import { StatusPill, TRIP_STATUS } from "@/components/common/status";
import {
  DelayBadge,
  formatWhen,
  ProgressBar,
} from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { formatMoney, formatRegistration } from "@/lib/format";
import { api } from "@/lib/api/client";
import { describeAction } from "@/lib/audit-labels";
import { useCan, useSession } from "@/lib/auth/session";

const ROADMAP = [
  {
    phase: 1,
    title: "Foundation",
    text: "Sign-in, organizations, roles, audit trail",
  },
  {
    phase: 2,
    title: "Vendors, vehicles & drivers",
    text: "Fleet master data and Vehicle 360",
  },
  {
    phase: 3,
    title: "Offline engine",
    text: "Work without signal, automatic sync",
  },
  {
    phase: 4,
    title: "Trips & live tracking",
    text: "GPS, geofences, trip lifecycle",
  },
  { phase: 5, title: "Fuel & efficiency", text: "Sensors, mileage, anomalies" },
  { phase: 6, title: "Finance & GST", text: "Expenses, invoices, P&L" },
  { phase: 7, title: "Alerts", text: "In-app, Telegram, WhatsApp, email" },
  {
    phase: 8,
    title: "Maintenance & compliance",
    text: "Service plans, work orders, reminders",
  },
  {
    phase: 9,
    title: "Reports & analytics",
    text: "Standard reports, dashboards, exports",
  },
  { phase: 10, title: "Mobile apps", text: "Android and iOS" },
  { phase: 11, title: "Production", text: "Cloud, monitoring, backups" },
];

const CURRENT_PHASE = 9;

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function DashboardPage() {
  const me = useSession((s) => s.me)!;
  const can = useCan();
  const overview = useQuery({
    queryKey: ["overview", me.tenant?.id],
    queryFn: () => api<OverviewResponse>("/overview"),
  });
  const activity = useQuery({
    queryKey: ["activity", me.tenant?.id],
    queryFn: () =>
      api<ActivityResponse>("/audit-logs/activity", { query: { days: 14 } }),
    enabled: can("audit.read"),
  });
  const recent = useQuery({
    queryKey: ["audit", "recent", me.tenant?.id],
    queryFn: () =>
      api<Page<AuditLogItem>>("/audit-logs", { query: { limit: 6 } }),
    enabled: can("audit.read"),
  });

  const tripStats = useQuery({
    queryKey: [me.tenant?.id, "trips", "stats"],
    queryFn: () => api<TripStats>("/trips/stats"),
    enabled: can("trip.read"),
    refetchInterval: 60_000,
  });
  const underway = useQuery({
    queryKey: [
      me.tenant?.id,
      "trips",
      "list",
      { view: "active", dashboard: true },
    ],
    queryFn: () =>
      api<Page<TripListItem>>("/trips", {
        query: { view: "active", limit: 8 },
      }),
    enabled: can("trip.read"),
    refetchInterval: 60_000,
  });
  const ts = tripStats.data;

  const o = overview.data;
  const f = o?.fleet;
  const tiles = [
    f && {
      label: "Vehicles",
      value: f.vehicles,
      sub: `${(f.byStatus.assigned ?? 0) + (f.byStatus.running ?? 0)} assigned · ${f.byStatus.available ?? 0} available`,
      foot: `${f.byStatus.maintenance ?? 0} in maintenance · ${f.byStatus.inactive ?? 0} inactive`,
      icon: Truck,
      tone: "blue" as const,
      href: "/vehicles",
    },
    ts && {
      label: "Trips in transit",
      value: ts.running,
      sub: `${ts.delayed} delayed · ${ts.dispatched} dispatched`,
      foot: `${ts.completedToday} completed today · ${formatMoney(ts.incomeToday)}`,
      icon: Navigation,
      tone: "cyan" as const,
      href: "/trips",
    },
    f && {
      label: "Drivers",
      value: f.drivers,
      sub: "Across all vendors you can see",
      icon: UserSquare2,
      tone: "violet" as const,
      href: "/drivers",
    },
    f && {
      label: "Compliance alerts",
      value: f.compliance.expired,
      sub: "vehicles with expired documents",
      foot: `${f.compliance.expiringSoon} expiring in 30 days · ${f.compliance.missing} missing`,
      icon: AlertTriangle,
      tone: "red" as const,
      href: "/documents",
    },
    o?.vendors && {
      label: "Vendors",
      value: o.vendors.active,
      sub: `${o.vendors.total} registered`,
      icon: Handshake,
      tone: "emerald" as const,
      href: "/vendors",
    },
    o?.users && {
      label: "Active users",
      value: o.users.active,
      sub: o.users.invited
        ? `${o.users.invited} invitation${o.users.invited === 1 ? "" : "s"} pending`
        : "No pending invitations",
      icon: Users,
      tone: "cyan" as const,
    },
    o?.security && {
      label: "Sign-ins (24 h)",
      value: o.security.signInsLast24h,
      sub: `${o.security.failedSignInsLast24h} failed · ${o.security.lockoutsLast7d} lockouts this week`,
      icon: KeyRound,
      tone: "amber" as const,
    },
    o?.security &&
      o.users && {
        label: "Two-factor adoption",
        value: `${o.users.active ? Math.round((o.security.usersWithMfa / o.users.active) * 100) : 0}%`,
        sub: `${o.security.usersWithMfa} of ${o.users.active} active users`,
        icon: ShieldCheck,
        tone: "emerald" as const,
      },
  ].filter(Boolean) as (Parameters<typeof KpiCard>[0] & { href?: string })[];

  const rows =
    activity.data?.days.map((d) => ({
      ...d,
      label: new Date(`${d.date}T00:00:00`).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
      }),
    })) ?? [];

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${me.user.name.split(" ")[0]}`}
        description={
          me.tenant
            ? `${me.tenant.name} · ${me.membership?.roleName}`
            : undefined
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {overview.isLoading
          ? Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-[104px] rounded-[var(--radius)]" />
            ))
          : tiles.slice(0, 8).map(({ href, ...t }) =>
              href ? (
                <Link
                  key={t.label}
                  href={href}
                  className="block h-full rounded-[var(--radius)] outline-none focus-visible:ring-3 focus-visible:ring-primary/30"
                >
                  <KpiCard {...t} />
                </Link>
              ) : (
                <KpiCard key={t.label} {...t} />
              ),
            )}
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {can("audit.read") ? (
          <Panel
            title="Organization activity"
            description={`Audited actions per day · last 14 days (${activity.data?.timezone ?? me.tenant?.timezone})`}
          >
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
                height={268}
              />
            )}
          </Panel>
        ) : (
          <Panel title="Your access">
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">Role</dt>
                <dd className="mt-0.5 font-medium">
                  {me.membership?.roleName}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Scope</dt>
                <dd className="mt-0.5 font-medium capitalize">
                  {me.membership?.scopeType}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Permissions</dt>
                <dd className="mt-0.5 font-medium">{me.permissions.length}</dd>
              </div>
            </dl>
          </Panel>
        )}

        {f && (
          <Panel title="Fleet status" description={`${f.vehicles} vehicles`}>
            <DonutChart
              centerLabel="vehicles"
              summary="Fleet status split"
              slices={[
                {
                  key: "trip",
                  label: "On a trip",
                  value: (f.byStatus.running ?? 0) + (f.byStatus.idle ?? 0),
                  slot: 1,
                },
                {
                  key: "maintenance",
                  label: "Maintenance",
                  value: f.byStatus.maintenance ?? 0,
                  slot: 2,
                },
                {
                  key: "ready",
                  label: "Ready",
                  value:
                    (f.byStatus.available ?? 0) + (f.byStatus.assigned ?? 0),
                  slot: 3,
                },
                {
                  key: "offline",
                  label: "Offline or inactive",
                  value: (f.byStatus.offline ?? 0) + (f.byStatus.inactive ?? 0),
                  slot: 4,
                },
              ]}
            />
          </Panel>
        )}
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {can("trip.read") && (
          <Panel
            title="Trips under way"
            description={
              ts
                ? `${ts.running} in transit · ${ts.arrived} arrived · ${ts.onHold} on hold`
                : undefined
            }
            actions={
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={<Link href="/trips" />}
              >
                Trip board
              </Button>
            }
            bodyClassName="p-0"
          >
            {underway.data?.items.length ? (
              <ul className="divide-y divide-border">
                {underway.data.items.map((t) => (
                  <li key={t.id}>
                    <Link
                      href={`/trips/view?id=${t.id}`}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2 text-sm hover:bg-muted/40 sm:grid-cols-[9.5rem_minmax(0,1fr)_auto]"
                    >
                      <span className="font-medium whitespace-nowrap tabular-nums max-sm:col-span-2">
                        {t.code}
                      </span>
                      {/* Route on top, vehicle / progress / ETA below: readable in a narrow column too. */}
                      <span className="min-w-0">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{t.origin.name}</span>
                          <ArrowRight
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span className="truncate">{t.destination.name}</span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                          <span className="truncate">
                            {t.vehicle
                              ? formatRegistration(t.vehicle.registrationNumber)
                              : "No vehicle"}
                          </span>
                          <ProgressBar value={t.progressPct} className="w-20 shrink-0" />
                          <span className="shrink-0 tabular-nums">
                            ETA {formatWhen(t.etaAt ?? t.expectedArrivalAt)}
                          </span>
                        </span>
                      </span>
                      <span className="flex justify-end gap-1.5">
                        <DelayBadge minutes={t.delayMinutes} />
                        <StatusPill styles={TRIP_STATUS} value={t.status} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon={Navigation}
                title="No trip under way"
                text="Dispatched and running trips appear here."
              />
            )}
          </Panel>
        )}

        {can("audit.read") && (
          <Panel
            title="Recent activity"
            actions={
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={<Link href="/audit" />}
              >
                View audit log
              </Button>
            }
            bodyClassName="p-0"
          >
            {recent.data?.items.length ? (
              <ul className="max-h-[440px] divide-y divide-border overflow-auto">
                {recent.data.items.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center gap-3 px-4 py-2.5 text-sm"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                      <Activity className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">
                        {item.actor.name ?? "System"}
                      </span>{" "}
                      <span className="text-muted-foreground">
                        {describeAction(item.action)}
                      </span>
                    </span>
                    <time
                      className="shrink-0 text-xs text-muted-foreground"
                      dateTime={item.occurredAt}
                      title={new Date(item.occurredAt).toLocaleString()}
                    >
                      {formatDistanceToNow(new Date(item.occurredAt), {
                        addSuffix: true,
                      })}
                    </time>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon={Activity}
                title="No activity yet"
                text="Sign-ins, access changes and uploads will appear here."
              />
            )}
          </Panel>
        )}
      </div>

      <section
        className="vms-card mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-xs"
        aria-label="Rollout"
      >
        <span className="font-medium text-foreground">Rollout</span>
        {ROADMAP.map((r) => {
          const done = r.phase <= CURRENT_PHASE;
          return (
            <span
              key={r.phase}
              className={cn(
                "inline-flex items-center gap-1.5",
                done ? "text-foreground" : "text-muted-foreground",
              )}
              title={r.text}
            >
              {done ? (
                <CheckCircle2
                  className="size-3.5 text-status-good"
                  aria-label="Available"
                />
              ) : (
                <Circle className="size-3.5 text-subtle" aria-label="Planned" />
              )}
              {r.title}
            </span>
          );
        })}
      </section>
    </>
  );
}
