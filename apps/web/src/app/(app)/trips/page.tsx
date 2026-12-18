"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { INDENT_TYPE_LABELS, INDENT_TYPES, type Page, type TripListItem, type TripStats } from "@vms/contracts";
import { Loader2, Plus, Route, Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { FilterChips } from "@/components/common/status";
import { PillTabs, TabPanel } from "@/components/common/tabs";
import { CreateTripDialog, usePrefetchCreateTrip, useTripBoard } from "@/components/trips/create-trip-dialog";
import { TripHistoryExport } from "@/components/trips/history-export";
import { TripForm } from "@/components/trips/trip-form";
import { Button, buttonVariants } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDebounced } from "@/lib/use-debounced";
import { QueryError } from "@/components/common/query-error";
import { BOARD_COLS, BoardRow, View, WIDE } from "@/components/trips/board-row";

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
  const [account, setAccount] = useState<"" | "3pl" | "own">("");
  const [indentType, setIndentType] = useState("");
  const [pace, setPace] = useState<"all" | "late" | "ontime" | "near">("all");
  // "quick": the short Create trip form; "full": the long form (waypoints, drafts, cargo).
  const [adding, setAdding] = useState<false | "quick" | "full">(() => (params.get("new") ? "quick" : false));
  usePrefetchCreateTrip(can("trip.create") && can("trip.assign"));
  const board = useTripBoard(can("vehicle.read"));
  const q = useDebounced(search.trim());
  const vendors = useVendorOptions();

  const stats = useQuery({
    queryKey: [tenant, "trips", "stats"],
    queryFn: () => api<TripStats>("/trips/stats"),
    refetchInterval: 30_000,
  });
  const query = {
    view,
    search: q,
    vendorId,
    delayed: delayed ? "true" : undefined,
    thirdParty: account === "3pl" ? "true" : account === "own" ? "false" : undefined,
    indentType: indentType || undefined,
  };
  const list = useInfiniteQuery({
    queryKey: [tenant, "trips", "list", query],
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
    t.status !== "running" ? "ontime" : (t.journey?.progressPct ?? t.progressPct ?? 0) >= 90 ? "near" : (t.journey?.behindMinutes ?? t.delayMinutes ?? 0) > 0 ? "late" : "ontime";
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
            ? `${s.running} in transit · ${s.completedToday} completed today · ${formatMoney(s.incomeToday)} earned today`
            : "Departures and arrivals"
        }
        actions={
          <>
            {/* The pace chips (late / near / on time) filter in the browser, so the file holds the whole tab. */}
            <ExportExcelButton path="/trips/export" name="trips" permission="trip.read" query={query} />
            <Link href="/trips/sheet" className={buttonVariants({ variant: "outline", size: "lg" })}>
              Sheet view
            </Link>
            {can("trip.create") && (
              <Button size="lg" onClick={() => setAdding(can("trip.assign") ? "quick" : "full")}>
                <Plus aria-hidden /> Create trip
              </Button>
            )}
          </>
        }
      />
      <SummaryStrip
        items={[
          // the day as the client reads it: no load → waiting for load → in transit (trucks, as on the daily
          // board) → completed today; then the exceptions (trips)
          {
            label: "No load",
            value: board.data?.counts.available ?? "—",
            onClick: () => router.push("/board?status=available"),
          },
          {
            label: "Waiting for load",
            // trucks, counted as on the daily board (a load queued behind a running trip is not a waiting truck)
            value: board.data?.counts.waiting_loading ?? (s ? s.assigned + s.dispatched : "—"),
            onClick: () => setView("upcoming"),
            active: view === "upcoming",
          },
          {
            label: "In transit",
            value: board.data?.counts.in_transit ?? s?.running ?? "—",
            onClick: () => setView("active"),
            active: view === "active" && !delayed,
          },
          {
            label: "Completed today",
            value: s?.completedToday ?? "—",
            onClick: () => setView("history"),
            active: view === "history",
          },
          {
            label: "Delayed",
            value: s?.delayed ?? "—",
            onClick: () => setDelayed(true),
            active: delayed,
          },
          {
            label: "On hold",
            value: s?.onHold ?? "—",
          },
        ]}
      />
      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center">
        <PillTabs
          label="View"
          panelId="trips-list"
          value={view}
          scroll
          className="mb-0"
          onChange={(v) => {
            setDelayed(false);
            setView(v);
          }}
          tabs={[
            { key: "active", label: "Under way" },
            { key: "upcoming", label: "Upcoming" },
            { key: "history", label: "History" },
          ]}
        />
        {view === "active" && (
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
        <div className="flex flex-wrap gap-2 sm:flex-nowrap xl:ml-auto">
          <div className="relative w-full xl:w-64">
            <Search
              className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-3"
              aria-hidden
            />
            <TextInput
              aria-label="Search trips"
              placeholder="Trip or LR number"
              className="rounded-full border-transparent bg-surface-warm pl-12 hover:border-transparent"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {(vendors.data?.length ?? 0) > 1 && (
            <NativeSelect
              aria-label="Vendor"
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
              className="w-44 rounded-full"
            >
              <option value="">All vendors</option>
              {vendors.data!.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </NativeSelect>
          )}
          <NativeSelect aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value as typeof account)} className="w-40 rounded-full">
            <option value="">All accounts</option>
            <option value="own">Own loads</option>
            <option value="3pl">3PL (external)</option>
          </NativeSelect>
          <NativeSelect aria-label="Indent type" value={indentType} onChange={(e) => setIndentType(e.target.value)} className="w-40 rounded-full">
            <option value="">All indents</option>
            {INDENT_TYPES.map((x) => (
              <option key={x} value={x}>
                {INDENT_TYPE_LABELS[x]}
              </option>
            ))}
          </NativeSelect>
          {view === "history" && <TripHistoryExport search={q} vendorId={vendorId} />}
        </div>
      </div>

      <TabPanel id="trips-list" value={view}>
      <div
        className={cn(
          "mb-2 hidden gap-x-4 pr-4 pl-6 text-xs font-medium text-ink-3 lg:grid",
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
            <Skeleton key={i} className="h-[76px] rounded-[24px]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="vms-card">
          <EmptyState
            icon={Route}
            title="No trips here"
            text={
              view === "active"
                ? pace !== "all" ? "No trips match this filter." : "No trip is under way right now."
                : q || vendorId || delayed || pace !== "all"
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
