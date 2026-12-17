"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FreightCheck, FreightCheckItem, LaneRate, Page } from "@vms/contracts";
import { ArrowRight, BadgeIndianRupee, FileUp, Loader2, Pencil, Plus, Scale, Search, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { FormRow, SheetForm } from "@/components/common/sheet-form";
import { FilterChips, Segmented } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";
import { formatDate, formatMoney } from "@/lib/format";
import { useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";
import { useSearchTerm } from "@/lib/use-debounced";
import { TabPanel, UnderlineTabs } from "@/components/common/tabs";

/**
 * Lane rate card (the client's "FG Freight" sheet) and the freight check: every trip this month
 * against the rate agreed for its lane. Loading a truck on the board takes the freight from here.
 */

const ISSUE = {
  below_rate: { label: "Below rate", cls: "tone-critical" },
  above_rate: { label: "Above rate", cls: "tone-warning" },
  no_freight: { label: "No freight", cls: "tone-warning" },
  no_rate: { label: "No rate for lane", cls: "tone-neutral" },
};

export default function RatesPage() {
  return (
    <Suspense>
      <RatesScreen />
    </Suspense>
  );
}

function RatesScreen() {
  const params = useSearchParams();
  const router = useRouter();
  const can = useCan();
  const tab = params.get("tab") === "check" ? "check" : "rates";
  return (
    <>
      <PageHeader
        title="Rate card"
        description="Agreed freight per lane, and every trip checked against it."
        actions={
          can("rate.manage") && (
            <Button variant="outline" nativeButton={false} render={<Link href="/imports" />}>
              <FileUp aria-hidden /> Import FG Freight sheet
            </Button>
          )
        }
      />
      <UnderlineTabs variant="pill"
        label="Rate card"
        panelId="rates-panel"
        tabs={[
          { key: "rates", label: "Rates", icon: BadgeIndianRupee },
          { key: "check", label: "Freight check", icon: Scale },
        ]}
        value={tab}
        onChange={(key) => router.replace(key === "rates" ? "/rates" : "/rates?tab=check")}
      />
      <TabPanel id="rates-panel" value={tab}>
        {tab === "rates" ? <RatesTab /> : <CheckTab />}
      </TabPanel>
    </>
  );
}

function RatesTab() {
  const tenant = useTenantKey();
  const can = useCan();
  const qc = useQueryClient();
  const { value: search, term, inputProps: searchProps } = useSearchTerm();
  const [current, setCurrent] = useState(true);
  const [editing, setEditing] = useState<LaneRate | "new" | null>(null);
  const [deleting, setDeleting] = useState<LaneRate | null>(null);
  const q = useInfiniteQuery({
    queryKey: [tenant, "rates", "list", term, current],
    queryFn: ({ pageParam, signal }) =>
      api<Page<LaneRate>>("/rates", { query: { ...(term ? { search: term } : {}), ...(current ? { on: localToday() } : {}), limit: 200, cursor: pageParam }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/rates/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "rates"] });
      toast.success("Rate removed");
      setDeleting(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);

  return (
    <>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative sm:max-w-sm sm:flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
          <TextInput aria-label="Search lanes" placeholder="Place or cluster" className="rounded-full border-transparent bg-surface-warm pl-11" {...searchProps} />
        </div>
        <Segmented
          label="Which rates"
          value={current ? "current" : "all"}
          onChange={(v) => setCurrent(v === "current")}
          options={[
            { value: "current", label: "In force today" },
            { value: "all", label: "All, with history" },
          ]}
        />
        {can("rate.manage") && (
          <Button className="sm:ml-auto" onClick={() => setEditing("new")}>
            <Plus aria-hidden /> Add lane
          </Button>
        )}
      </div>
      {q.isError ? (
        <div className="vms-card">
          <EmptyState icon={BadgeIndianRupee} title="Rates could not load" text={errorMessage(q.error)} action={<Button onClick={() => void q.refetch()}>Try again</Button>} />
        </div>
      ) : q.isLoading ? (
        <Skeleton className="h-48 rounded-[32px]" />
      ) : !items.length ? (
        <div className="vms-card">
          <EmptyState
            icon={BadgeIndianRupee}
            title={search ? "No lane matches" : "No rates yet"}
            text={search ? "Try another place name." : "Import the FG Freight sheet or add lanes one by one. Loads then take their freight from here and every trip is checked against it."}
            action={
              can("rate.manage") && !search ? (
                <Button nativeButton={false} render={<Link href="/imports" />}>
                  Import FG Freight sheet
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {items.map((r) => (
              <li key={r.id} className="vms-card p-5">
                <p className="flex items-center gap-1.5 font-medium">
                  {r.origin} <ArrowRight className="size-3.5 text-ink-3" aria-hidden /> {r.destination}
                </p>
                <p className="text-xs text-ink-3">{[r.customer?.name ?? "Any customer", r.vehicleType, `from ${formatDate(r.effectiveFrom)}`].filter(Boolean).join(" · ")}</p>
                <p className="mt-2 text-sm">
                  <span className="num font-semibold">{formatMoney(r.freight)}</span>
                  <span className="text-ink-3"> · loading {formatMoney(r.loading)} · unloading {formatMoney(r.unloading)} · net {formatMoney(r.netFreight)}</span>
                </p>
                {can("rate.manage") && (
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setDeleting(r)}>
                      Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div className="vms-card hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th scope="col" className="h-10 px-5 font-medium">Lane</th>
                    <th scope="col" className="h-10 px-3 font-medium">Customer · vehicle</th>
                    <th scope="col" className="h-10 px-3 font-medium whitespace-nowrap">From</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Freight</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Loading</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Unloading</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Net</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Market</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Trip adv.</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Days</th>
                    <th scope="col" className="h-10 px-5">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((r) => (
                    <tr key={r.id}>
                      <td className="px-5 py-2.5 font-medium">
                        {r.origin} → {r.destination}
                        {r.cluster && <span className="block text-xs font-normal text-ink-3">{r.cluster}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        {r.customer?.name ?? "Any customer"}
                        {r.vehicleType && <span className="block text-ink-3">{r.vehicleType}</span>}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">{formatDate(r.effectiveFrom)}</td>
                      <td className="num px-3 py-2.5 text-right font-semibold">{formatMoney(r.freight)}</td>
                      <td className="num px-3 py-2.5 text-right">{formatMoney(r.loading)}</td>
                      <td className="num px-3 py-2.5 text-right">{formatMoney(r.unloading)}</td>
                      <td className="num px-3 py-2.5 text-right">{formatMoney(r.netFreight)}</td>
                      <td className="num px-3 py-2.5 text-right">{formatMoney(r.marketFreight)}</td>
                      <td className="num px-3 py-2.5 text-right">{formatMoney(r.tripAdvance)}</td>
                      <td className="num px-3 py-2.5 text-right">{r.transitDays ?? "—"}</td>
                      <td className="px-5 py-2 text-right whitespace-nowrap">
                        {can("rate.manage") && (
                          <>
                            <Button size="icon" variant="ghost" className="size-8" aria-label={`Edit ${r.origin} to ${r.destination}`} onClick={() => setEditing(r)}>
                              <Pencil aria-hidden />
                            </Button>
                            <Button size="icon" variant="ghost" className="size-8" aria-label={`Remove ${r.origin} to ${r.destination}`} onClick={() => setDeleting(r)}>
                              <Trash2 aria-hidden />
                            </Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {q.hasNextPage && (
            <div className="p-2 text-center">
              <Button variant="ghost" size="sm" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {q.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />}
                Load more
              </Button>
            </div>
          )}
        </>
      )}
      {editing && <RateForm rate={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Remove this rate?</DialogTitle>
              <DialogDescription>
                {deleting.origin} → {deleting.destination}, {formatMoney(deleting.freight)} from {formatDate(deleting.effectiveFrom)}. Trips already booked keep their freight; the change is in the audit log.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleting(null)}>
                Keep it
              </Button>
              <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>
                Remove
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function RateForm({ rate, onClose }: { rate: LaneRate | null; onClose: () => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const customers = useQuery({
    queryKey: [tenant, "customers", "options"],
    queryFn: async () => (await api<Page<{ id: string; name: string; code: string }>>("/customers", { query: { limit: 200 } })).items,
    staleTime: 5 * 60_000,
  });
  const mrf = customers.data?.find((c) => c.name.toUpperCase() === "MRF")?.id ?? "";
  const f = useFormState({
    customerId: rate ? (rate.customer?.id ?? "") : "auto",
    origin: rate?.origin ?? "",
    destination: rate?.destination ?? "",
    vehicleType: rate?.vehicleType ?? "32 FT MXL",
    cluster: rate?.cluster ?? "",
    effectiveFrom: rate?.effectiveFrom ?? `${localToday().slice(0, 8)}01`,
    freight: rate ? String(Number(rate.freight)) : "",
    loading: rate ? String(Number(rate.loading)) : "",
    unloading: rate ? String(Number(rate.unloading)) : "",
    marketFreight: rate?.marketFreight ? String(Number(rate.marketFreight)) : "",
    tripAdvance: rate?.tripAdvance ? String(Number(rate.tripAdvance)) : "",
    transitDays: rate?.transitDays !== null && rate?.transitDays !== undefined ? String(rate.transitDays) : "",
  });
  const customerId = f.values.customerId === "auto" ? mrf : f.values.customerId;
  const n = (v: string) => (v.trim() ? Number(v) : undefined);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        customerId: customerId || null,
        origin: f.values.origin,
        destination: f.values.destination,
        vehicleType: f.values.vehicleType.trim() || undefined,
        cluster: f.values.cluster.trim() || undefined,
        effectiveFrom: f.values.effectiveFrom,
        freight: n(f.values.freight) ?? 0,
        loading: n(f.values.loading) ?? 0,
        unloading: n(f.values.unloading) ?? 0,
        marketFreight: n(f.values.marketFreight) ?? null,
        tripAdvance: n(f.values.tripAdvance) ?? null,
        transitDays: n(f.values.transitDays) ?? null,
      };
      return rate ? api<LaneRate>(`/rates/${rate.id}`, { method: "PATCH", body: { ...body, version: rate.version } }) : api<LaneRate>("/rates", { method: "POST", body });
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: [tenant, "rates"] });
      toast.success(`${r.origin} → ${r.destination}: ${formatMoney(r.freight)} saved`);
      onClose();
    },
    onError: f.fail,
  });
  const net = (n(f.values.freight) ?? 0) - (n(f.values.loading) ?? 0) - (n(f.values.unloading) ?? 0);
  return (
    <SheetForm open onOpenChange={(o) => !o && onClose()} title={rate ? "Edit rate" : "Add lane rate"} description="A new rate from a later date keeps the old one for earlier trips." busy={save.isPending} error={f.formError} onSubmit={() => save.mutate()}>
      <FormRow>
        <Field label="From (plant / place)" error={f.errors.origin} hint='"TCR" also matches "PERAMBALUR TCR"'>
          {(id, d) => <TextInput id={id} aria-describedby={d} value={f.values.origin} onChange={f.set("origin")} placeholder="AKM" autoFocus />}
        </Field>
        <Field label="To" error={f.errors.destination}>
          {(id) => <TextInput id={id} value={f.values.destination} onChange={f.set("destination")} placeholder="SALEM FDC" />}
        </Field>
        <Field label="Customer" error={f.errors.customerId}>
          {(id) => (
            <NativeSelect id={id} value={customerId} onChange={f.set("customerId")}>
              <option value="">Any customer</option>
              {customers.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label="Applies from" error={f.errors.effectiveFrom}>
          {(id) => <TextInput id={id} type="date" value={f.values.effectiveFrom} onChange={f.set("effectiveFrom")} />}
        </Field>
        <Field label="Total freight ₹" error={f.errors.freight}>
          {(id) => <TextInput id={id} inputMode="decimal" value={f.values.freight} onChange={f.set("freight")} />}
        </Field>
        <Field label="Net freight ₹" hint="Total − loading − unloading">
          {(id) => <TextInput id={id} value={net > 0 ? net.toLocaleString("en-IN") : "—"} readOnly disabled />}
        </Field>
        <Field label="Loading ₹" error={f.errors.loading}>
          {(id) => <TextInput id={id} inputMode="decimal" value={f.values.loading} onChange={f.set("loading")} />}
        </Field>
        <Field label="Unloading ₹" error={f.errors.unloading}>
          {(id) => <TextInput id={id} inputMode="decimal" value={f.values.unloading} onChange={f.set("unloading")} />}
        </Field>
        <Field label="Market freight ₹ (optional)" error={f.errors.marketFreight} hint="Paid to a hired truck on this lane">
          {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={f.values.marketFreight} onChange={f.set("marketFreight")} />}
        </Field>
        <Field label="Trip advance ₹ (optional)" error={f.errors.tripAdvance} hint="The usual trip advance on this lane; fills the amount when an advance is requested">
          {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={f.values.tripAdvance} onChange={f.set("tripAdvance")} />}
        </Field>
        <Field label="Transit days (optional)" error={f.errors.transitDays}>
          {(id) => <TextInput id={id} inputMode="numeric" value={f.values.transitDays} onChange={f.set("transitDays")} />}
        </Field>
        <Field label="Vehicle type" error={f.errors.vehicleType}>
          {(id) => <TextInput id={id} value={f.values.vehicleType} onChange={f.set("vehicleType")} />}
        </Field>
        <Field label="Cluster (optional)" error={f.errors.cluster}>
          {(id) => <TextInput id={id} value={f.values.cluster} onChange={f.set("cluster")} placeholder="S1" />}
        </Field>
      </FormRow>
    </SheetForm>
  );
}

function CheckTab() {
  const tenant = useTenantKey();
  const [month, setMonth] = useState(localToday().slice(0, 7));
  const [issue, setIssue] = useState<FreightCheckItem["issue"] | "problems">("problems");
  const q = useQuery({ queryKey: [tenant, "rates", "check", month], queryFn: () => api<FreightCheck>("/rates/check", { query: { month } }) });
  const all = q.data?.items ?? [];
  const items = issue === "problems" ? all.filter((i) => i.issue !== "no_rate") : all.filter((i) => i.issue === issue);
  const count = (k: FreightCheckItem["issue"]) => all.filter((i) => i.issue === k).length;
  return (
    <>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <TextInput aria-label="Month" type="month" className="sm:w-48" value={month} max={localToday().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        {q.data && (
          <p className="text-sm text-ink-3">
            {q.data.checked} trips · <span className="text-status-good">{q.data.matched} match the rate card</span> · {q.data.items.length} to look at
          </p>
        )}
      </div>
      <div className="-mx-3 mb-3 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0">
        <FilterChips
          scrollOnPhone
          label="Issue"
          value={issue}
          onChange={setIssue}
          options={[
            { value: "problems" as const, label: "Differences", count: all.length - count("no_rate") },
            { value: "below_rate" as const, label: "Below rate", count: count("below_rate") },
            { value: "above_rate" as const, label: "Above rate", count: count("above_rate") },
            { value: "no_freight" as const, label: "No freight", count: count("no_freight") },
            { value: "no_rate" as const, label: "No rate for lane", count: count("no_rate") },
          ]}
        />
      </div>
      {q.isLoading ? (
        <Skeleton className="h-48 rounded-[32px]" />
      ) : !items.length ? (
        <div className="vms-card">
          <EmptyState
            icon={Scale}
            title={issue === "no_rate" ? "Every lane has a rate" : "No differences"}
            text={q.data?.checked ? "Every trip's freight in this view matches the agreed rate." : "No trips ran this month yet."}
          />
        </div>
      ) : (
        <div className="vms-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th scope="col" className="h-10 px-5 font-medium">Trip</th>
                  <th scope="col" className="h-10 px-3 font-medium">Lane</th>
                  <th scope="col" className="h-10 px-3 text-right font-medium">Freight</th>
                  <th scope="col" className="h-10 px-3 text-right font-medium">Rate card</th>
                  <th scope="col" className="h-10 px-3 text-right font-medium">Difference</th>
                  <th scope="col" className="h-10 px-5 font-medium">Issue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((i) => (
                  <tr key={i.tripId}>
                    <td className="px-5 py-2.5 whitespace-nowrap">
                      <Link href={`/trips/view?id=${i.tripId}`} className="font-medium hover:underline">
                        {i.lrNumber ? `LR ${i.lrNumber}` : i.code}
                      </Link>
                      <span className="block text-xs text-ink-3">
                        {formatDate(i.date)} · {i.vehicle ?? "—"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      {i.origin} → {i.destination}
                      {i.customerName && <span className="block text-xs text-ink-3">{i.customerName}</span>}
                    </td>
                    <td className="num px-3 py-2.5 text-right">{formatMoney(i.freight)}</td>
                    <td className="num px-3 py-2.5 text-right">{formatMoney(i.rate)}</td>
                    <td className={cn("num px-3 py-2.5 text-right font-medium", Number(i.difference) < 0 && "text-status-critical", Number(i.difference) > 0 && "text-status-warning")}>
                      {i.difference ? `${Number(i.difference) > 0 ? "+" : ""}${formatMoney(i.difference)}` : "—"}
                    </td>
                    <td className="px-5 py-2.5">
                      <span className={cn("inline-flex h-[22px] items-center rounded-full px-2.5 text-xs font-semibold whitespace-nowrap", ISSUE[i.issue].cls)}>{ISSUE[i.issue].label}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
