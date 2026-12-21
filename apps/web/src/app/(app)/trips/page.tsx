"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { INDENT_TYPE_LABELS, INDENT_TYPES, type Page, TRIP_PAYMENT_FILTERS, type TripPaymentFilter, type TripListItem, type TripStats } from "@vms/contracts";
import { AlertTriangle, BadgeCheck, Clock, Loader2, Navigation, PauseCircle, Plus, Route, Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ClientChoiceSelect } from "@/components/trips/client-choice";
import { choiceFilter } from "@/lib/sheet/client-choice";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { FilterChips } from "@/components/common/status";
import { PillTabs, TabPanel } from "@/components/common/tabs";
import { CreateTripDialog, usePrefetchCreateTrip, useTripBoard } from "@/components/trips/create-trip-dialog";
import { TripHistoryExport } from "@/components/trips/history-export";
import { TripForm } from "@/components/trips/trip-form";
import { TripPayments } from "@/components/trips/trip-payments";
import { Button, buttonVariants } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useIsDesk, useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDebounced } from "@/lib/use-debounced";
import { QueryError } from "@/components/common/query-error";
import { BOARD_COLS, BoardRow, nearDestination, View, WIDE } from "@/components/trips/board-row";

function TripsScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const params = useSearchParams();
  const canPayments = can("finance.read");
  const payments = canPayments && params.get("view") === "payments";
  const asked = params.get("view");
  const view: View = asked === "upcoming" || asked === "history" ? asked : "active";
  const payment = TRIP_PAYMENT_FILTERS.find((p) => p === params.get("payment")) as TripPaymentFilter | undefined;
  const setView = (v: View | "payments") => router.replace(`/trips?view=${v}`);
  const [search, setSearch] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [delayed, setDelayed] = useState(() => params.get("delayed") === "1");
  const [indentType, setIndentType] = useState("");
  const [pace, setPace] = useState<"all" | "late" | "ontime" | "near">("all");
  // "quick": the short Create trip form; "full": the long form (waypoints, drafts, cargo).
  const desk = useIsDesk();
  // ?new=1 opens the same form as the Create trip button: the long one for a desk or a user who cannot assign.
  const [adding, setAdding] = useState<false | "quick" | "full">(() => (params.get("new") ? (can("trip.assign") && !desk ? "quick" : "full") : false));
  usePrefetchCreateTrip(can("trip.create") && can("trip.assign") && !desk);
  const board = useTripBoard(can("vehicle.read"));
  const q = useDebounced(search.trim());

  const stats = useQuery({
    queryKey: [tenant, "trips", "stats"],
    queryFn: () => api<TripStats>("/trips/stats"),
    refetchInterval: 30_000,
  });
  const query = {
    view,
    search: q,
    ...choiceFilter(customerId),
    delayed: delayed ? "true" : undefined,
    indentType: indentType || undefined,
  };
  const list = useInfiniteQuery({
    queryKey: [tenant, "trips", "list", query],
    enabled: !payments,
    queryFn: ({ pageParam, signal }) =>
      api<Page<TripListItem>>("/trips", {
        query: { ...query, limit: 40, cursor: pageParam },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    // Trips under way refresh every 30 s, while only the first page is loaded (more pages would
    // all be downloaded again each time; the refresh button reloads them on request).
    refetchInterval: (q) => (view === "active" && (q.state.data?.pages.length ?? 1) <= 1 ? 30_000 : false),
  });
  const allItems = useMemo(
    () => list.data?.pages.flatMap((p) => p.items) ?? [],
    [list.data],
  );
  const paceOf = (t: TripListItem) =>
    t.status !== "running" ? "ontime" : t.delayMinutes > 0 ? "late" : nearDestination(t) ? "near" : "ontime";
  const paceCount = useMemo(() => {
    const c = { all: allItems.length, late: 0, ontime: 0, near: 0 };
    for (const t of allItems) c[paceOf(t)]++;
    return c;
  }, [allItems]);
  const items = useMemo(
    () => (view === "active" && pace !== "all" ? allItems.filter((t) => paceOf(t) === pace) : allItems),
    [allItems, pace, view],
  );
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sentinel.current) return;
    const io = new IntersectionObserver(
      (e) =>
        e[0]?.isIntersecting &&
        list.hasNextPage &&
        !list.isFetchingNextPage &&
        void list.fetchNextPage(),
      { rootMargin: "400px" },
    );
    io.observe(sentinel.current);
    return () => io.disconnect();
  });
  const s = stats.data;

  return (
    <>
      <PageHeader
        title="Trips"
        description={
          s
            ? `${s.running} in transit · ${s.completedToday} completed today${desk ? "" : ` · ${formatMoney(s.incomeToday)} earned today`}`
            : "Departures and arrivals"
        }
        actions={
          <>
            {/* The pace chips (late / near / on time) filter in the browser, so the file holds the whole tab. */}
            {!payments && <ExportExcelButton path={desk ? "/desk/trips/export" : "/trips/export"} name="trips" permission="trip.read" query={query} />}
            <Link href="/trips/sheet" className={buttonVariants({ variant: "outline" })}>
              Sheet view
            </Link>
            {can("trip.create") && (
              <Button onClick={() => setAdding(can("trip.assign") && !desk ? "quick" : "full")}>
                <Plus aria-hidden /> Create trip
              </Button>
            )}
          </>
        }
      />
      {!payments && <SummaryStrip
        items={[
          // the day as the client reads it: no load → waiting for load → in transit (trucks, as on the daily
          // board) → completed today; then the exceptions (trips)
          // a desk login has no daily board to open
          ...(desk ? [] : [{ label: "No load", icon: PauseCircle, tone: "neutral" as const, value: board.data?.counts.available ?? "—", onClick: () => router.push("/board?status=available") }]),
          {
            label: "Waiting for load", icon: Clock, tone: "warn" as const,
            // trucks, counted as on the daily board (a load queued behind a running trip is not a waiting truck)
            value: board.data?.counts.waiting_loading ?? (s ? s.assigned + s.dispatched : "—"),
            onClick: () => {
              setDelayed(false);
              setView("upcoming");
            },
            active: view === "upcoming" && !delayed,
          },
          {
            label: "In transit", icon: Navigation, tone: "info" as const,
            value: board.data?.counts.in_transit ?? s?.running ?? "—",
            onClick: () => {
              setDelayed(false);
              setView("active");
            },
            active: view === "active" && !delayed,
          },
          {
            label: "Completed today", icon: BadgeCheck, tone: "good" as const,
            value: s?.completedToday ?? "—",
            onClick: () => {
              setDelayed(false);
              setView("history");
            },
            active: view === "history" && !delayed,
          },
          {
            label: "Delayed", icon: AlertTriangle, tone: "bad" as const,
            value: s?.delayed ?? "—",
            onClick: () => {
              // Delayed trips are on the road, so they are all under way.
              setPace("all");
              setView("active");
              setDelayed(true);
            },
            active: delayed,
          },
          {
            label: "On hold", icon: PauseCircle, tone: "neutral" as const,
            value: s?.onHold ?? "—",
          },
        ]}
      />}
      {/* Tabs and filters share a line only when both fit whole; the pace chips always have their own. */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <PillTabs
          label="View"
          panelId="trips-list"
          value={payments ? "payments" : view}
          scroll
          className="mb-0 max-w-full shrink-0 max-sm:w-[calc(100%+1.5rem)]"
          onChange={(v) => {
            setDelayed(false);
            setView(v);
          }}
          tabs={[
            { key: "active", label: "Under way" },
            { key: "upcoming", label: "Upcoming" },
            { key: "history", label: "History" },
            ...(canPayments ? [{ key: "payments" as const, label: "Payments" }] : []),
          ]}
        />
        {!payments && <div className="flex min-w-0 flex-wrap gap-2 max-sm:w-full lg:ml-auto">
          <div className="relative w-full sm:w-60">
            <Search
              className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-3"
              aria-hidden
            />
            <TextInput
              aria-label="Search trips"
              placeholder="Trip, LR or vehicle no"
              className="rounded-full border-transparent bg-surface-warm pl-12 hover:border-transparent"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <ClientChoiceSelect aria-label="Client" emptyLabel="All clients" value={customerId} onChange={setCustomerId} className="w-44 rounded-full" />
          <NativeSelect aria-label="Indent type" value={indentType} onChange={(e) => setIndentType(e.target.value)} className="w-40 rounded-full">
            <option value="">All indents</option>
            {INDENT_TYPES.map((x) => (
              <option key={x} value={x}>
                {INDENT_TYPE_LABELS[x]}
              </option>
            ))}
          </NativeSelect>
          {view === "history" && <TripHistoryExport search={q} customerId={customerId} />}
        </div>}
        {!payments && (view === "active" || delayed) && (
          <div className="flex w-full flex-wrap items-center gap-2">
            {view === "active" && !delayed && (
              <FilterChips
                label="Pace"
                value={pace}
                onChange={setPace}
                options={[
                  { value: "all", label: `All ${paceCount.all}` },
                  { value: "late", label: `Running late ${paceCount.late}` },
                  { value: "ontime", label: `On time ${paceCount.ontime}` },
                  { value: "near", label: `Near destination ${paceCount.near}` },
                ]}
              />
            )}
            {delayed && (
              <Button variant="outline" size="sm" onClick={() => setDelayed(false)}>
                Delayed only ✕
              </Button>
            )}
          </div>
        )}
      </div>

      <TabPanel id="trips-list" value={payments ? "payments" : view}>
      {payments ? <TripPayments key={payment ?? "billed"} initial={payment} /> : <>
      <div
        className={cn(
          "mb-2 hidden gap-x-4 pr-4 pl-6 text-xs font-medium text-ink-3 xl:grid",
          BOARD_COLS,
        )}
      >
        <span>Vehicle / LR</span>
        <span>Route</span>
        <span className={cn("text-center", WIDE)}>Dep</span>
        <span className="text-center">
          {view === "history" ? "Arrival" : "ETA"}
        </span>
        <span>{view === "history" ? "Distance · income" : "Progress"}</span>
        <span>Status</span>
      </div>
      {list.isError && !list.data ? (
        <QueryError query={list} what="Trips" />
      ) : list.isLoading ? (
        <div className="grid gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[4.75rem] rounded-xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="vms-card">
          <EmptyState
            icon={Route}
            title="No trips here"
            text={
              view === "active" && !delayed
                ? pace !== "all" ? "No trips match this filter." : "No trip is under way right now."
                : q || customerId || delayed || pace !== "all"
                  ? "Try different filters."
                  : "Trips you plan appear here."
            }
          />
        </div>
      ) : (
        <div className="grid gap-2">
          {items.map((t) => (
            <BoardRow key={t.id} t={t} view={view} />
          ))}
          <div ref={sentinel} className="flex justify-center py-4" aria-hidden>
            {list.isFetchingNextPage && (
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            )}
          </div>
        </div>
      )}
      </>}
      </TabPanel>
      {can("trip.create") && adding === "quick" && <CreateTripDialog open onClose={() => setAdding(false)} onFullForm={() => setAdding("full")} />}
      {can("trip.create") && adding === "full" && (
        <TripForm open onOpenChange={(o) => !o && setAdding(false)} />
      )}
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
