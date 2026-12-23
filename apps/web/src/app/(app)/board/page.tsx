"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { BOARD_STATUS_LABELS, BOARD_STATUSES, type BoardResponse, type BoardRow, type BoardStatus, type VehicleDetail } from "@vms/contracts";
import { Clock, ExternalLink, FileText, FileUp, Fuel, HandCoins, History, MapPin, MoreHorizontal, Phone, Plus, RefreshCw, Search, Truck, UserRound, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type CSSProperties, Fragment, Suspense, useMemo, useState } from "react";
import { toast } from "sonner";
import { TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { FilterChips, StatusPill } from "@/components/common/status";
import { FuelDialog } from "@/components/fuel/fuel-ui";
import { AdvanceRequestSheet, type AdvancePreset } from "@/components/operations/advance-ui";
import {
  AdvancesMonth,
  BOARD_STATUS,
  BoardDriverDialog,
  LoadDialog,
  MOVE,
  MOVE_PERMISSION,
  MoveDialog,
  PositionDialog,
  onTrip,
  lrCopyHref,
  lrCopyMissing,
  primaryMove,
  TripProgress,
  type TripMove,
} from "@/components/operations/board-ui";
import { EtaText, JourneyLine } from "@/components/trips/journey";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, errorMessage } from "@/lib/api/client";
import { keys } from "@/lib/api/keys";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatInt, formatPhone } from "@/lib/format";
import { usePersistentState } from "@/lib/persist";
import { cn } from "@/lib/utils";

/** Board order: trucks free for a load first, then the loading cycle, then trucks that cannot run. */
const BOARD_ORDER: BoardStatus[] = ["available", "waiting_loading", "in_transit", "waiting_unloading", "no_driver", "maintenance"];
const BOARD_DOT: Record<BoardStatus, string> = {
  available: "var(--status-good)",
  waiting_loading: "var(--series-7)",
  in_transit: "var(--series-1)",
  waiting_unloading: "var(--status-warning)",
  no_driver: "var(--status-critical)",
  maintenance: "var(--ink-4)",
};

/** Section heading over each status group: status dot, label and count (theme.css .board-group). */
function GroupHeading({ status, count }: { status: BoardStatus; count: number }) {
  return (
    <span className="board-group" style={{ "--dot": BOARD_DOT[status] } as CSSProperties}>
      <span className="board-group-dot" aria-hidden />
      <span className="board-group-label">{BOARD_STATUS_LABELS[status]}</span>
      <span className="board-group-count" aria-label={`${count} trucks`}>{count}</span>
    </span>
  );
}

/** Driver initials for the small round badge (first letters of the first two words). */
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => /[a-z]/i.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

/**
 * Fleet at a glance: how many trucks are on a trip, and one bar split by status. Each part of the
 * bar and each legend entry filters the board to that status. Read from across the room on the
 * LED screen, so the headline number is large.
 */
function FleetSummary({ counts, total, value, onPick }: { counts: Record<BoardStatus, number>; total: number; value: BoardStatus | "all"; onPick: (s: BoardStatus | "all") => void }) {
  if (!total) return null;
  const onTripCount = counts.waiting_loading + counts.in_transit + counts.waiting_unloading;
  const pct = Math.round((onTripCount / total) * 100);
  return (
    <section className="vms-card mb-4 grid gap-4 p-4 sm:p-5 lg:grid-cols-[auto_1fr] lg:items-center lg:gap-8" aria-label="Fleet at a glance">
      <div className="flex items-baseline gap-3">
        <span className="num text-4xl leading-none font-semibold tracking-tight">{onTripCount}</span>
        <span className="text-sm text-ink-3">
          of <span className="num text-foreground">{total}</span> on a trip
          <span className="block text-xs">{pct}% of the fleet working</span>
        </span>
      </div>
      <div className="grid gap-3">
        <div className="flex h-3 overflow-hidden rounded-full bg-surface-inset" role="img" aria-label={BOARD_ORDER.map((s) => `${BOARD_STATUS_LABELS[s]} ${counts[s]}`).join(", ")}>
          {BOARD_ORDER.filter((s) => counts[s]).map((s) => (
            <button
              key={s}
              type="button"
              tabIndex={-1}
              aria-hidden
              title={`${BOARD_STATUS_LABELS[s]}: ${counts[s]}`}
              onClick={() => onPick(value === s ? "all" : s)}
              className={cn("h-full border-r-2 border-[var(--card)] transition-opacity last:border-r-0", value !== "all" && value !== s && "opacity-30")}
              style={{ width: `${(counts[s] / total) * 100}%`, background: BOARD_DOT[s] }}
            />
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-[0.8125rem]">
          {BOARD_ORDER.map((s) => (
            <li key={s}>
              <button type="button" onClick={() => onPick(value === s ? "all" : s)} aria-pressed={value === s} className={cn("inline-flex items-center gap-1.5 rounded-md text-ink-3 hover:text-foreground", value === s && "text-foreground")}>
                <span className="size-2 rounded-full" style={{ background: BOARD_DOT[s] }} aria-hidden />
                {BOARD_STATUS_LABELS[s]}
                <span className="num font-semibold text-foreground">{counts[s]}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/**
 * Daily board: every truck and where it is in the day — the screen that replaces the AppSheet
 * "MRF Tracking" sheet. Each row offers one next step from the truck's actual state (assign trip,
 * start trip, record arrival, complete trip, assign driver, or view a trip on hold); everything
 * else (place / KM, driver, advance, diesel, history, documents, cancel) is in the row's menu.
 */

export default function BoardPage() {
  return (
    <Suspense>
      <BoardScreen />
    </Suspense>
  );
}

function BoardScreen() {
  const tenant = useTenantKey();
  const router = useRouter();
  const params = useSearchParams();
  const can = useCan();
  const [savedStatus, saveStatus] = usePersistentState<BoardStatus | "all">("board.status", "all");
  // A link such as /board?status=no_driver (from the dashboard) wins over the remembered filter.
  const urlStatus = params.get("status") as BoardStatus | null;
  const status: BoardStatus | "all" = urlStatus && (BOARD_STATUSES as readonly string[]).includes(urlStatus) ? urlStatus : savedStatus;
  const setStatus = (v: BoardStatus | "all") => {
    saveStatus(v);
    if (urlStatus) router.replace("/board");
  };
  const [search, setSearch] = useState("");
  // Every truck is shown: the board has no client filter, and a fleet pick would hide trucks.
  const vendorId = "";

  const q = useQuery({
    queryKey: keys.board(tenant, vendorId || null),
    queryFn: () => api<BoardResponse>("/board", { query: vendorId ? { vendorId } : {} }),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  // Search and status filter run in the browser: the whole fleet is already here.
  const rows = useMemo(() => {
    const all = q.data?.rows ?? [];
    const needle = search.toLowerCase().replace(/\s+/g, "");
    const matched = needle
      ? all.filter((r) =>
          [r.registrationNumber, r.driver?.name, r.driver?.phone, r.trip?.lrNumber, r.trip?.code, r.trip?.origin, r.trip?.destination, r.trip?.customerName, r.location]
            .filter(Boolean)
            .some((f) => f!.toLowerCase().replace(/\s+/g, "").includes(needle)),
        )
      : all;
    const counts = Object.fromEntries(BOARD_STATUSES.map((s) => [s, 0])) as Record<BoardStatus, number>;
    for (const r of matched) counts[r.status]++;
    const list = (status === "all" ? matched : matched.filter((r) => r.status === status))
      .slice()
      .sort((a, b) => BOARD_ORDER.indexOf(a.status) - BOARD_ORDER.indexOf(b.status) || a.registrationNumber.localeCompare(b.registrationNumber));
    return { counts, total: matched.length, list };
  }, [q.data, search, status]);
  /** A heading above the first truck of each status group (when all statuses are shown). */
  const heading = (i: number) => status === "all" && (i === 0 || rows.list[i - 1]!.status !== rows.list[i]!.status);

  const places = useMemo(() => {
    const s = new Set<string>();
    for (const r of q.data?.rows ?? []) for (const p of [r.trip?.origin, r.trip?.destination, r.location]) if (p) s.add(p);
    return [...s].sort();
  }, [q.data]);

  const [dialog, setDialog] = useState<
    | { kind: "move"; row: BoardRow; move: TripMove }
    | { kind: "position"; row: BoardRow }
    | { kind: "load"; row: BoardRow }
    | { kind: "driver"; vehicle: VehicleDetail }
    | { kind: "advance"; preset: AdvancePreset }
    | { kind: "fuel"; vehicleId: string }
    | null
  >(null);
  const close = () => setDialog(null);
  const openDriver = useMutation({
    mutationFn: (id: string) => api<VehicleDetail>(`/vehicles/${id}`),
    onSuccess: (vehicle) => setDialog({ kind: "driver", vehicle }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const actions = (r: BoardRow, compact = false) => {
    const move = primaryMove(r);
    const size = cn("min-w-[5.5rem]", compact && "flex-1");
    // one primary action from the truck's actual state (GPS status never decides it)
    const primary =
      move && can(MOVE_PERMISSION[move]) && lrCopyMissing(r, move) ? (
        <Button size="sm" variant="outline" className={size} title="Add the LR copy first, then complete the trip" nativeButton={false} render={<Link href={lrCopyHref(r)} />}>
          <FileUp aria-hidden /> Add LR copy
        </Button>
      ) : move && can(MOVE_PERMISSION[move]) ? (
        <Button size="sm" className={size} onClick={() => setDialog({ kind: "move", row: r, move })}>
          {MOVE[move].label}
        </Button>
      ) : r.status === "available" && can("trip.create") ? (
        <Button size="sm" variant="outline" className={cn(size, "text-brand-text")} onClick={() => setDialog({ kind: "load", row: r })}>
          <Plus aria-hidden /> Assign
        </Button>
      ) : r.status === "no_driver" && can("vehicle.assign") ? (
        <Button size="sm" variant="outline" className={size} disabled={openDriver.isPending} onClick={() => openDriver.mutate(r.vehicleId)}>
          <UserRound aria-hidden /> Assign driver
        </Button>
      ) : r.trip ? (
        // e.g. a trip on hold: its next step (resume) is on the trip page
        <Button size="sm" variant="outline" className={size} nativeButton={false} render={<Link href={`/trips/view?id=${r.trip.id}`} />}>
          View trip
        </Button>
      ) : null;
    return (
      <div className={cn("flex items-center justify-end gap-1.5", compact && "w-full")}>
        {primary}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`More for ${r.registrationNumber}`} />}>
            <MoreHorizontal aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {can("trip.update") && (
              <DropdownMenuItem onClick={() => setDialog({ kind: "position", row: r })}>
                <MapPin aria-hidden /> Update place / KM
              </DropdownMenuItem>
            )}
            {can("vehicle.assign") && (
              <DropdownMenuItem onClick={() => openDriver.mutate(r.vehicleId)}>
                <UserRound aria-hidden /> {r.driver ? "Change driver" : "Assign driver"}
              </DropdownMenuItem>
            )}
            {can("advance.request") && (
              <DropdownMenuItem onClick={() => setDialog({ kind: "advance", preset: { driverId: r.driver?.id, vehicleId: r.vehicleId, tripId: r.trip?.id, type: r.status === "waiting_unloading" ? "unloading" : "trip" } })}>
                <HandCoins aria-hidden /> Request advance
              </DropdownMenuItem>
            )}
            {can("fuel.create") && (
              <DropdownMenuItem onClick={() => setDialog({ kind: "fuel", vehicleId: r.vehicleId })}>
                <Fuel aria-hidden /> Record diesel
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {r.trip && (
              <DropdownMenuItem render={<Link href={`/trips/view?id=${r.trip.id}`} />}>
                <ExternalLink aria-hidden /> Trip details · {r.trip.code}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem render={<Link href={`/vehicles/view?id=${r.vehicleId}`} />}>
              <Truck aria-hidden /> Vehicle details
            </DropdownMenuItem>
            <DropdownMenuItem render={<Link href={`/vehicles/view?id=${r.vehicleId}&tab=trips`} />}>
              <History aria-hidden /> Trip history
            </DropdownMenuItem>
            {can("document.read") && (
              <DropdownMenuItem render={<Link href={`/vehicles/view?id=${r.vehicleId}&tab=documents`} />}>
                <FileText aria-hidden /> Documents
              </DropdownMenuItem>
            )}
            {r.trip?.nextActions.includes("cancel") && can("trip.cancel") && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setDialog({ kind: "move", row: r, move: "cancel" })}>
                  <XCircle aria-hidden /> Cancel trip
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };

  const fleetName = "All fleets";

  return (
    <>
      <PageHeader
        title="Daily board"
        description={q.data ? `${fleetName} · ${q.data.truncated ? `showing the first ${q.data.total.toLocaleString("en-IN")}` : q.data.total} vehicles · updated ${timeAgo(q.data.generatedAt)}` : "Every truck and where it is in the day."}
        actions={
          <>
            {can("advance.request") && (
              <Button onClick={() => setDialog({ kind: "advance", preset: {} })}>
                <HandCoins aria-hidden /> Request advance
              </Button>
            )}
            {can("data.import") && (
              <Button variant="outline" nativeButton={false} render={<Link href="/imports" />}>
                <FileUp aria-hidden /> Import Excel
              </Button>
            )}
            <Button variant="secondary" size="icon" aria-label="Refresh" title="Refresh" onClick={() => void q.refetch()} disabled={q.isFetching}>
              <RefreshCw className={cn(q.isFetching && "animate-spin")} aria-hidden />
            </Button>
          </>
        }
      />

      {q.data && <FleetSummary counts={rows.counts} total={rows.total} value={status} onPick={setStatus} />}

      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative sm:max-w-sm sm:flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-[1.125rem] -translate-y-1/2 text-ink-3" aria-hidden />
          <TextInput aria-label="Search the board" placeholder="Vehicle, driver, LR, place" className="rounded-full border-transparent bg-surface-warm pl-11" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <div className="-mx-3 mb-4 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0">
        <FilterChips
          scrollOnPhone
          label="Board status"
          value={status}
          onChange={setStatus}
          options={[{ value: "all" as const, label: "All", count: rows.total }, ...BOARD_ORDER.map((s) => ({ value: s, label: BOARD_STATUS_LABELS[s], count: rows.counts[s] }))]}
        />
      </div>

      {q.isError ? (
        <div className="vms-card">
          <EmptyState icon={RefreshCw} title="The board could not load" text={errorMessage(q.error)} action={<Button onClick={() => void q.refetch()}>Try again</Button>} />
        </div>
      ) : q.isLoading || !q.data ? (
        <div className="grid gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-16 rounded-xl" />
          ))}
        </div>
      ) : !rows.list.length ? (
        <div className="vms-card">
          <EmptyState
            icon={Truck}
            title={q.data.total ? "No vehicle matches" : "No vehicles yet"}
            text={q.data.total ? "Clear the search or pick another status." : "Import the truck list from Excel to fill the board."}
            action={
              q.data.total ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch("");
                    setStatus("all");
                  }}
                >
                  Show all
                </Button>
              ) : can("data.import") ? (
                <Button nativeButton={false} render={<Link href="/imports" />}>
                  Import Excel
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          {/* Phones: one card per truck, the next step as a full-width button */}
          <ul className="grid gap-2 md:hidden">
            {rows.list.map((r, i) => (
              <Fragment key={r.vehicleId}>
              {heading(i) && (
                <li className="px-2 pt-3 first:pt-0">
                  <GroupHeading status={r.status} count={rows.counts[r.status]} />
                </li>
              )}
              <li className="vms-card board-card rounded-xl p-4" style={{ "--dot": BOARD_DOT[r.status] } as CSSProperties}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={`/vehicles/view?id=${r.vehicleId}`} className="board-plate text-base">
                      {r.registrationNumber}
                    </Link>
                    <p className="truncate text-[0.8125rem] text-ink-3">
                      {r.vendorName}
                      {r.ownership === "market_hire" && " · market hire"}
                    </p>
                  </div>
                  <StatusPill styles={BOARD_STATUS} value={r.status} />
                </div>
                {r.trip && (
                  <p className="mt-2 text-sm font-medium">
                    {r.trip.origin ?? "—"} → {r.trip.destination ?? "—"}
                    <span className="block text-[0.8125rem] font-normal text-ink-3">
                      {[r.trip.customerName, r.trip.lrNumber ? `LR ${r.trip.lrNumber}` : r.trip.code].filter(Boolean).join(" · ")}
                    </span>
                  </p>
                )}
                {r.trip && (
                  <div className="mt-2">
                    <TripProgress row={r} />
                  </div>
                )}
                {r.trip?.journey && (
                  <div className="mt-1.5 grid gap-0.5">
                    <JourneyLine journey={r.trip.journey} />
                    <EtaText journey={r.trip.journey} planAt={r.trip.expectedArrivalAt ?? null} className="pl-5 text-xs text-ink-3" />
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-ink-3">
                  {r.driver ? (
                    <a href={`tel:${r.driver.phone}`} className="inline-flex items-center gap-1 text-foreground">
                      <Phone className="size-3.5" aria-hidden /> {r.driver.name}
                    </a>
                  ) : (
                    <span>No driver</span>
                  )}
                  {r.location && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="size-3.5" aria-hidden /> {r.location} · {timeAgo(r.locationAt)}
                    </span>
                  )}
                  {r.odometerKm !== null && <span className="num">{formatInt(r.odometerKm)} km</span>}
                  {(Number(r.advancesThisMonth) > 0 || Number(r.advancesPending ?? 0) > 0) && (
                    <span className="inline-flex items-center gap-1.5">
                      Advances <AdvancesMonth row={r} align="start" />
                    </span>
                  )}
                </div>
                <div className="mt-3 flex gap-2">{actions(r, true)}</div>
              </li>
              </Fragment>
            ))}
          </ul>

          {/* Tablets and desktops: dense table */}
          <div className="vms-card hidden overflow-hidden p-2 md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th scope="col" className="h-10 px-4 font-medium">Vehicle</th>
                    <th scope="col" className="h-10 px-3 font-medium">Driver</th>
                    <th scope="col" className="h-10 px-3 font-medium">Load / trip</th>
                    <th scope="col" className="h-10 px-3 font-medium whitespace-nowrap">Status · trip progress</th>
                    <th scope="col" className="hidden h-10 px-3 font-medium whitespace-nowrap min-[1440px]:table-cell">Place · KM</th>
                    <th scope="col" className="h-10 px-3 text-right font-medium">Advances (month)</th>
                    <th scope="col" className="h-10 px-4">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.list.map((r, i) => (
                    <Fragment key={r.vehicleId}>
                    {heading(i) && (
                      <tr className="hover:bg-transparent!">
                        <th colSpan={7} scope="rowgroup" className="h-10 px-4 pt-3 text-left">
                          <GroupHeading status={r.status} count={rows.counts[r.status]} />
                        </th>
                      </tr>
                    )}
                    <tr className="board-row align-top" style={{ "--dot": BOARD_DOT[r.status] } as CSSProperties}>
                      <td className="px-4 py-3">
                        <Link href={`/vehicles/view?id=${r.vehicleId}`} className="board-plate text-[0.9375rem]">
                          {r.registrationNumber}
                        </Link>
                        <p className="mt-1 text-[0.8125rem] text-ink-3">
                          {r.vendorName}
                          {r.ownership === "market_hire" && " · market"}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        {r.driver ? (
                          <div className="flex items-start gap-2.5">
                            <span className="board-avatar" aria-hidden>
                              {initials(r.driver.name)}
                            </span>
                            <div className="min-w-0">
                              <p className="max-w-40 truncate font-medium" title={r.driver.name}>
                                {r.driver.name}
                              </p>
                              <a href={`tel:${r.driver.phone}`} className="num text-[0.8125rem] text-ink-3 hover:text-foreground">
                                {formatPhone(r.driver.phone)}
                              </a>
                            </div>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="max-w-56 px-3 py-3">
                        {r.trip ? (
                          <>
                            <p className="font-medium">
                              {r.trip.origin ?? "—"} → {r.trip.destination ?? "—"}
                            </p>
                            <p className="truncate text-[0.8125rem] text-ink-3" title={[r.trip.customerName, r.trip.lrNumber ? `LR ${r.trip.lrNumber}` : null, r.trip.code].filter(Boolean).join(" · ")}>
                              {[r.trip.customerName, r.trip.lrNumber ? `LR ${r.trip.lrNumber}` : r.trip.code].filter(Boolean).join(" · ")}
                            </p>
                            {r.trip.journey && (
                              <div className="mt-0.5">
                                <JourneyLine journey={r.trip.journey} />
                                <EtaText journey={r.trip.journey} planAt={r.trip.expectedArrivalAt ?? null} className="pl-5 text-xs text-muted-foreground" />
                              </div>
                            )}
                          </>
                        ) : (
                          <span className="text-ink-3">Ready for a load</span>
                        )}
                        {/* under 1440 px the place and KM sit here instead of their own column */}
                        {(r.location || r.odometerKm !== null) && (
                          <p className="mt-0.5 truncate text-[0.8125rem] text-ink-3 min-[1440px]:hidden" title={r.location ?? undefined}>
                            <MapPin className="mr-0.5 inline size-3" aria-hidden />
                            {[r.location && `${r.location} · ${timeAgo(r.locationAt)}`, r.odometerKm !== null && `${formatInt(r.odometerKm)} km`].filter(Boolean).join(" · ")}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3">{onTrip(r) ? <TripProgress row={r} /> : <StatusPill styles={BOARD_STATUS} value={r.status} />}</td>
                      <td className="hidden px-3 py-3 text-[0.8125rem] min-[1440px]:table-cell">
                        {r.location ? (
                          <>
                            <p className="text-sm">{r.location}</p>
                            <p className="text-ink-3">
                              <Clock className="mr-1 inline size-3" aria-hidden />
                              {timeAgo(r.locationAt)}
                            </p>
                          </>
                        ) : can("trip.update") ? (
                          <button type="button" className="whitespace-nowrap text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={() => setDialog({ kind: "position", row: r })}>
                            Add place
                          </button>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                        {r.odometerKm !== null && <p className="num text-ink-3">{formatInt(r.odometerKm)} km</p>}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <AdvancesMonth row={r} />
                      </td>
                      <td className="px-4 py-2.5">{actions(r)}</td>
                    </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <datalist id="board-places">
        {places.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>

      {dialog?.kind === "move" && <MoveDialog row={dialog.row} move={dialog.move} onClose={close} />}
      {dialog?.kind === "position" && <PositionDialog row={dialog.row} onClose={close} />}
      {dialog?.kind === "load" && <LoadDialog row={dialog.row} onClose={close} />}
      {dialog?.kind === "driver" && <BoardDriverDialog vehicle={dialog.vehicle} onClose={close} />}
      {dialog?.kind === "advance" && <AdvanceRequestSheet open onOpenChange={(o) => !o && close()} preset={dialog.preset} />}
      {dialog?.kind === "fuel" && <FuelDialog vehicleId={dialog.vehicleId} onClose={close} />}
    </>
  );
}
