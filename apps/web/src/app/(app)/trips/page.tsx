"use client";

import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import type { Page, TripListItem, TripStats } from "@vms/contracts";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CircleDot,
  Loader2,
  MapPin,
  Navigation,
  PauseCircle,
  Phone,
  Plus,
  Route,
  Search,
  Timer,
  Truck,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { FilterChips, TRIP_STATUS } from "@/components/common/status";
import { CreateTripDialog, usePrefetchCreateTrip, useTripBoard } from "@/components/trips/create-trip-dialog";
import { TripHistoryExport } from "@/components/trips/history-export";
import { TripForm } from "@/components/trips/trip-form";
import { LrCell } from "@/components/trips/lr-cell";
import { AutoCallNote } from "@/components/trips/journey";
import { formatWhen } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatMoney, formatPhone, formatRegistration } from "@/lib/format";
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

/** Board columns (shared by the header and every row). Under 1440 px, departure folds into the ETA cell. */
const BOARD_COLS =
  "lg:max-[1439px]:grid-cols-[10.5rem_minmax(8rem,1fr)_5.5rem_minmax(8rem,11rem)_minmax(8.5rem,10rem)] min-[1440px]:grid-cols-[10.5rem_minmax(0,1fr)_4.5rem_5rem_minmax(9rem,12rem)_minmax(8.5rem,10.5rem)]";
const WIDE = "hidden min-[1440px]:block";
const COMPACT = "min-[1440px]:hidden";

/** "Near destination" when a running trip has covered 90 % or has under 25 km to go. */
const nearDestination = (t: TripListItem) =>
  t.status === "running" &&
  ((t.progressPct ?? 0) >= 90 ||
    (t.remainingKm !== null && t.remainingKm <= 25));

/** Row tint by state: in transit (blue), near destination (amber), delivered (green), on hold (red edge). */
function rowTone(t: TripListItem): string {
  // "!" so the tint wins over the card surface style.
  if (nearDestination(t))
    return "border-status-warning/60! bg-status-warning/[0.08]!";
  if (t.status === "running")
    return "border-[var(--series-1)]/35! bg-[var(--series-1)]/[0.07]!";
  if (t.status === "arrived" || t.status === "completed")
    return "border-status-good/35! bg-status-good/[0.07]!";
  if (t.status === "on_hold" || t.status === "aborted")
    return "border-status-critical/40! bg-status-critical/[0.06]!";
  return "";
}

/** The row is itself a link, so the call button is a button (an anchor inside an anchor is invalid). */
function CallBtn({ driver }: { driver: { name: string; phone: string | null } }) {
  if (!driver.phone) return null;
  return (
    <button
      type="button"
      aria-label={`Call driver ${driver.name}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        window.location.href = `tel:${driver.phone!.replace(/[^\d+]/g, "")}`;
      }}
      className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card px-1.5 text-xs font-medium text-foreground hover:bg-muted"
    >
      <Phone className="size-3 text-primary" aria-hidden />
      Call
    </button>
  );
}

function Place({ name, full }: { name: string; full: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1" title={full}>
      <MapPin
        className="size-3.5 shrink-0 text-[var(--series-1)]"
        aria-hidden
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** One row of the board: departures and arrivals at a glance. */
function BoardRow({ t, view }: { t: TripListItem; view: View }) {
  const near = nearDestination(t);
  const s = TRIP_STATUS[t.status]!;
  const StatusIcon = near ? Timer : s.icon;
  const statusText = near
    ? "text-status-warning"
    : (s.cls.split(" ").find((c) => c.startsWith("text-")) ??
      "text-foreground");
  const arrived =
    t.arrivedAt ?? (t.status === "completed" ? t.completedAt : null);
  const eta =
    t.status === "running"
      ? (t.etaAt ?? t.expectedArrivalAt)
      : (arrived ?? t.expectedArrivalAt);
  const journey = t.status === "running" ? t.journey : null;
  const totalKm =
    Number(t.actualDistanceKm ?? t.estimatedDistanceKm ?? 0) || null;
  const pct =
    t.progressPct ?? journey?.progressPct ?? (arrived ? 100 : t.status === "running" ? null : 0);
  const remainingKm = t.remainingKm ?? journey?.remainingKm ?? null;
  const canCall = ["assigned", "dispatched", "running"].includes(t.status);
  const alertsOpen = t.openAlerts ?? 0;
  return (
    <Link
      href={`/trips/view?id=${t.id}`}
      data-testid="trip-row"
      className={cn(
        "vms-card vms-interactive grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 outline-none focus-visible:ring-3 focus-visible:ring-primary/30",
        BOARD_COLS,
        rowTone(t),
      )}
    >
      {/* Vehicle, then the LR (the trip number is on the trip page) */}
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <Truck className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">
            {t.vehicle ? (
              formatRegistration(t.vehicle.registrationNumber)
            ) : (
              <span className="font-normal text-muted-foreground">No vehicle</span>
            )}
          </span>
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {t.vendor.name}
          {t.swapped && " · swapped"}
        </p>
        <LrCell trip={t} />
        {alertsOpen > 0 && (
          <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-status-warning">
            <AlertTriangle className="size-3.5" aria-hidden />
            {alertsOpen} alert{alertsOpen === 1 ? "" : "s"}
          </p>
        )}
      </div>

      {/* Status first on phones */}
      <div
        className={cn(
          "flex items-center justify-end gap-1.5 text-xs font-medium lg:hidden",
          statusText,
        )}
      >
        <StatusIcon className="size-3.5" aria-hidden />
        {near ? "Near destination" : s.label}
      </div>

      {/* Route: short names, full ones on hover */}
      <div className="min-w-0 max-lg:col-span-2">
        <p className="flex min-w-0 items-center gap-2 text-[0.95rem] font-semibold text-foreground">
          <Place name={t.origin.short ?? t.origin.name} full={t.origin.name} />
          <ArrowRight
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <Place
            name={t.destination.short ?? t.destination.name}
            full={t.destination.name}
          />
        </p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {[
            t.customer?.name,
            t.stopCount > 2
              ? `${t.stopCount - 2} stop${t.stopCount > 3 ? "s" : ""} on the way`
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || "—"}
        </p>
      </div>

      {/* Departure */}
      <div className={cn("text-sm tabular-nums lg:text-center", WIDE)}>
        <p className="font-medium">
          {formatWhen(t.startedAt ?? t.plannedDepartureAt)}
        </p>
      </div>

      {/* ETA / arrival */}
      <div className="text-sm tabular-nums max-lg:text-right lg:text-center">
        <p className={cn("font-medium", near && "text-status-warning")}>
          {formatWhen(eta)}
        </p>
        {journey && t.expectedArrivalAt && journey.behindMinutes > 0 ? (
          <p className="text-xs text-muted-foreground">plan {formatWhen(t.expectedArrivalAt)}</p>
        ) : (
          <p className="text-xs text-muted-foreground lg:hidden">
            {arrived ? "Arrived" : "ETA"}
          </p>
        )}
        <p className={cn("text-xs text-muted-foreground", COMPACT)}>
          {t.startedAt ? "Dep" : "Plan"}{" "}
          {formatWhen(t.startedAt ?? t.plannedDepartureAt)}
        </p>
      </div>

      {/* Progress / history figures */}
      <div className="min-w-0 max-lg:col-span-2">
        {view === "history" ? (
          <p className="text-sm tabular-nums">
            {t.actualDistanceKm
              ? `${Number(t.actualDistanceKm).toFixed(0)} km`
              : "—"}
            <span className="text-muted-foreground">
              {" "}
              · {formatMoney(t.incomeAmount)}
            </span>
          </p>
        ) : (
          <>
            <p className="flex justify-between text-xs text-muted-foreground tabular-nums">
              <span>{pct !== null ? `${pct}%` : "—"}</span>
              {remainingKm !== null && t.status === "running" && (
                <span>{Math.round(remainingKm)} km to go</span>
              )}
            </p>
            <div
              className="relative mt-1.5 h-[3px] rounded-full bg-muted"
              role="progressbar"
              aria-valuenow={pct ?? undefined}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Route covered"
            >
              {pct !== null && pct > 0 && (
                <>
                  <div
                    className={cn(
                      "h-full rounded-full",
                      near
                        ? "bg-status-warning"
                        : arrived
                          ? "bg-status-good"
                          : "bg-[var(--series-1)]",
                    )}
                    style={{ width: `${Math.min(100, pct)}%` }}
                  />
                  <span
                    className={cn(
                      "absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card",
                      near
                        ? "bg-status-warning"
                        : arrived
                          ? "bg-status-good"
                          : "bg-[var(--series-1)]",
                    )}
                    style={{ left: `${Math.min(100, pct)}%` }}
                    aria-hidden
                  />
                </>
              )}
            </div>
            {journey ? (
              <>
                <p className="mt-1 flex items-center gap-1 truncate text-xs font-medium text-foreground" title={journey.headline}>
                  <MapPin className="size-3 shrink-0 text-primary" aria-hidden />
                  {journey.headline}
                </p>
                {canCall && t.driver?.phone && journey.behindMinutes > 0 && <AutoCallNote name={t.driver.name} place={journey.near ?? journey.nextTown ?? journey.headline} />}
              </>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {totalKm ? `${Math.round(totalKm)} km` : "—"}
              </p>
            )}
          </>
        )}
      </div>

      {/* Phones: driver under the progress (the status column is hidden there). */}
      {t.driver && (
        <p className="col-span-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground lg:hidden">
          <UserRound className="size-3.5 shrink-0" aria-hidden />
          <span>{t.driver.name}</span>
          {t.driver.phone && (
            <span className="tabular-nums">
              · {formatPhone(t.driver.phone)}
            </span>
          )}
          {canCall && <CallBtn driver={t.driver} />}
        </p>
      )}

      {/* Status, then the driver: name and phone */}
      <div className="hidden min-w-0 lg:block">
        <p
          className={cn(
            "flex items-center gap-1 text-xs font-medium",
            statusText,
          )}
        >
          <span
            className="size-1.5 shrink-0 rounded-full bg-current"
            aria-hidden
          />
          <StatusIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            {near ? "Near destination" : s.label}
          </span>
        </p>
        {t.driver ? (
          <>
            <p className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <UserRound className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{t.driver.name}</span>
            </p>
            {t.driver.phone && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                <Phone className="size-3.5 shrink-0" aria-hidden />
                {formatPhone(t.driver.phone)}
                {canCall && <CallBtn driver={t.driver} />}
              </p>
            )}
          </>
        ) : (
          <p className="mt-1.5 text-xs text-muted-foreground">No driver</p>
        )}
      </div>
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
  const [pace, setPace] = useState<"all" | "late" | "ontime" | "near">("all");
  // "quick": the short Create trip form; "full": the long form (waypoints, drafts, cargo).
  const [adding, setAdding] = useState<false | "quick" | "full">(false);
  usePrefetchCreateTrip(can("trip.create") && can("trip.assign"));
  const board = useTripBoard(can("vehicle.read"));
  const q = useDebounced(search);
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
  };
  const list = useInfiniteQuery({
    queryKey: [tenant, "trips", "list", query],
    queryFn: ({ pageParam }) =>
      api<Page<TripListItem>>("/trips", {
        query: { ...query, limit: 40, cursor: pageParam },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: view === "active" ? 30_000 : false,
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
          can("trip.create") && (
            <Button onClick={() => setAdding(can("trip.assign") ? "quick" : "full")} className="vms-shine">
              <Plus aria-hidden /> Create trip
            </Button>
          )
        }
      />
      <SummaryStrip
        items={[
          // the day as the client reads it: no load → waiting for load → in transit (trucks, as on the daily
          // board) → completed today; then the exceptions (trips)
          {
            label: "No load",
            value: board.data?.counts.available ?? "—",
            icon: CircleDot,
            tone: "emerald",
            onClick: () => router.push("/board?status=available"),
          },
          {
            label: "Waiting for load",
            // trucks, counted as on the daily board (a load queued behind a running trip is not a waiting truck)
            value: board.data?.counts.waiting_loading ?? (s ? s.assigned + s.dispatched : "—"),
            icon: CalendarClock,
            tone: "violet",
            onClick: () => setView("upcoming"),
            active: view === "upcoming",
          },
          {
            label: "In transit",
            value: board.data?.counts.in_transit ?? s?.running ?? "—",
            icon: Navigation,
            tone: "blue",
            onClick: () => setView("active"),
            active: view === "active" && !delayed,
          },
          {
            label: "Completed today",
            value: s?.completedToday ?? "—",
            icon: CheckCircle2,
            tone: "slate",
            onClick: () => setView("history"),
            active: view === "history",
          },
          {
            label: "Delayed",
            value: s?.delayed ?? "—",
            icon: AlertTriangle,
            tone: "red",
            onClick: () => setDelayed(true),
            active: delayed,
          },
          {
            label: "On hold",
            value: s?.onHold ?? "—",
            icon: PauseCircle,
            tone: "amber",
          },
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
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle"
              aria-hidden
            />
            <TextInput
              aria-label="Search trips"
              placeholder="Trip or LR number"
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {(vendors.data?.length ?? 0) > 1 && (
            <NativeSelect
              aria-label="Vendor"
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
              className="w-40"
            >
              <option value="">All vendors</option>
              {vendors.data!.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </NativeSelect>
          )}
          {view === "history" && <TripHistoryExport search={q} vendorId={vendorId} />}
        </div>
      </div>

      <div
        className={cn(
          "mb-2 hidden gap-x-4 px-4 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase lg:grid",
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
      {list.isLoading ? (
        <div className="grid gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[76px] rounded-[var(--radius)]" />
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
