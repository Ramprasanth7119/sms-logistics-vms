"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { Page, TripListItem, TripStats } from "@vms/contracts";
import { AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, Loader2, Navigation, PauseCircle, Plus, Route, Search, Send } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { FilterChips, StatusPill, TRIP_STATUS } from "@/components/common/status";
import { TripForm } from "@/components/trips/trip-form";
import { DelayBadge, formatWhen, ProgressBar } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatMoney, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

type View = "active" | "upcoming" | "history";

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Route2({ t }: { t: TripListItem }) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 truncate text-sm font-medium">
        <span className="truncate">{t.origin.name}</span>
        <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate">{t.destination.name}</span>
      </p>
      <p className="truncate text-xs text-muted-foreground">
        {[t.customer?.name, t.stopCount > 2 ? `${t.stopCount - 2} stop${t.stopCount > 3 ? "s" : ""} on the way` : null, t.cargoDescription].filter(Boolean).join(" · ") || "—"}
      </p>
    </div>
  );
}

/** One row of the board: departures and arrivals at a glance. */
function BoardRow({ t, view }: { t: TripListItem; view: View }) {
  const eta = t.status === "running" ? t.etaAt : t.arrivedAt ?? t.expectedArrivalAt;
  return (
    <Link
      href={`/trips/view?id=${t.id}`}
      data-testid="trip-row"
      className={cn(
        "vms-card vms-interactive grid gap-x-4 gap-y-1.5 px-4 py-2.5 outline-none focus-visible:ring-3 focus-visible:ring-primary/30",
        "grid-cols-[1fr_auto] lg:grid-cols-[10rem_10rem_minmax(0,1fr)_5rem_5rem_9rem_8.5rem] lg:items-center",
        t.delayMinutes >= 60 && "ring-1 ring-status-critical/40",
      )}
    >
      <div className="min-w-0">
        <p className="font-semibold whitespace-nowrap tabular-nums">{t.code}</p>
        <p className="truncate text-xs text-muted-foreground">{t.lrNumber ?? "No LR yet"}</p>
      </div>
      <div className="flex justify-end lg:hidden">
        <StatusPill styles={TRIP_STATUS} value={t.status} />
      </div>
      <div className="col-span-2 min-w-0 lg:col-span-1">
        <p className="truncate text-sm font-medium tracking-wide">{t.vehicle ? formatRegistration(t.vehicle.registrationNumber) : "No vehicle"}</p>
        <p className="truncate text-xs text-muted-foreground">{t.driver?.name ?? t.vendor.name}</p>
      </div>
      <div className="col-span-2 lg:col-span-1">
        <Route2 t={t} />
      </div>
      <div className="text-sm tabular-nums">
        <p className="text-[0.7rem] text-muted-foreground uppercase lg:hidden">Departure</p>
        <p className={cn(t.startedAt && "font-medium")}>{formatWhen(t.startedAt ?? t.plannedDepartureAt)}</p>
        {t.startedAt && t.plannedDepartureAt && <p className="text-xs text-muted-foreground">plan {formatWhen(t.plannedDepartureAt)}</p>}
      </div>
      <div className="text-sm tabular-nums">
        <p className="text-[0.7rem] text-muted-foreground uppercase lg:hidden">{t.status === "running" ? "ETA" : "Arrival"}</p>
        <p className="font-medium">{formatWhen(eta)}</p>
        {t.remainingKm !== null && t.status === "running" && <p className="text-xs text-muted-foreground">{Math.round(t.remainingKm)} km to go</p>}
      </div>
      <div className="col-span-2 lg:col-span-1">
        {view === "history" ? (
          <p className="text-sm tabular-nums">
            {t.actualDistanceKm ? `${Number(t.actualDistanceKm).toFixed(0)} km` : "—"}
            <span className="text-muted-foreground"> · {formatMoney(t.incomeAmount)}</span>
          </p>
        ) : (
          <div className="flex items-center gap-2">
            <ProgressBar value={t.progressPct ?? (t.status === "arrived" ? 100 : null)} />
            <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{t.progressPct !== null ? `${t.progressPct}%` : ""}</span>
          </div>
        )}
      </div>
      <div className="hidden flex-wrap items-center gap-1.5 lg:flex">
        <StatusPill styles={TRIP_STATUS} value={t.status} />
        {t.swapped && <span className="text-xs text-muted-foreground">swapped</span>}
        <DelayBadge minutes={t.delayMinutes} />
      </div>
      {t.delayMinutes > 0 && (
        <div className="col-span-2 lg:hidden">
          <DelayBadge minutes={t.delayMinutes} />
        </div>
      )}
    </Link>
  );
}

function TripsScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const params = useSearchParams();
  const view = (params.get("view") as View | null) ?? "active";
  const setView = (v: View) => router.replace(`/trips?view=${v}`);
  const [search, setSearch] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [delayed, setDelayed] = useState(false);
  const [adding, setAdding] = useState(false);
  const q = useDebounced(search);
  const vendors = useVendorOptions();

  const stats = useQuery({ queryKey: [tenant, "trips", "stats"], queryFn: () => api<TripStats>("/trips/stats"), refetchInterval: 30_000 });
  const query = { view, search: q, vendorId, delayed: delayed ? "true" : undefined };
  const list = useInfiniteQuery({
    queryKey: [tenant, "trips", "list", query],
    queryFn: ({ pageParam }) => api<Page<TripListItem>>("/trips", { query: { ...query, limit: 40, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: view === "active" ? 30_000 : false,
  });
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sentinel.current) return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && list.hasNextPage && !list.isFetchingNextPage && void list.fetchNextPage(), { rootMargin: "400px" });
    io.observe(sentinel.current);
    return () => io.disconnect();
  });
  const s = stats.data;

  return (
    <>
      <PageHeader
        title="Trips"
        description={s ? `${s.running} in transit · ${s.completedToday} completed today · ${formatMoney(s.incomeToday)} earned today` : "Departures and arrivals"}
        actions={
          can("trip.create") && (
            <Button onClick={() => setAdding(true)} className="vms-shine">
              <Plus aria-hidden /> New trip
            </Button>
          )
        }
      />
      <SummaryStrip
        items={[
          { label: "In transit", value: s?.running ?? "—", icon: Navigation, tone: "blue", onClick: () => setView("active"), active: view === "active" && !delayed },
          { label: "Dispatched", value: s?.dispatched ?? "—", icon: Send, tone: "violet" },
          { label: "Delayed", value: s?.delayed ?? "—", icon: AlertTriangle, tone: "red", onClick: () => setDelayed(true), active: delayed },
          { label: "On hold", value: s?.onHold ?? "—", icon: PauseCircle, tone: "amber" },
          { label: "Upcoming", value: s ? s.draft + s.scheduled + s.assigned : "—", icon: CalendarClock, tone: "slate", onClick: () => setView("upcoming"), active: view === "upcoming" },
          { label: "Completed today", value: s?.completedToday ?? "—", icon: CheckCircle2, tone: "emerald", onClick: () => setView("history"), active: view === "history" },
        ]}
      />
      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center">
        <FilterChips
          label="View"
          value={view}
          onChange={(v) => {
            setDelayed(false);
            setView(v);
          }}
          options={[
            { value: "active", label: "Under way" },
            { value: "upcoming", label: "Upcoming" },
            { value: "history", label: "History" },
          ]}
        />
        {delayed && (
          <Button variant="outline" size="sm" onClick={() => setDelayed(false)}>
            Delayed only ✕
          </Button>
        )}
        <div className="flex gap-2 xl:ml-auto">
          <div className="relative w-full xl:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <TextInput aria-label="Search trips" placeholder="Trip or LR number" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {(vendors.data?.length ?? 0) > 1 && (
            <NativeSelect aria-label="Vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="w-40">
              <option value="">All vendors</option>
              {vendors.data!.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </div>
      </div>

      <div className="mb-2 hidden grid-cols-[10rem_10rem_minmax(0,1fr)_5rem_5rem_9rem_8.5rem] gap-x-4 px-4 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase lg:grid">
        <span>Trip / LR</span>
        <span>Vehicle / driver</span>
        <span>Route</span>
        <span>Departure</span>
        <span>{view === "history" ? "Arrival" : "ETA"}</span>
        <span>{view === "history" ? "Distance · income" : "Progress"}</span>
        <span>Status</span>
      </div>
      {list.isLoading ? (
        <div className="grid gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[76px] rounded-[var(--radius)]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="vms-card">
          <EmptyState icon={Route} title="No trips here" text={view === "active" ? "No trip is under way right now." : q || vendorId || delayed ? "Try different filters." : "Trips you plan appear here."} />
        </div>
      ) : (
        <div className="grid gap-2">
          {items.map((t) => (
            <BoardRow key={t.id} t={t} view={view} />
          ))}
          <div ref={sentinel} className="flex justify-center py-4" aria-hidden>
            {list.isFetchingNextPage && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
          </div>
        </div>
      )}
      {can("trip.create") && adding && <TripForm open={adding} onOpenChange={setAdding} />}
    </>
  );
}

export default function TripsPage() {
  return (
    <Suspense>
      <TripsScreen />
    </Suspense>
  );
}
