"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { type CategoryItem, type EfficiencyMetrics, type EfficiencyResponse, type EntryItem, FUEL_EVENT_LABELS, FUEL_FLAG_LABELS, type FuelEventItem, type FuelTransactionItem } from "@vms/contracts";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarDays, Fuel, Gauge, IndianRupee, Plus, Receipt, Route, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { NativeSelect } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { FilterChips, StatusPill } from "@/components/common/status";
import { EntryDialog, ShowMore, useCursorList, useLoadAll } from "@/components/finance/finance-ui";
import { FUEL_EVENT_STATUS, FUEL_STATUS, FuelDialog, RejectDialog, ResolveDialog, useInvalidateFuel } from "@/components/fuel/fuel-ui";
import { formatWhen } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatInt, formatMoney, formatRegistration } from "@/lib/format";
import { openFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { addDays } from "@vms/domain";
import { localToday } from "@/lib/dates";
import { QueryError } from "@/components/common/query-error";
import { TabPanel, UnderlineTabs } from "@/components/common/tabs";

type Tab = "overview" | "transactions" | "anomalies" | "toll";
const n1 = (v: number | null) => (v === null ? "—" : v.toFixed(2));

function Change({ now, before, better }: { now: number | null; before: number | null; better: "up" | "down" }) {
  if (now === null || before === null || before === 0) return null;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return null;
  const good = better === "up" ? pct > 0 : pct < 0;
  const Icon = pct > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("ml-1 inline-flex items-center text-xs font-medium", good ? "text-status-good" : "text-status-critical")}>
      <Icon className="size-3" aria-hidden />
      {Math.abs(pct)}%
    </span>
  );
}

function Overview({ data }: { data: EfficiencyResponse }) {
  const t = data.totals;
  const p: EfficiencyMetrics = data.previous;
  const rows = data.trend.map((d) => ({ ...d, label: new Date(`${d.date}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }) }));
  return (
    <>
      <SummaryStrip
        items={[
          { label: "Mileage (km/l)", icon: Gauge, tone: "good", value: <>{n1(t.kmPerLitre)}<Change now={t.kmPerLitre} before={p.kmPerLitre} better="up" /></> },
          { label: "Fuel cost per km", icon: IndianRupee, tone: "warn", value: <>{t.costPerKm === null ? "—" : `₹${t.costPerKm.toFixed(2)}`}<Change now={t.costPerKm} before={p.costPerKm} better="down" /></> },
          { label: "Litres", icon: Fuel, tone: "brand", value: formatInt(Math.round(t.litres)) },
          { label: "Fuel cost", icon: Wallet, tone: "info", value: formatMoney(t.cost.toFixed(2)) },
          { label: "Litres per day", icon: CalendarDays, tone: "neutral", value: formatInt(Math.round(t.litresPerDay)) },
          { label: "Distance (km)", icon: Route, tone: "info", value: formatInt(Math.round(t.distanceKm)) },
        ]}
      />
      <div className="grid gap-3 xl:grid-cols-2">
        <Panel title="Fuel per day" description="Litres filled per day (rejected bills excluded)">
          <StackedBarChart rows={rows} series={[{ key: "litres", label: "Litres", slot: 1 }]} summary="Litres of fuel per day" valueLabel="litres" />
        </Panel>
        <Panel title="Distance per day" description="Kilometres of completed trips">
          <StackedBarChart rows={rows} series={[{ key: "distanceKm", label: "Kilometres", slot: 3 }]} summary="Kilometres driven per day" valueLabel="km" />
        </Panel>
      </div>
      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Vehicle ranking" description="Best mileage first. Abnormal: outside half to double the usual km/l for the vehicle type." bodyClassName="p-0">
          <div className="max-h-[32.5rem] overflow-auto">
            <table className="w-full text-sm" data-testid="vehicle-ranking">
              <thead className="sticky top-0 bg-surface-inset text-left text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2.5 sm:px-6 font-medium">#</th>
                  <th className="py-2.5 pr-3 font-medium">Vehicle</th>
                  <th className="py-2.5 pr-3 text-right font-medium">km/l</th>
                  <th className="py-2.5 pr-3 text-right font-medium">₹/km</th>
                  <th className="py-2.5 pr-3 text-right font-medium">Litres</th>
                  <th className="py-2 pr-5 sm:pr-6 text-right font-medium">Km</th>
                </tr>
              </thead>
              <tbody>
                {data.vehicles.map((v, i) => (
                  <tr key={v.vehicle.id} className="border-t border-border">
                    <td className="px-5 py-2.5 sm:px-6 num text-muted-foreground">{i + 1}</td>
                    <td className="py-2.5 pr-3">
                      <Link href={`/vehicles/view?id=${v.vehicle.id}`} className="font-medium hover:underline">
                        {formatRegistration(v.vehicle.registrationNumber)}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {v.vendor.name} · {v.trips} trips
                        {v.anomalies > 0 && <span className="text-status-critical"> · {v.anomalies} anomalies</span>}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-right num">
                      {n1(v.kmPerLitre)}
                      {v.abnormal && (
                        <span className="ml-1 inline-flex items-center gap-0.5 text-xs text-status-critical" title="Abnormal mileage for this vehicle type">
                          <AlertTriangle className="size-3" aria-hidden /> abnormal
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-right num">{v.costPerKm === null ? "—" : v.costPerKm.toFixed(2)}</td>
                    <td className="py-2.5 pr-3 text-right num">{Math.round(v.litres)}</td>
                    <td className="py-2 pr-5 sm:pr-6 text-right num">{Math.round(v.distanceKm)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Driver comparison" description="Distance driven against fuel recorded by each driver." bodyClassName="p-0">
          <div className="max-h-[32.5rem] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface-inset text-left text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2.5 sm:px-6 font-medium">Driver</th>
                  <th className="py-2.5 pr-3 text-right font-medium">km/l</th>
                  <th className="py-2 pr-5 sm:pr-6 text-right font-medium">Trips</th>
                </tr>
              </thead>
              <tbody>
                {data.drivers.map((d) => (
                  <tr key={d.driver.id} className="border-t border-border">
                    <td className="px-5 py-2.5 sm:px-6">
                      {d.driver.name}
                      <span className="block text-xs text-muted-foreground">{d.vendor.name}</span>
                    </td>
                    <td className="py-2.5 pr-3 text-right num">{n1(d.kmPerLitre)}</td>
                    <td className="py-2 pr-5 sm:pr-6 text-right num">{d.trips}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </>
  );
}

function Transactions({ vendorId }: { vendorId: string }) {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateFuel();
  const [status, setStatus] = useState<"all" | "pending" | "approved" | "rejected">("pending");
  const [rejecting, setRejecting] = useState<FuelTransactionItem | null>(null);
  const { list, items } = useCursorList<FuelTransactionItem>([tenant, "fuel", "transactions", status, vendorId], "/fuel/transactions", { status: status === "all" ? undefined : status, vendorId: vendorId || undefined });
  const approve = useMutation({
    mutationFn: (t: FuelTransactionItem) => api(`/fuel/transactions/${t.id}/approve`, { method: "POST", body: { version: t.version } }),
    onSuccess: () => {
      invalidate();
      toast.success("Approved");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Panel
      title="Fuel records"
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <ExportExcelButton path="/fuel/transactions/export" name="fuel" permission="fuel.read" size="sm" query={{ status: status === "all" ? undefined : status, vendorId: vendorId || undefined }} />
          <FilterChips
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "pending", label: "Pending" },
            { value: "approved", label: "Approved" },
            { value: "rejected", label: "Rejected" },
            { value: "all", label: "All" },
          ]}
          />
        </span>
      }
      bodyClassName="p-0"
    >
      {list.isError && !list.data ? (
        <QueryError query={list} what="Fuel and toll entries" card={false} />
      ) : list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !items.length ? (
        <EmptyState icon={Fuel} title="Nothing here" text={status === "pending" ? "No fuel records wait for approval." : "No fuel records match."} />
      ) : (
        <ul className="divide-y divide-border" data-testid="fuel-records">
          {items.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 px-5 py-3 sm:px-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  {formatRegistration(t.vehicle.registrationNumber)} · {t.litres} L · {formatMoney(t.totalCost)}
                  {t.sensorVerified && <span className="ml-2 text-xs font-normal text-status-good">✓ sensor confirmed</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatWhen(t.filledAt)} · {t.stationName ?? "station not given"} · {t.driver?.name ?? t.vendor.name}
                  {t.odometerKm && ` · ${t.odometerKm} km`}
                  {t.tripCode && ` · ${t.tripCode}`}
                </p>
                {t.flags.length > 0 && (
                  <p className="mt-1 flex flex-wrap gap-1">
                    {t.flags.map((f) => (
                      <span key={f} className="tone-warning inline-flex h-[1.375rem] items-center gap-1 rounded-full px-2.5 text-xs font-semibold">
                        <AlertTriangle className="size-3" aria-hidden /> {FUEL_FLAG_LABELS[f] ?? f}
                      </span>
                    ))}
                  </p>
                )}
                {t.rejectReason && <p className="mt-1 text-xs text-muted-foreground">Rejected: {t.rejectReason}</p>}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {t.receipt && (
                  <Button size="sm" variant="ghost" onClick={() => void openFile(t.receipt!.id).catch((e) => toast.error(errorMessage(e)))}>
                    <Receipt aria-hidden /> Bill
                  </Button>
                )}
                <StatusPill styles={FUEL_STATUS} value={t.status} />
                {t.status === "pending" && can("fuel.approve") && (
                  <>
                    <Button size="sm" onClick={() => approve.mutate(t)} disabled={approve.isPending}>
                      Approve
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setRejecting(t)}>
                      Reject
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ShowMore list={list} />
      {rejecting && <RejectDialog item={rejecting} onClose={() => setRejecting(null)} />}
    </Panel>
  );
}

function Anomalies() {
  const tenant = useTenantKey();
  const can = useCan();
  const [open, setOpen] = useState(true);
  const [resolving, setResolving] = useState<FuelEventItem | null>(null);
  const { list, items } = useCursorList<FuelEventItem>([tenant, "fuel", "events", open], "/fuel/events", { open: open ? "true" : undefined });
  return (
    <Panel
      title="Fuel anomalies"
      description="Sudden drops, refills without a bill and bills without a refill, from the tank sensors."
      actions={
        <FilterChips
          label="Show"
          value={open ? "open" : "all"}
          onChange={(v) => setOpen(v === "open")}
          options={[
            { value: "open", label: "To review" },
            { value: "all", label: "All events" },
          ]}
        />
      }
      bodyClassName="p-0"
    >
      {list.isError && !list.data ? (
        <QueryError query={list} what="Fuel anomalies" card={false} />
      ) : list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !items.length ? (
        <EmptyState icon={AlertTriangle} title="No anomalies" text="Nothing needs a look." />
      ) : (
        <ul className="divide-y divide-border" data-testid="fuel-anomalies">
          {items.map((e) => (
            <li key={e.id} className="flex flex-col gap-2 px-5 py-3 sm:px-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-sm">
                <p className="font-medium">
                  {FUEL_EVENT_LABELS[e.type]} · {formatRegistration(e.vehicle.registrationNumber)}
                  {e.deltaLitres && <span className="font-normal num"> · {Math.abs(Number(e.deltaLitres)).toFixed(0)} L</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatWhen(e.detectedAt)} · {e.vendor.name}
                  {e.stationary && " · vehicle was standing still"}
                  {e.litresBefore && e.litresAfter && ` · tank ${Number(e.litresBefore).toFixed(0)} → ${Number(e.litresAfter).toFixed(0)} L`}
                  {e.resolution && ` · ${e.resolution}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <StatusPill styles={FUEL_EVENT_STATUS} value={e.status} />
                {e.status === "open" && can("fuel.approve") && (
                  <Button size="sm" variant="outline" onClick={() => setResolving(e)}>
                    Resolve
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ShowMore list={list} />
      {resolving && <ResolveDialog event={resolving} onClose={() => setResolving(null)} />}
    </Panel>
  );
}

function FuelScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const tab = (useSearchParams().get("tab") as Tab | null) ?? "overview";
  const [days, setDays] = useState(30);
  const vendorId = "";
  const [adding, setAdding] = useState(false);
  const report = useQuery({
    enabled: can("fuel.read"),
    queryKey: [tenant, "fuel", "efficiency", days, vendorId],
    queryFn: () => {
      const to = new Date();
      return api<EfficiencyResponse>("/fuel/efficiency", { query: { from: new Date(to.getTime() - days * 86_400_000).toISOString(), to: to.toISOString(), vendorId: vendorId || undefined } });
    },
  });
  // Drivers record fuel for their vehicle but do not see the fleet's figures.
  if (!can("fuel.read")) {
    return (
      <>
        <PageHeader title="Fuel" description="Record each fill with the bill. It works without signal and is sent when you are back online." />
        <section className="vms-card">
          <EmptyState icon={Fuel} title="Filled up?" text="Enter the litres and amount, and take a photo of the bill." action={<Button onClick={() => setAdding(true)}>Record fuel</Button>} />
        </section>
        {adding && <FuelDialog onClose={() => setAdding(false)} />}
      </>
    );
  }
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: "overview", label: "Efficiency" },
    { key: "transactions", label: "Fuel records", count: report.data?.pendingApproval },
    { key: "anomalies", label: "Anomalies", count: report.data?.openAnomalies },
    ...(can("finance.read") ? [{ key: "toll" as Tab, label: "Toll" }] : []),
  ];
  return (
    <>
      <PageHeader
        title="Fuel & toll"
        description="Fuel bills, tank sensors and distance driven: mileage, cost per km and anomalies. Tolls paid are on the Toll tab."
        actions={
          <>
            <NativeSelect aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-40 rounded-full">
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </NativeSelect>
            {can("fuel.create") && (
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden /> Record fuel
              </Button>
            )}
          </>
        }
      />
      <UnderlineTabs
        variant="pill"
        scroll
        label="Fuel sections"
        panelId="fuel-panel"
        tabs={tabs.map((t) => ({ key: t.key, label: t.label, extra: !!t.count && <span className="tone-critical num inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold">{t.count}</span> }))}
        value={tab}
        onChange={(key) => router.replace(`/fuel?tab=${key}`)}
      />
      <TabPanel id="fuel-panel" value={tab}>
        {tab === "overview" && (report.data ? <Overview data={report.data} /> : report.isError ? <QueryError query={report} what="Fuel efficiency" /> : <Skeleton className="h-[26.25rem] rounded-2xl" />)}
        {tab === "transactions" && <Transactions vendorId={vendorId} />}
        {tab === "anomalies" && <Anomalies />}
        {tab === "toll" && <Tolls days={days} vendorId={vendorId} />}
      </TabPanel>
      {adding && <FuelDialog onClose={() => setAdding(false)} />}
    </>
  );
}

/**
 * Tolls paid: expense entries in the Toll / FASTag category (recorded in Expenses & income or from
 * the booking sheet's toll column), with the per-trip estimate from the lane distance one click away.
 */
function Tolls({ days, vendorId }: { days: number; vendorId: string }) {
  const tenant = useTenantKey();
  const categories = useQuery({ queryKey: [tenant, "finance", "categories"], queryFn: () => api<CategoryItem[]>("/finance/categories"), staleTime: 10 * 60_000 });
  const toll = categories.data?.find((c) => c.code === "toll");
  const [today] = useState(() => localToday());
  const from = addDays(today, -days);
  const [recording, setRecording] = useState(false);
  const can = useCan();
  // Posted tolls only, every page of the period, so the total below is the total of all of them.
  const { list: entries, items: rows } = useCursorList<EntryItem>([tenant, "finance", "toll", from, vendorId, toll?.id], "/finance/entries", { kind: "expense", status: "posted", categoryId: toll?.id, from, vendorId: vendorId || undefined }, !!toll);
  useLoadAll(entries);
  const loadingAll = entries.isLoading || entries.hasNextPage;
  const total = rows.reduce((t, e) => t + Number(e.total), 0);
  return (
    <Panel
      title="Tolls paid"
      description={`Toll / FASTag expenses since ${new Date(`${from}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} · ${loadingAll ? "…" : formatMoney(String(total))}`}
      actions={
        <span className="flex flex-wrap gap-2">
          <ExportExcelButton
            path="/finance/entries/export"
            name="toll"
            permission="finance.read"
            size="sm"
            query={{ kind: "expense", status: "posted", categoryId: toll?.id, from, vendorId: vendorId || undefined }}
          />
          <Button size="sm" variant="outline" nativeButton={false} render={<Link href="/reports?report=toll" />}>
            Toll estimate per trip
          </Button>
          {can("finance.create") && toll && (
            <Button size="sm" variant="outline" onClick={() => setRecording(true)}>
              Record a toll
            </Button>
          )}
        </span>
      }
      bodyClassName="p-0"
    >
      {entries.isError || (categories.isError && !categories.data) ? (
        <QueryError query={entries.isError ? entries : categories} what="Tolls" card={false} />
      ) : entries.isLoading || categories.isLoading || entries.hasNextPage ? (
        <Skeleton className="m-4 h-32" />
      ) : !rows.length ? (
        <EmptyState icon={Receipt} title="No tolls recorded" text="Tolls entered in Expenses & income (category Toll / FASTag) or imported from the booking sheet appear here." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-sm">
            <thead className="bg-surface-inset text-left text-xs text-ink-3">
              <tr>
                <th scope="col" className="px-5 py-2.5 sm:px-6 font-medium">Date</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Vehicle · trip</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Details</th>
                <th scope="col" className="px-5 py-2.5 sm:px-6 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className="px-5 py-2.5 sm:px-6 whitespace-nowrap">{new Date(`${e.entryDate}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</td>
                  <td className="px-3 py-2.5 text-xs">
                    <span className="font-medium">{e.vehicle ? formatRegistration(e.vehicle.registrationNumber) : "—"}</span>
                    {e.trip && <span className="block text-muted-foreground">{e.trip.code}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-xs">{[e.description, e.reference].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="px-5 py-2.5 sm:px-6 text-right num">{formatMoney(e.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {recording && toll && <EntryDialog categoryId={toll.id} onClose={() => setRecording(false)} />}
    </Panel>
  );
}

export default function FuelPage() {
  return (
    <Suspense>
      <FuelScreen />
    </Suspense>
  );
}
