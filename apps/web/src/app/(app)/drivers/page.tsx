"use client";

import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AssignmentItem, DriverBankAccount, DriverDetail, DriverListItem, DriverStats, Page } from "@vms/contracts";
import { CalendarClock, CircleDot, IdCard, Loader2, Pencil, Phone, Plus, Search, Smartphone, Truck, UserCheck, UserRound, Users } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ContactDriver } from "@/components/common/contact-driver";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { PillTabs, TabPanel } from "@/components/common/tabs";
import { DRIVER_STATUS, EXPIRY_STATUS, StatusPill } from "@/components/common/status";
import { DocumentsPanel } from "@/components/fleet/documents-panel";
import { DriverForm } from "@/components/fleet/driver-form";
import { DriverScores } from "@/components/fleet/driver-scores";
import { DriverBankEditor } from "@/components/operations/advance-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { daysBetweenToday } from "@/lib/dates";
import { formatDate, formatDateTime, formatPhone, formatRegistration, initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useSearchTerm } from "@/lib/use-debounced";
import { QueryError } from "@/components/common/query-error";

type LicenceFilter = "" | "expired" | "expiring_soon";

function DriverProfile({ id }: { id: string }) {
  const tenant = useTenantKey();
  const can = useCan();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: [tenant, "drivers", "detail", id], queryFn: () => api<DriverDetail>(`/drivers/${id}`) });
  const history = useQuery({ queryKey: [tenant, "drivers", "assignments", id], queryFn: () => api<AssignmentItem[]>(`/drivers/${id}/assignments`) });
  const bankKey = [tenant, "drivers", "bank", id];
  const bank = useQuery({ queryKey: bankKey, queryFn: () => api<DriverBankAccount | null>(`/drivers/${id}/bank`), enabled: can("advance.read") });
  const access = useMutation({
    mutationFn: (grant: boolean) => api<DriverDetail>(`/drivers/${id}/app-access`, { method: grant ? "POST" : "DELETE" }),
    onSuccess: (d) => {
      qc.setQueryData([tenant, "drivers", "detail", id], d);
      void qc.invalidateQueries({ queryKey: [tenant, "drivers", "list"] });
      toast.success(d.hasAppAccess ? `${d.name} can now sign in to the driver app with ${formatPhone(d.phone)}` : "App access removed");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (q.isError && !q.data) return <QueryError query={q} what="Driver" />;

  if (q.isLoading || !q.data) return <Skeleton className="h-[32.5rem]" />;
  const d = q.data;
  const daysWith = d.joiningDate ? Math.max(0, -daysBetweenToday(d.joiningDate)) : null;
  const tenure =
    daysWith === null ? "—" : daysWith >= 365 ? `${Math.floor(daysWith / 365)} yr${daysWith >= 730 ? "s" : ""}` : `${Math.max(1, Math.floor(daysWith / 30))} month${daysWith >= 60 ? "s" : ""}`;

  return (
    <div className="grid gap-3">
      <section className="vms-card p-5 sm:p-6">
        <div className="flex flex-wrap items-start gap-4">
          <span className="grid size-16 shrink-0 place-items-center rounded-full bg-primary text-xl font-semibold text-primary-foreground">{initials(d.name)}</span>
          <div className="min-w-0 flex-1">
            <h2 className="text-2xl leading-[1.15] font-medium tracking-[-0.01em]">{d.name}</h2>
            <p className="text-sm text-muted-foreground">
              {d.code} · {formatPhone(d.phone)} · {d.vendor.name}
              {d.branch ? ` · ${d.branch.name}` : ""}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <StatusPill styles={DRIVER_STATUS} value={d.status} />
              <StatusPill styles={EXPIRY_STATUS} value={d.licenseStatus} label={`Licence ${EXPIRY_STATUS[d.licenseStatus]!.label.toLowerCase()}`} />
              {d.hasAppAccess && (
                <span className="inline-flex items-center gap-1 tone-info h-[1.375rem] rounded-full px-2.5 text-xs font-semibold">
                  <Smartphone className="size-3.5" aria-hidden /> App access
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ContactDriver driver={d} />
            {can("advance.read") && (
              <Button variant="outline" nativeButton={false} render={<Link href={`/advances?tab=month&driver=${d.id}`} />}>
                Month statement
              </Button>
            )}
            {can("driver.update") && (
              <Button variant="outline" onClick={() => setEditing(true)}>
                <Pencil aria-hidden /> Edit
              </Button>
            )}
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { icon: Truck, label: "Vehicle", value: d.vehicle ? <Link className="text-primary hover:underline" href={`/vehicles/view?id=${d.vehicle.id}`}>{formatRegistration(d.vehicle.registrationNumber)}</Link> : "Unassigned" },
            { icon: IdCard, label: "Licence valid until", value: formatDate(d.licenseExpiry) },
            { icon: CalendarClock, label: "With fleet", value: tenure },
            { icon: CircleDot, label: "Performance score", value: d.performanceScore ? Number(d.performanceScore).toFixed(0) : "—" },
          ].map((m) => (
            <div key={m.label} className="vms-tile px-4 py-3.5">
              <dt className="flex items-center gap-1.5 text-[0.8125rem] text-ink-3">
                <m.icon className="size-3.5" aria-hidden /> {m.label}
              </dt>
              <dd className="mt-1.5 truncate text-base font-semibold">{m.value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">Trips, on-time arrivals and safety events per driver are in the Driver performance report and the Analytics driver ranking.</p>
      </section>

      <div className="grid items-start gap-3 xl:grid-cols-2">
        <div className="grid content-start gap-3">
          <Panel title="Documents & compliance">
            <DocumentsPanel ownerType="driver" ownerId={d.id} canManage={can("document.manage")} />
          </Panel>
          {can("advance.read") && (
            <Panel title="Bank account" description="Advances and settlements are paid to this account.">
              {bank.isLoading ? (
                <Skeleton className="h-24" />
              ) : bank.isError ? (
                <p className="text-sm text-status-critical">{errorMessage(bank.error)}</p>
              ) : (
                <DriverBankEditor
                  key={bank.dataUpdatedAt}
                  driverId={d.id}
                  driverName={d.name}
                  bank={bank.data ?? null}
                  openWhenMissing={false}
                  canEdit={(["driver.update", "advance.request", "advance.pay"] as const).some((p) => can(p))}
                  onSaved={(b) => {
                    qc.setQueryData(bankKey, b);
                    void qc.invalidateQueries({ queryKey: [tenant, "advances"] });
                  }}
                />
              )}
            </Panel>
          )}
        </div>
        <div className="grid content-start gap-3">
          <Panel
            title="Driver app"
            description="Sign-in with a one-time code sent to the driver's mobile."
            actions={
              can(["driver.update", "user.manage"]) && d.status === "active" ? (
                <Button size="sm" variant={d.hasAppAccess ? "outline" : "default"} onClick={() => access.mutate(!d.hasAppAccess)} disabled={access.isPending}>
                  {access.isPending && <Loader2 className="animate-spin" aria-hidden />}
                  {d.hasAppAccess ? "Remove access" : "Give app access"}
                </Button>
              ) : null
            }
          >
            <p className="flex items-center gap-2 text-sm">
              <Phone className="size-4 text-muted-foreground" aria-hidden /> {formatPhone(d.phone)}
              <span className="text-muted-foreground">· {d.hasAppAccess ? "can sign in" : "no access"}</span>
            </p>
          </Panel>
          <Panel title="Emergency contact">
            {d.emergencyContact ? (
              <p className="text-sm">
                <span className="font-medium">{d.emergencyContact.name}</span>
                {d.emergencyContact.relation && <span className="text-muted-foreground"> ({d.emergencyContact.relation})</span>} · {formatPhone(d.emergencyContact.phone)}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">Not recorded.</p>
            )}
          </Panel>
          <Panel title="Vehicle history" bodyClassName="p-0">
            {history.data?.length ? (
              <ul className="divide-y divide-border text-sm">
                {history.data.slice(0, 8).map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-2">
                    <Link className="font-medium text-primary hover:underline" href={`/vehicles/view?id=${a.vehicle.id}`}>
                      {formatRegistration(a.vehicle.registrationNumber)}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(a.startsAt)} → {a.endsAt ? formatDateTime(a.endsAt) : "now"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-3 text-sm text-muted-foreground">No vehicle assignments yet.</p>
            )}
          </Panel>
        </div>
      </div>
      {editing && <DriverForm key={d.version} open={editing} onOpenChange={setEditing} driver={d} />}
    </div>
  );
}

function DriversScreen({ tabs }: { tabs: React.ReactNode }) {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const params = useSearchParams();
  const selected = params.get("id");
  const { term: q, inputProps: searchProps } = useSearchTerm();
  const [vendorId] = useState("");
  const [licence, setLicence] = useState<LicenceFilter>("");
  const [status, setStatus] = useState("");
  const [assignment, setAssignment] = useState<"" | "assigned" | "unassigned">("");
  const [adding, setAdding] = useState(false);

  const stats = useQuery({ queryKey: [tenant, "drivers", "stats"], queryFn: () => api<DriverStats>("/drivers/stats") });
  const filters = { search: q, vendorId, licence, status, assignment };
  const list = useInfiniteQuery({
    queryKey: [tenant, "drivers", "list", filters],
    queryFn: ({ pageParam, signal }) => api<Page<DriverListItem>>("/drivers", { query: { ...filters, limit: 50, cursor: pageParam }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const select = (id: string) => router.replace(`/drivers?id=${id}`, { scroll: false });
  useEffect(() => {
    if (!selected && items[0] && window.matchMedia("(min-width: 1024px)").matches) select(items[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the first page arrives
  }, [items[0]?.id]);

  const st = stats.data;
  /** The summary tiles are quick filters: each sets one filter and clears the others. */
  const tile = (f: { status?: string; licence?: LicenceFilter; assignment?: "assigned" | "unassigned" }) => {
    setStatus(f.status ?? "");
    setLicence(f.licence ?? "");
    setAssignment(f.assignment ?? "");
  };
  const filterLabel = assignment === "assigned" ? "assigned to a vehicle" : status === "active" ? "active" : status === "on_leave" ? "on leave" : licence === "expired" ? "licence expired" : licence === "expiring_soon" ? "licence expiring in 30 days" : null;
  return (
    <>
      <PageHeader
        title="Drivers"
        description={st ? `${st.total} drivers registered` : "Drivers across your fleet"}
        actions={
          <>
            <ExportExcelButton path="/drivers/export" name="drivers" permission="driver.read" query={filters} />
            {can("driver.create") && (
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden /> Add driver
              </Button>
            )}
          </>
        }
      />
      {tabs}
      <TabPanel id="drivers-panel" value="list">
      <SummaryStrip
        items={[
          { label: "Total drivers", icon: Users, tone: "brand", value: st?.total ?? "—", onClick: () => tile({}), active: !status && !licence && !assignment },
          {
            label: "Assigned to a vehicle", icon: Truck, tone: "info",
            value: st?.assigned ?? "—",
            onClick: () => tile(assignment === "assigned" ? {} : { assignment: "assigned" }),
            active: assignment === "assigned",
          },
          { label: "Active", icon: UserCheck, tone: "good", value: st?.active ?? "—", onClick: () => tile(status === "active" ? {} : { status: "active" }), active: status === "active" },
          { label: "On leave", icon: CalendarClock, tone: "warn", value: st?.onLeave ?? "—", onClick: () => tile(status === "on_leave" ? {} : { status: "on_leave" }), active: status === "on_leave" },
          {
            label: "Licence expired / expiring", icon: IdCard, tone: "bad",
            value: st ? `${st.licenceExpired} / ${st.licenceExpiringSoon}` : "—",
            // expired → expiring in 30 days → all
            onClick: () => tile(licence === "expired" ? { licence: "expiring_soon" } : licence === "expiring_soon" ? {} : { licence: "expired" }),
            active: !!licence,
          },
        ]}
      />

      <div className="grid gap-3 lg:grid-cols-[minmax(18.75rem,23.75rem)_minmax(0,1fr)]">
        <div className={cn("vms-card flex min-h-0 flex-col lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:self-start", selected && "hidden lg:flex")}>
          <div className="grid gap-2 border-b border-border p-4">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-[1.125rem] -translate-y-1/2 text-ink-3" aria-hidden />
              <TextInput aria-label="Search drivers" placeholder="Name, ID, phone or licence" className="rounded-full border-transparent bg-surface-inset pl-11" {...searchProps} />
            </div>
            <div className="flex gap-2">
              <NativeSelect aria-label="Licence" value={licence} onChange={(e) => setLicence(e.target.value as LicenceFilter)}>
                <option value="">Any licence</option>
                <option value="expired">Licence expired</option>
                <option value="expiring_soon">Expiring in 30 days</option>
              </NativeSelect>
            </div>
          </div>
          {filterLabel && (
            <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-inset px-4 py-2 text-[0.8125rem]">
              <span>
                Showing drivers {filterLabel}
                {items.length ? ` · ${items.length}${list.hasNextPage ? "+" : ""}` : ""}
              </span>
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => tile({})}>
                Show all
              </button>
            </div>
          )}
          <ul className="max-h-[60dvh] min-h-[18.75rem] flex-1 divide-y divide-border overflow-y-auto lg:max-h-none lg:min-h-0">
            {list.isLoading &&
              Array.from({ length: 8 }, (_, i) => (
                <li key={i} className="p-3">
                  <Skeleton className="h-12" />
                </li>
              ))}
            {items.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => select(d.id)}
                  aria-current={selected === d.id ? "true" : undefined}
                  className={cn("flex w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-[120ms] hover:bg-[var(--row-hover)]", selected === d.id && "bg-surface-inset shadow-[inset_4px_0_0_var(--brand)]")}
                >
                  <span className="relative grid size-10 shrink-0 place-items-center rounded-full bg-surface-inset text-sm font-semibold">
                    {initials(d.name)}
                    <span
                      className={cn("absolute right-0 bottom-0 size-2.5 rounded-full ring-2 ring-card", d.vehicle ? "bg-brand" : d.status === "active" ? "bg-status-good" : "bg-subtle")}
                      aria-hidden
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{d.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {d.code} · {d.vehicle ? formatRegistration(d.vehicle.registrationNumber) : DRIVER_STATUS[d.status]!.label}
                    </span>
                  </span>
                  {d.licenseStatus === "expired" || d.licenseStatus === "expiring_soon" ? (
                    <StatusPill styles={EXPIRY_STATUS} value={d.licenseStatus} label={d.licenseStatus === "expired" ? "Licence" : "Soon"} />
                  ) : d.performanceScore ? (
                    <span className="text-right">
                      <span className="num block text-sm font-semibold">{Number(d.performanceScore).toFixed(0)}</span>
                      <span className="block text-xs text-muted-foreground">Score</span>
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
            {list.isError && !list.data && (
              <li>
                <QueryError query={list} what="Drivers" card={false} />
              </li>
            )}
            {!list.isLoading && !list.isError && items.length === 0 && (
              <li>
                <EmptyState icon={Users} title="No drivers found" text="Try a different search or filter." />
              </li>
            )}
            {list.hasNextPage && (
              <li className="p-2 text-center">
                <Button variant="ghost" size="sm" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
                  {list.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />}
                  Load more
                </Button>
              </li>
            )}
          </ul>
        </div>
        <div className={cn(!selected && "hidden lg:block")}>
          {selected ? (
            <>
              <Button variant="ghost" size="sm" className="mb-2 lg:hidden" onClick={() => router.replace("/drivers")}>
                ← All drivers
              </Button>
              <DriverProfile key={selected} id={selected} />
            </>
          ) : (
            <div className="vms-card">
              <EmptyState icon={UserRound} title="Select a driver" text="Choose a driver from the list to see their profile, documents and vehicle history." />
            </div>
          )}
        </div>
      </div>
      </TabPanel>
      {adding && <DriverForm open={adding} onOpenChange={setAdding} onSaved={(d) => select(d.id)} />}
    </>
  );
}

/** The driver list, and (for those who may read reports) the weekly and monthly score sheet. */
function DriversTabs() {
  const can = useCan();
  const router = useRouter();
  const params = useSearchParams();
  const scored = can("report.read");
  const tab = scored && params.get("tab") === "scores" ? "scores" : "list";
  const tabs = scored ? (
    <PillTabs
      label="Drivers view"
      panelId="drivers-panel"
      tabs={[
        { key: "list", label: "Drivers" },
        { key: "scores", label: "Driver scores" },
      ]}
      value={tab}
      onChange={(k) => router.replace(k === "scores" ? "/drivers?tab=scores" : "/drivers", { scroll: false })}
    />
  ) : null;
  return tab === "scores" ? <DriverScores tabs={tabs} /> : <DriversScreen tabs={tabs} />;
}

export default function DriversPage() {
  return (
    <Suspense>
      <DriversTabs />
    </Suspense>
  );
}
