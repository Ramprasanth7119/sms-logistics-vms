"use client";

import { type InfiniteData, keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Page, type TripDetail, type TripListItem, type TripPlace, TRIP_STATUS_LABELS } from "@vms/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AlertCircle, Check, Loader2, Lock, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import { ClientChoiceSelect } from "@/components/trips/client-choice";
import { choiceFilter, EXTERNAL } from "@/lib/sheet/client-choice";
import { NativeSelect, TextInput } from "@/components/common/field";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { QueryError } from "@/components/common/query-error";
import { EmptyState, Skeleton } from "@/components/common/page";
import { SearchSelect } from "@/components/common/search-select";
import { StatusPill, TRIP_STATUS } from "@/components/common/status";
import { api, errorMessage } from "@/lib/api/client";
import { useClientOptions, useDeskVehicles, useDriverOptions, useIsDesk, useTenantKey, useVehicleOptions, useVendorOptions } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDate } from "@/lib/format";
import { localToday, tenantTimeZone } from "@/lib/dates";
import {
  buildCommit,
  type ColumnKey,
  COLUMN_COUNT,
  cellId,
  cellReducer,
  cellText,
  cellValue,
  draftIssues,
  draftToInput,
  editBlock,
  emptyDraft,
  move, patchDraft,
  type NavKey,
  type NewRowDraft,
  type Pos,
  SHEET_COLUMNS,
  SHEET_WIDTH,
} from "@/lib/sheet/trip-sheet";
import { useDebounced } from "@/lib/use-debounced";
import { cn } from "@/lib/utils";

const ROW_H = 40;

/** Root font size / 16: rows and columns grow with the Screen size setting (big LED screens). */
function useRootScale(): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const read = () => setScale((parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16);
    read();
    window.addEventListener("resize", read);
    const mo = new MutationObserver(read);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-screen", "data-density"] });
    return () => {
      window.removeEventListener("resize", read);
      mo.disconnect();
    };
  }, []);
  return scale;
}
const NEW_ROW = "new";
const VIEWS = [
  ["all", "All trips"],
  ["active", "Under way"],
  ["upcoming", "Upcoming"],
  ["history", "History"],
] as const;

type Exit = "Enter" | "Tab" | "ShiftTab" | "Stay" | "Cancel";

/**
 * The trips as a sheet: one row per trip, click or arrow to a cell, type or Enter to edit, Enter
 * to save and go down, Tab to go right, Esc to undo. The row at the top adds a trip on Enter.
 */
export function TripSheet() {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const can = useCan();
  const tz = tenantTimeZone();
  const desk = useIsDesk();
  const perms = { update: can("trip.update"), assign: can("trip.assign"), customerRead: can("customer.read") || desk, desk };
  const canCreate = can("trip.create");
  const [view, setView] = useState<(typeof VIEWS)[number][0]>("all");
  const [search, setSearch] = useState("");
  const [client, setClient] = useState("");
  const q = useDebounced(search.trim());

  const list = useInfiniteQuery({
    queryKey: [tenant, "trips", "list", { sheet: true, view, search: q, client }],
    queryFn: ({ pageParam, signal }) => api<Page<TripListItem>>("/trips", { query: { view, search: q, ...choiceFilter(client), limit: 60, cursor: pageParam }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const trips = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const byId = useRef(new Map<string, TripListItem>());
  useEffect(() => {
    byId.current = new Map(trips.map((t) => [t.id, t]));
  }, [trips]);

  // ── truck owner of a new trip: the chosen vehicle's owner, else the only vendor, else SMS, else MRF ──
  const myVendors = useSession((s) => s.me?.membership?.vendorIds ?? []);
  const vendors = useVendorOptions();
  const clients = useClientOptions(canCreate).data ?? [];
  const [vehicleOwner, setVehicleOwner] = useState("");
  const byCode = (code: string) => vendors.data?.find((v) => v.code.toUpperCase() === code || v.name.toUpperCase() === code)?.id;
  const fallbackVendor = myVendors.length === 1 ? myVendors[0]! : vendors.data?.length === 1 ? vendors.data[0]!.id : (byCode("SMS") ?? byCode("MRF") ?? "");

  // ── new row draft ──
  const [draft, setDraft] = useState<NewRowDraft>(() => emptyDraft(localToday()));
  const vendorId = draft.vehicleId ? vehicleOwner || fallbackVendor : fallbackVendor;
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  // The client of a new row starts as the one filtered on, or as the only client a desk has.
  const newClient = client || (desk && clients.length === 1 ? clients[0]!.id : "");
  const draftNow = useMemo(() => ({ ...draft, vendorId, customerId: draft.customerId || newClient }), [draft, vendorId, newClient]);
  const newLabels = { ...labels, customer: labels.customer || (newClient === EXTERNAL ? "3PL (external)" : (clients.find((c) => c.id === newClient)?.label ?? "")) };
  const missing = draftIssues(draftNow, desk);

  // ── cell saving ──
  const [states, dispatch] = useReducer(cellReducer, {});
  const chains = useRef(new Map<string, Promise<void>>());
  const refresh = useCallback(async () => {
    await Promise.all(["trips", "trip", "vehicles", "vehicle", "board"].map((k) => qc.invalidateQueries({ queryKey: [tenant, k] })));
  }, [qc, tenant]);

  // The newest version each save returned: a list refetch that started before a save can land after it.
  const savedVersion = useRef(new Map<string, number>());
  /** The newest copy of the trip in any cached list: lists for other filters are not refetched and hold older rows. */
  const currentTrip = useCallback(
    (tripId: string): TripListItem | undefined => {
      let best = byId.current.get(tripId);
      for (const [, data] of qc.getQueriesData<InfiniteData<Page<TripListItem>>>({ queryKey: [tenant, "trips", "list"] })) {
        const hit = data?.pages?.flatMap((p) => p.items).find((t) => t.id === tripId);
        if (hit && (!best || hit.version > best.version)) best = hit;
      }
      return best;
    },
    [qc, tenant],
  );
  const applyVersion = useCallback(
    (tripId: string, version: number) => {
      savedVersion.current.set(tripId, Math.max(version, savedVersion.current.get(tripId) ?? 0));
      qc.setQueriesData<InfiniteData<Page<TripListItem>>>({ queryKey: [tenant, "trips", "list"] }, (data) =>
        data?.pages ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((t) => (t.id === tripId && t.version < version ? { ...t, version } : t)) })) } : data,
      );
    },
    [qc, tenant],
  );

  const save = useCallback(
    (tripId: string, col: ColumnKey, input: string, label?: string) => {
      const id = cellId(tripId, col);
      const shown = label ?? input;
      // One save per trip at a time: the next one reads the version the last one produced.
      const run = async () => {
        const trip = currentTrip(tripId);
        if (!trip) return;
        const commit = buildCommit(col, input, trip, tz);
        if (commit.op === "none") return;
        if (commit.op === "invalid") {
          dispatch({ type: "failed", id, message: commit.message, shown, typed: input });
          toast.error(commit.message);
          return;
        }
        dispatch({ type: "saving", id, shown, typed: input });
        const version = Math.max(trip.version, savedVersion.current.get(tripId) ?? 0);
        try {
          const updated =
            commit.op === "assign"
              ? await api<TripDetail>(`/trips/${tripId}/assign`, { method: "POST", body: { ...commit.body, version }, idempotencyKey: crypto.randomUUID(), online: true })
              : await api<TripDetail>(`/trips/${tripId}`, { method: "PATCH", body: { ...commit.body, version }, idempotencyKey: crypto.randomUUID(), online: true });
          applyVersion(tripId, updated.version);
          await refresh();
          dispatch({ type: "saved", id });
          setTimeout(() => dispatch({ type: "clear", id }), 1800);
        } catch (err) {
          const message = errorMessage(err);
          dispatch({ type: "failed", id, message, shown, typed: input });
          toast.error(`${trip.code}: ${message}`);
          void refresh();
        }
      };
      const next = (chains.current.get(tripId) ?? Promise.resolve()).then(run);
      chains.current.set(tripId, next);
      void next.finally(() => chains.current.get(tripId) === next && chains.current.delete(tripId));
    },
    [applyVersion, currentTrip, refresh, tz],
  );

  // One Idempotency-Key per pending new row: a double Enter or a retry after a timeout sends the
  // same key and body, so the server creates the trip once. A changed draft is a new request.
  const pendingCreate = useRef<{ body: string; key: string } | null>(null);
  const goToRef = useRef<((p: Pos) => void) | null>(null);
  const create = useCallback(
    async (d: NewRowDraft) => {
      if (creating || draftIssues(d, desk).length) return;
      setCreating(true);
      try {
        const body = draftToInput(d, tz);
        const sig = JSON.stringify(body);
        if (pendingCreate.current?.body !== sig) pendingCreate.current = { body: sig, key: crypto.randomUUID() };
        const t = await api<TripListItem>("/trips", { method: "POST", body, idempotencyKey: pendingCreate.current.key, online: true });
        pendingCreate.current = null;
        toast.success(`Trip ${t.code} created`);
        setDraft({ ...emptyDraft(d.date), customerId: d.customerId });
        setVehicleOwner("");
        // The client stays on the next row, so its name must stay visible with it.
        setLabels((l): Record<string, string> => (l.customer ? { customer: l.customer } : {}));
        // Ready for the next trip: back to the first cell that needs typing.
        goToRef.current?.({ row: 0, col: 1 });
        await refresh();
      } catch (err) {
        toast.error(errorMessage(err));
      } finally {
        setCreating(false);
      }
    },
    [creating, desk, refresh, tz],
  );

  // ── keyboard and focus ──
  const off = canCreate ? 1 : 0;
  const totalRows = trips.length + off;
  const [active, setActive] = useState<Pos>({ row: off, col: 0 });
  const [editing, setEditing] = useState<{ pos: Pos; seed?: string; retry?: string } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Columns grow to use the room when the sheet is wider than its columns; Date and Vehicle stay put while it scrolls.
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth));
    ro.observe(el);
    setRoom(el.clientWidth);
    return () => ro.disconnect();
  }, [list.isLoading]);
  const scale = useRootScale();
  const rowH = Math.round(ROW_H * scale);
  const grow = Math.max(1, room / (SHEET_WIDTH * scale)) * scale;
  const widthOf = (c: (typeof SHEET_COLUMNS)[number]) => Math.floor(c.width * grow);
  const stickyLeft = (ci: number) => (ci < 2 ? SHEET_COLUMNS.slice(0, ci).reduce((n, c) => n + widthOf(c), 0) : undefined);
  const totalWidth = Math.max(Math.round(SHEET_WIDTH * scale), SHEET_COLUMNS.reduce((n, c) => n + widthOf(c), 0));
  const scrollMargin = (canCreate ? 2 : 1) * rowH;
  const virt = useVirtualizer({ count: trips.length, getScrollElement: () => scroller.current, estimateSize: () => rowH, overscan: 8, scrollMargin });
  const items = virt.getVirtualItems();
  useEffect(() => {
    virt.measure();
  }, [rowH, virt]);

  useEffect(() => {
    const last = items[items.length - 1];
    if (last && last.index >= trips.length - 12 && list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  });

  const goTo = useCallback(
    (p: Pos) => {
      setActive(p);
      if (p.row >= off) virt.scrollToIndex(p.row - off, { align: "auto" });
      requestAnimationFrame(() => scroller.current?.querySelector(`[data-cell="${p.row}:${p.col}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    },
    [off, virt],
  );
  useEffect(() => {
    goToRef.current = goTo;
  }, [goTo]);

  const blockOf = (pos: Pos): string | null => {
    const col = SHEET_COLUMNS[pos.col]!.key;
    if (pos.row < off) return col === "status" ? "Added automatically" : canCreate ? (col === "driver" && !draft.vehicleId ? "Pick the vehicle first" : null) : "You cannot create trips";
    const t = trips[pos.row - off];
    return t ? editBlock(col, t, perms) : "Loading";
  };

  const startEdit = (pos: Pos, seed?: string) => {
    if (blockOf(pos)) return;
    const id = pos.row < off ? "" : cellId(trips[pos.row - off]!.id, SHEET_COLUMNS[pos.col]!.key);
    // A cell whose save failed reopens with what was typed, so it can be corrected and retried.
    const failed = states[id];
    dispatch({ type: "clear", id });
    setEditing({ pos, seed, retry: failed?.status === "error" ? failed.typed : undefined });
  };

  const commitCell = (pos: Pos, value: string, label?: string, owner?: string) => {
    const col = SHEET_COLUMNS[pos.col]!.key;
    if (pos.row < off) {
      setDraft((d) => patchDraft(d, col, value));
      if (label !== undefined) setLabels((l) => ({ ...l, [col]: label }));
      if (col === "vehicle") setVehicleOwner(value ? (owner ?? "") : "");
      if (col === "vehicle" && value !== draft.vehicleId) setLabels((l) => ({ ...l, driver: "" }));
      return;
    }
    const t = trips[pos.row - off];
    if (t) save(t.id, col, value, label);
  };

  const finish = (pos: Pos, exit: Exit, value?: string, label?: string, owner?: string) => {
    setEditing(null);
    scroller.current?.focus({ preventScroll: true });
    if (exit === "Cancel") return;
    if (value !== undefined) commitCell(pos, value, label, owner);
    // Enter in the new row adds the trip as soon as it has what it needs.
    if (exit === "Enter" && pos.row < off) {
      const next = patchDraft(draftNow, SHEET_COLUMNS[pos.col]!.key, value ?? "");
      if (value !== undefined && !draftIssues(next, desk).length && !creating) {
        setDraft(next);
        void create(next);
        return;
      }
    }
    // Enter in a new row that is not ready yet goes to its next empty cell, never down into a trip.
    if (exit === "Enter" && pos.row < off) {
      const filled = patchDraft(draftNow, SHEET_COLUMNS[pos.col]!.key, value ?? "");
      const nextEmpty = SHEET_COLUMNS.findIndex((c, ci) => ci > pos.col && c.key !== "status" && !newRowValue(c.key, filled) && !(c.key === "driver" && !filled.vehicleId));
      goTo(nextEmpty >= 0 ? { row: pos.row, col: nextEmpty } : pos);
    } else if (exit === "Enter") goTo(move(pos, "Enter", false, totalRows, COLUMN_COUNT));
    else if (exit === "Tab") goTo(move(pos, "Tab", false, totalRows, COLUMN_COUNT));
    else if (exit === "ShiftTab") goTo(move(pos, "Tab", true, totalRows, COLUMN_COUNT));
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    if (editing || e.target !== e.currentTarget) return;
    const nav: NavKey[] = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "Home", "End"];
    if (nav.includes(e.key as NavKey)) {
      const next = move(active, e.key as NavKey, e.shiftKey, totalRows, COLUMN_COUNT);
      // Tab past the very last cell leaves the grid, as everywhere else.
      if (e.key === "Tab" && next.row === active.row && next.col === active.col) return;
      e.preventDefault();
      goTo(next);
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      if (e.key === "Enter" && active.row < off && !missing.length) void create(draftNow);
      else startEdit(active);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (!blockOf(active) && SHEET_COLUMNS[active.col]!.kind !== "date") commitCell(active, "");
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const kind = SHEET_COLUMNS[active.col]!.kind;
      if (kind === "text" || kind === "vehicle" || kind === "driver" || kind === "customer" || kind === "date") {
        e.preventDefault();
        // A date has no text to seed, and a space is no search: the editor just opens.
        startEdit(active, kind === "date" || (kind !== "text" && e.key === " ") ? undefined : e.key);
      }
    }
  };

  const renderCell = (pos: Pos, trip: TripListItem | null) => {
    const col = SHEET_COLUMNS[pos.col]!;
    const id = trip ? cellId(trip.id, col.key) : "";
    const st = trip ? states[id] : undefined;
    const block = blockOf(pos);
    const isActive = active.row === pos.row && active.col === pos.col;
    const isEditing = editing?.pos.row === pos.row && editing.pos.col === pos.col;
    const vendor = trip ? trip.vendor.id : col.key === "driver" ? vendorId : "";
    const shown = st?.status === "saving" || st?.status === "error" ? st.shown : trip ? cellText(col.key, trip, tz) : newRowText(col.key, draftNow, newLabels);
    return (
      <div
        key={col.key}
        role="gridcell"
        aria-selected={isActive}
        aria-readonly={!!block}
        data-cell={`${pos.row}:${pos.col}`}
        title={st?.status === "error" ? st.message : (block ?? undefined)}
        onMouseDown={(e) => {
          // pickers and inputs inside the cell handle their own clicks
          if (isEditing) return;
          e.preventDefault();
          scroller.current?.focus({ preventScroll: true });
          setEditing(null);
          setActive(pos);
        }}
        onDoubleClick={() => startEdit(pos)}
        className={cn(
          "relative flex shrink-0 items-center overflow-hidden border-r border-b border-line-strong/50 px-2 text-[0.875rem]",
          block && !isActive && "text-ink-3",
          st?.status === "error" && "bg-destructive/10",
          st?.status === "saving" && "bg-surface-warm",
          pos.col < 2 && "sticky z-[2]",
          trip ? "bg-card" : "bg-surface-warm",
          isActive && "z-[3] outline-2 -outline-offset-2 outline-primary",
        )}
        style={{ width: widthOf(col), left: stickyLeft(pos.col) }}
      >
        {isEditing ? (
          <Editor
            col={col.key}
            kind={col.kind}
            initial={editing?.seed ?? editing?.retry ?? (trip ? cellValue(col.key, trip, tz) : newRowValue(col.key, draftNow))}
            seeded={editing?.seed !== undefined}
            seed={editing?.seed}
            vendorId={vendor}
            selectedId={editing?.retry ?? (trip ? cellValue(col.key, trip, tz) : newRowValue(col.key, draftNow))}
            enabled={perms.customerRead || col.kind !== "customer"}
            currentLabel={shown}
            onDone={(exit, value, label, owner) => finish(pos, exit, value, label, owner)}
          />
        ) : col.key === "status" && trip ? (
          <StatusPill styles={TRIP_STATUS} value={trip.status} label={TRIP_STATUS_LABELS[trip.status]} />
        ) : col.key === "status" ? (
          <span className="truncate text-xs text-ink-3">{creating ? "Adding…" : missing.length ? "New trip" : "Enter to add"}</span>
        ) : col.kind === "date" ? (
          <span className="truncate">{shown ? formatDate(shown) : ""}</span>
        ) : (
          <span className={cn("truncate", !shown && pos.row < off && "text-ink-3")}>{shown || (pos.row < off ? placeholder(col.key) : "")}</span>
        )}
        <span className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2" aria-hidden>
          {st?.status === "saving" && <Loader2 className="size-3.5 animate-spin text-ink-3" />}
          {st?.status === "saved" && <Check className="size-3.5 text-status-good" />}
          {st?.status === "error" && <AlertCircle className="size-3.5 text-destructive" />}
          {!st && block && isActive && !isEditing && col.key !== "status" && <Lock className="size-3 text-ink-4" />}
        </span>
        {st && <span className="sr-only" role="status">{st.status === "saving" ? "Saving" : st.status === "saved" ? "Saved" : `Not saved: ${st.message}`}</span>}
      </div>
    );
  };

  const errorCount = Object.values(states).filter((s) => s.status === "error").length;

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <NativeSelect aria-label="Show" value={view} onChange={(e) => setView(e.target.value as typeof view)} className="w-full rounded-full sm:w-44">
          {VIEWS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </NativeSelect>
        <TextInput aria-label="Search trips" placeholder="Trip, LR or vehicle no" value={search} onChange={(e) => setSearch(e.target.value)} className="rounded-full border-transparent bg-surface-warm sm:w-64" />
        <ClientChoiceSelect aria-label="Client" emptyLabel="All clients" value={client} onChange={setClient} className="w-full rounded-full sm:w-44" />
        <ExportExcelButton path={desk ? "/desk/trips/export" : "/trips/export"} name="trips" permission="trip.read" query={{ view, search: q || undefined, ...choiceFilter(client) }} />
        <p className="text-xs text-ink-3 sm:ml-auto" aria-live="polite">
          {errorCount ? `${errorCount} cell${errorCount > 1 ? "s" : ""} not saved` : "Arrows move · Enter edits and saves · Tab goes right · Esc undoes"}
        </p>
      </div>

      {list.isError && !list.data ? (
        <QueryError query={list} what="Trips" />
      ) : list.isLoading ? (
        <Skeleton className="h-72 rounded-xl" />
      ) : (
        <div
          ref={scroller}
          role="grid"
          aria-label="Trips sheet"
          aria-rowcount={totalRows + 1}
          aria-colcount={COLUMN_COUNT}
          tabIndex={0}
          onKeyDown={onGridKey}
          onFocus={(e) => e.target === e.currentTarget && setActive((a) => a)}
          className="h-[68dvh] min-h-[20rem] overflow-auto overscroll-contain rounded-xl border border-line-strong/50 bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div style={{ width: totalWidth, minWidth: "100%" }}>
            <div role="row" className="sticky top-0 z-20 flex bg-surface-inset text-xs font-medium text-ink-3" style={{ height: rowH }}>
              {SHEET_COLUMNS.map((c, ci) => (
                <div key={c.key} role="columnheader" className={cn("flex shrink-0 items-center border-r border-b border-line-strong/50 bg-surface-inset px-2", ci < 2 && "sticky z-[2]")} style={{ width: widthOf(c), left: stickyLeft(ci) }}>
                  {c.label}
                </div>
              ))}
            </div>
            {canCreate && (
              <div role="row" aria-label="New trip" className="sticky z-10 flex" style={{ top: rowH, height: rowH }}>
                {SHEET_COLUMNS.map((c, ci) => renderCell({ row: 0, col: ci }, null))}
              </div>
            )}
            {trips.length === 0 ? (
              <EmptyState icon={Plus} title="No trips here" text={q ? "Try a different search." : canCreate ? "Fill in the top row and press Enter to add one." : "Trips appear here."} />
            ) : (
              <div role="rowgroup" className="relative" style={{ height: virt.getTotalSize() - scrollMargin }}>
                {items.map((vi) => {
                  const t = trips[vi.index]!;
                  return (
                    <div key={t.id} role="row" aria-rowindex={vi.index + off + 2} className="absolute left-0 flex" style={{ height: rowH, width: totalWidth, transform: `translateY(${vi.start - scrollMargin}px)` }}>
                      {SHEET_COLUMNS.map((c, ci) => renderCell({ row: vi.index + off, col: ci }, t))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      <span className="sr-only" data-new-row={NEW_ROW} />
    </div>
  );
}

const placeholder = (col: ColumnKey) => ({ date: "Date", vehicle: "Vehicle", driver: "Driver", from: "From", to: "To", customer: "Client", lr: "At loading", cargo: "Cargo", status: "" })[col];

function newRowValue(col: ColumnKey, d: NewRowDraft): string {
  return ({ date: d.date, vehicle: d.vehicleId, driver: d.driverId, from: d.from, to: d.to, customer: d.customerId, lr: d.lr, cargo: d.cargo, status: "" })[col];
}
function newRowText(col: ColumnKey, d: NewRowDraft, labels: Record<string, string>): string {
  return col === "vehicle" || col === "driver" || col === "customer" ? (newRowValue(col, d) ? (labels[col] ?? "") : "") : newRowValue(col, d);
}

/** The editor inside one cell. Text and dates: Enter, Tab, Shift+Tab and blur save, Esc undoes. Pickers save on choosing. */
function Editor({
  col,
  kind,
  initial,
  seeded,
  seed,
  vendorId,
  selectedId,
  enabled,
  currentLabel,
  onDone,
}: {
  col: ColumnKey;
  kind: string;
  initial: string;
  seeded: boolean;
  seed?: string;
  vendorId: string;
  selectedId: string;
  enabled: boolean;
  currentLabel: string;
  onDone: (exit: Exit, value?: string, label?: string, owner?: string) => void;
}) {
  if (kind === "vehicle" || kind === "driver" || kind === "customer") return <PickerEditor kind={kind} vendorId={vendorId} selectedId={selectedId} enabled={enabled} currentLabel={currentLabel} seed={seed} onDone={onDone} />;
  return <InputEditor type={kind === "date" ? "date" : "text"} col={col} initial={initial} seeded={seeded} suggest={col === "from" || col === "to"} onDone={onDone} />;
}

function InputEditor({ type, col, initial, seeded, suggest, onDone }: { type: "date" | "text"; col: ColumnKey; initial: string; seeded: boolean; suggest: boolean; onDone: (exit: Exit, value?: string) => void }) {
  const [value, setValue] = useState(initial);
  // From and To suggest the places used before (the same list the Create trip form loads).
  const tenant = useTenantKey();
  const places = useQuery({ queryKey: [tenant, "trips", "places"], queryFn: () => api<TripPlace[]>("/trips/places"), enabled: suggest, staleTime: 5 * 60_000 });
  const listId = suggest ? `sheet-places-${col}` : undefined;
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, onDone });
  useEffect(() => {
    latest.current = { value, onDone };
  });
  const end = (exit: Exit) => {
    if (done.current) return;
    done.current = true;
    onDone(exit, exit === "Cancel" ? undefined : value);
  };
  // The row can scroll out of the virtual window while editing: save instead of dropping the edit.
  // The node check skips React's dev-only remount, where the input stays in the page.
  useEffect(() => {
    const el = input.current;
    return () => {
      queueMicrotask(() => {
        if (done.current || el?.isConnected) return;
        done.current = true;
        latest.current.onDone("Stay", latest.current.value);
      });
    };
  }, []);
  return (
    <>
    <input
      ref={input}
      autoFocus
      type={type}
      list={listId}
      aria-label={placeholder(col)}
      value={value}
      maxLength={col === "lr" ? 40 : col === "cargo" ? 300 : 120}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => {
        // typing replaces the cell; Enter / F2 / double click edits what is there
        if (seeded) e.currentTarget.setSelectionRange?.(value.length, value.length);
        else if (type === "text") e.currentTarget.select();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") end("Enter");
        else if (e.key === "Tab") end(e.shiftKey ? "ShiftTab" : "Tab");
        else if (e.key === "Escape") end("Cancel");
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onBlur={() => end("Stay")}
      className="h-8 w-full min-w-0 rounded-sm bg-card px-1 text-[0.875rem] outline-none"
    />
    {listId && (
      <datalist id={listId}>
        {(places.data ?? []).slice(0, 300).map((p) => (
          <option key={p.name} value={p.name} />
        ))}
      </datalist>
    )}
    </>
  );
}

function PickerEditor({ kind, seed, vendorId, selectedId, enabled, currentLabel, onDone }: { kind: "vehicle" | "driver" | "customer"; seed?: string; vendorId: string; selectedId: string; enabled: boolean; currentLabel: string; onDone: (exit: Exit, value?: string, label?: string, owner?: string) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!seed) wrap.current?.querySelector("button")?.focus();
  }, [seed]);
  const filter = { vendorId: vendorId || undefined };
  const vehicleFilter = { lifecycle: "active" as const, vendorId: kind === "vehicle" && vendorId ? vendorId : undefined };
  const desk = useIsDesk();
  const deskVehicles = useDeskVehicles(null, desk && kind === "vehicle");
  const vehicles = useVehicleOptions(vehicleFilter, { selectedId, enabled: kind === "vehicle" && !desk });
  const drivers = useDriverOptions({ ...filter, status: "active" }, { selectedId, enabled: kind === "driver" && !desk });
  const customers = useClientOptions(kind === "customer" && enabled);
  const source = kind === "vehicle" ? vehicles : kind === "driver" ? drivers : null;
  const options = useMemo(
    () =>
      kind === "vehicle" && desk
        ? (deskVehicles.data ?? []).map((v) => ({ value: v.id, label: v.registrationNumber, hint: [v.busy ? "Busy" : "Free", v.defaultDriverName ?? "no driver"].join(" · "), disabled: v.busy || !v.defaultDriverId }))
        : kind === "vehicle"
        ? vehicles.items.map((v) => ({ value: v.id, label: v.registrationNumber, hint: v.driver?.name }))
        : kind === "driver"
          ? drivers.items.map((d) => ({ value: d.id, label: d.name, hint: d.code }))
          : [...(customers.data ?? []).map((c) => ({ value: c.id, label: c.label })), ...(desk ? [] : [{ value: EXTERNAL, label: "3PL (external)" }]), ...(selectedId !== EXTERNAL && selectedId && currentLabel && !(customers.data ?? []).some((c) => c.id === selectedId) ? [{ value: selectedId, label: currentLabel }] : [])],
    [kind, desk, deskVehicles.data, vehicles.items, drivers.items, customers.data, selectedId, currentLabel],
  );
  return (
    <div
      ref={wrap}
      className="w-full"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone("Cancel");
        }
      }}
    >
      <SearchSelect
        value={selectedId}
        options={options}
        clearable={kind === "customer"}
        loading={source ? source.isLoading : customers.isLoading}
        onSearch={source?.setSearch}
        initialSearch={seed}
        footnote={source?.footnote}
        placeholder={`Pick ${kind}`}
        className="h-8 min-h-8"
        onChange={(v) => onDone("Stay", v, options.find((o) => o.value === v)?.label ?? "", kind === "vehicle" ? vehicles.items.find((x) => x.id === v)?.vendor.id : undefined)}
      />
    </div>
  );
}
