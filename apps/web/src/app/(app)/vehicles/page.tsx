"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type Page, VEHICLE_TYPES, VEHICLE_TYPE_LABELS, type VehicleListItem, type VehicleListQuery, type VehicleStats } from "@vms/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowRight, CheckCircle2, Eye, Fuel, LayoutGrid, Loader2, MoreHorizontal, Pencil, Plus, Radio, Route, Search, SlidersHorizontal, Table2, Truck, TriangleAlert, UserRound, X, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { FilterChips, VEHICLE_STATUS } from "@/components/common/status";
import { VehicleForm } from "@/components/fleet/vehicle-form";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api/client";
import { useBranches, useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatKm, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

const TYPE_SHORT: Record<string, string> = { lcv: "LCV", icv: "ICV", hcv: "HCV", trailer: "Trailer", container: "Container", tanker: "Tanker", reefer: "Reefer", tipper: "Tipper", car: "Car", bus: "Bus", other: "Other" };

type StatusFilter = "all" | "on_trip" | "assigned" | "available" | "maintenance" | "inactive";
type MoreFilters = { vendorId: string; branchId: string; vehicleType: string; driver: string; docs: string; gps: string };
const NO_FILTERS: MoreFilters = { vendorId: "", branchId: "", vehicleType: "", driver: "", docs: "", gps: "" };
const VIEW_KEY = "vms.vehicles.view";

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const vehicleHref = (v: VehicleListItem, action?: "edit" | "assign" | "load") => `/vehicles/view?id=${v.id}${action ? `&action=${action}` : ""}`;

/** The trip's driver, only when it differs from the vehicle's default driver. */
function tripDriver(v: VehicleListItem) {
  const d = v.currentTrip?.driver;
  return d && d.id !== v.driver?.id ? d : null;
}

const tripLabel = (t: NonNullable<VehicleListItem["currentTrip"]>) => (t.lrNumber ? `LR ${t.lrNumber}` : t.code);

function StatusBadge({ v }: { v: VehicleListItem }) {
  const s = VEHICLE_STATUS[v.displayStatus]!;
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium", s.cls)}>{s.label}</span>;
}

/**
 * Document status of a vehicle, worst first: Expired → Expiring → Missing (a required type such as
 * RC or insurance is not on file) → Complete.
 */
function docState(v: VehicleListItem) {
  const { expired, expiringSoon, missing } = v.documentAlerts;
  const n = (k: number, what: string) => `${k} ${what}${k > 1 ? "s" : ""}`;
  if (expired) return { key: "expired", label: "Expired", detail: n(expired, "document") + " expired", icon: XCircle, cls: "text-status-critical" };
  if (expiringSoon) return { key: "expiring", label: "Expiring", detail: n(expiringSoon, "document") + " expiring within 30 days", icon: TriangleAlert, cls: "text-status-warning" };
  if (missing) return { key: "missing", label: "Missing", detail: n(missing, "required document") + " not on file", icon: TriangleAlert, cls: "text-status-warning" };
  return { key: "complete", label: "Complete", detail: "All required documents on file and valid", icon: CheckCircle2, cls: "text-status-good" };
}

/** Docs / GPS / Fuel as three quiet indicators: green when fine, amber/red when documents need attention. */
function Indicators({ v }: { v: VehicleListItem }) {
  const d = docState(v);
  const docs = { icon: d.icon, cls: d.cls, title: d.detail };
  const items = [
    { label: "Docs", ...docs },
    { label: "GPS", icon: Radio, cls: v.hasGps ? "text-status-good" : "text-subtle", title: v.hasGps ? "GPS device installed" : "No GPS device", off: !v.hasGps },
    { label: "Fuel", icon: Fuel, cls: v.hasFuelSensor ? "text-status-good" : "text-subtle", title: v.hasFuelSensor ? "Fuel sensor installed" : "No fuel sensor", off: !v.hasFuelSensor },
  ];
  return (
    <span className="flex items-center gap-3 text-xs">
      {items.map((i) => (
        <span key={i.label} title={i.title} className={cn("inline-flex items-center gap-1", "off" in i && i.off ? "text-subtle" : "text-foreground")}>
          <i.icon className={cn("size-3.5", i.cls)} aria-hidden />
          <span className={cn("off" in i && i.off && "line-through")}>{i.label}</span>
          <span className="sr-only">: {i.title}</span>
        </span>
      ))}
    </span>
  );
}

function QuickActions({ v, className }: { v: VehicleListItem; className?: string }) {
  const can = useCan();
  const active = v.lifecycleStatus === "active";
  const canLoad = active && can("trip.create") && v.operationalStatus === "available" && !!v.driver && !v.currentTrip;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon" className={cn("relative z-10 size-8 text-muted-foreground", className)} aria-label={`Actions for ${formatRegistration(v.registrationNumber)}`} />}
        onClick={(e) => e.stopPropagation()}
      >
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuItem render={<Link href={vehicleHref(v)} />}>
          <Eye aria-hidden /> View
        </DropdownMenuItem>
        {can("vehicle.update") && (
          <DropdownMenuItem render={<Link href={vehicleHref(v, "edit")} />}>
            <Pencil aria-hidden /> Edit
          </DropdownMenuItem>
        )}
        {can("vehicle.assign") && active && (
          <DropdownMenuItem render={<Link href={vehicleHref(v, "assign")} />}>
            <UserRound aria-hidden /> {v.driver ? "Change driver" : "Assign driver"}
          </DropdownMenuItem>
        )}
        {canLoad && (
          <DropdownMenuItem render={<Link href={vehicleHref(v, "load")} />}>
            <Route aria-hidden /> Create trip
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function VehicleCard({ v }: { v: VehicleListItem }) {
  const s = VEHICLE_STATUS[v.displayStatus]!;
  const td = tripDriver(v);
  return (
    <article className="vms-card vms-interactive group relative flex flex-col p-4 has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-primary/30">
      <div className="flex items-start gap-2.5">
        <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", s.cls)}>
          <Truck className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          {/* The registration link covers the whole card; the actions menu sits above it. */}
          <Link href={vehicleHref(v)} className="block font-semibold tracking-wide whitespace-nowrap outline-none after:absolute after:inset-0 after:rounded-[inherit]">
            {formatRegistration(v.registrationNumber)}
          </Link>
          <p className="truncate text-xs text-muted-foreground">{TYPE_SHORT[v.vehicleType] ?? v.vehicleType}</p>
        </div>
        <StatusBadge v={v} />
      </div>

      <div className="mt-3 min-w-0">
        <p className="text-xs text-muted-foreground">Driver</p>
        <p className={cn("truncate font-medium", !v.driver && "text-subtle")}>{v.driver?.name ?? "Unassigned"}</p>
        {td && (
          <p className="truncate text-xs text-[var(--series-1)]" title="This trip is driven by someone other than the default driver">
            Trip driver: <span className="font-medium">{td.name}</span>
          </p>
        )}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2 text-sm">
        <span className="tabular-nums">{formatKm(v.odometerKm)}</span>
        {v.currentTrip ? <span className="truncate font-medium text-[var(--series-1)]">{tripLabel(v.currentTrip)}</span> : <span className="text-xs text-subtle">No trip</span>}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
        <Indicators v={v} />
        <QuickActions v={v} className="-my-1 -mr-2" />
      </div>
      <span className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary opacity-80 group-hover:opacity-100">
        View vehicle <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
      </span>
    </article>
  );
}

/** Virtualized table: only visible rows are rendered, so hundreds of vehicles stay fast. */
function VehicleTable({ items, onEnd }: { items: VehicleListItem[]; onEnd: () => void }) {
  const parentRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns non-memoizable functions by design
  const virtualizer = useVirtualizer({ count: items.length, getScrollElement: () => parentRef.current, estimateSize: () => 56, overscan: 8 });
  const virtualItems = virtualizer.getVirtualItems();
  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1];
    if (last && last.index >= items.length - 5) onEnd();
  }, [virtualItems, items.length, onEnd]);
  const cols = "grid-cols-[1.3fr_0.9fr_1.4fr_1fr_0.8fr_0.9fr_2.5rem]";
  return (
    <div className="vms-card overflow-hidden">
      <div className="overflow-x-auto">
        <div className="min-w-[820px]" role="table" aria-label="Vehicles">
          <div className={cn("grid gap-3 border-b border-border bg-muted/60 px-4 py-2 text-xs font-medium text-muted-foreground", cols)} role="row">
            {["Vehicle", "Status", "Driver", "Current trip", "KM", "Documents", ""].map((h, i) => (
              <span key={i} role="columnheader">
                {h || <span className="sr-only">Actions</span>}
              </span>
            ))}
          </div>
          <div ref={parentRef} className="h-[calc(100dvh-20rem)] min-h-[360px] overflow-y-auto" role="rowgroup">
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualItems.map((row) => {
                const v = items[row.index]!;
                const td = tripDriver(v);
                const docs = docState(v);
                return (
                  <div
                    key={v.id}
                    role="row"
                    onClick={() => router.push(vehicleHref(v))}
                    className={cn("absolute left-0 grid w-full cursor-pointer items-center gap-3 border-b border-border px-4 text-sm hover:bg-muted/40", cols)}
                    style={{ height: row.size, transform: `translateY(${row.start}px)` }}
                  >
                    <span role="cell" className="min-w-0">
                      <Link href={vehicleHref(v)} onClick={(e) => e.stopPropagation()} className="block font-semibold whitespace-nowrap hover:underline">
                        {formatRegistration(v.registrationNumber)}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground">{TYPE_SHORT[v.vehicleType] ?? v.vehicleType}</span>
                    </span>
                    <span role="cell">
                      <StatusBadge v={v} />
                    </span>
                    <span role="cell" className="min-w-0">
                      <span className={cn("block truncate", !v.driver && "text-subtle")}>{v.driver?.name ?? "Unassigned"}</span>
                      {td && <span className="block truncate text-xs text-[var(--series-1)]">Trip: {td.name}</span>}
                    </span>
                    <span role="cell" className="truncate">
                      {v.currentTrip ? <span className="font-medium text-[var(--series-1)]">{tripLabel(v.currentTrip)}</span> : <span className="text-subtle">—</span>}
                    </span>
                    <span role="cell" className="tabular-nums">{formatKm(v.odometerKm)}</span>
                    <span role="cell" className="min-w-0 text-xs">
                      <Link
                        href={`/vehicles/view?id=${v.id}&tab=documents`}
                        onClick={(e) => e.stopPropagation()}
                        title={docs.detail}
                        className={cn("inline-flex items-center gap-1 font-medium hover:underline", docs.cls)}
                      >
                        <docs.icon className="size-3.5 shrink-0" aria-hidden />
                        {docs.label}
                        {docs.key !== "complete" && <span className="font-normal text-muted-foreground">({docs.key === "expired" ? v.documentAlerts.expired : docs.key === "expiring" ? v.documentAlerts.expiringSoon : v.documentAlerts.missing})</span>}
                      </Link>
                    </span>
                    <span role="cell">
                      <QuickActions v={v} />
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One compact line of counts instead of big tiles. */
function FleetSummary({ stats }: { stats: VehicleStats | undefined }) {
  const s = stats?.byStatus;
  const n = (x: number | undefined) => (s ? (x ?? 0) : "—");
  const items: { label: string; value: number | string; dot: string; hideZero?: boolean }[] = [
    { label: "Vehicles", value: stats && s ? stats.total - (s.inactive ?? 0) : "—", dot: "bg-foreground/60" },
    { label: "On trip", value: s ? (s.running ?? 0) + (s.idle ?? 0) : "—", dot: "bg-[var(--series-1)]" },
    { label: "Assigned", value: n(s?.assigned), dot: "bg-[var(--series-1)]/50" },
    { label: "Available", value: n(s?.available), dot: "bg-status-good" },
    { label: "Maintenance", value: n(s?.maintenance), dot: "bg-status-warning" },
    { label: "Documents need attention", value: stats?.documentAlerts.vehiclesNeedingAttention ?? "—", dot: "bg-status-critical" },
    { label: "Offline", value: n(s?.offline), dot: "bg-muted-foreground", hideZero: true },
    { label: "Inactive", value: n(s?.inactive), dot: "bg-muted-foreground", hideZero: true },
  ];
  return (
    <div className="mb-4 overflow-x-auto">
      <dl className="flex w-max items-center gap-x-4 gap-y-1 text-sm sm:w-auto sm:flex-wrap">
        {items
          .filter((i) => !(i.hideZero && (i.value === 0 || i.value === "—")))
          .map((i, idx) => (
            <div key={i.label} className="flex items-center gap-1.5 whitespace-nowrap">
              {idx > 0 && <span className="mr-2.5 h-4 w-px bg-border" aria-hidden />}
              <span className={cn("size-2 rounded-full", i.dot)} aria-hidden />
              <dd className="font-semibold tabular-nums">{i.value}</dd>
              <dt className="text-muted-foreground">{i.label}</dt>
            </div>
          ))}
      </dl>
    </div>
  );
}

function VehiclesScreen() {
  const can = useCan();
  const tenant = useTenantKey();
  const params = useSearchParams();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>((params.get("status") as StatusFilter) ?? "all");
  const [more, setMore] = useState<MoreFilters>({ ...NO_FILTERS, vendorId: params.get("vendorId") ?? "", docs: params.get("docs") ?? "" });
  const [showMore, setShowMore] = useState(() => Object.values(more).some(Boolean));
  const [view, setView] = useState<"cards" | "table">(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(VIEW_KEY) === "table" ? "table" : "cards";
    } catch {
      return "cards";
    }
  });
  const [adding, setAdding] = useState(false);
  const q = useDebounced(search);
  const vendors = useVendorOptions();
  const branches = useBranches();
  const moreCount = Object.values(more).filter(Boolean).length;
  const setFilter = (key: keyof MoreFilters, value: string) => setMore((m) => ({ ...m, [key]: value }));

  const stats = useQuery({ queryKey: [tenant, "vehicles", "stats"], queryFn: () => api<VehicleStats>("/vehicles/stats") });
  const filterQuery = {
    search: q,
    ...Object.fromEntries(Object.entries(more).filter(([, v]) => v)),
    ...(status === "inactive" ? { lifecycle: "inactive" } : status === "all" ? {} : { status }),
  } as VehicleListQuery;
  const list = useInfiniteQuery({
    queryKey: [tenant, "vehicles", "list", filterQuery],
    queryFn: ({ pageParam }) => api<Page<VehicleListItem>>("/vehicles", { query: { ...filterQuery, limit: 60, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const sentinel = useRef<HTMLDivElement>(null);
  const loadMore = () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
  useEffect(() => {
    if (view !== "cards" || !sentinel.current) return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && loadMore(), { rootMargin: "400px" });
    io.observe(sentinel.current);
    return () => io.disconnect();
  });

  const filtered = !!q || status !== "all" || moreCount > 0;

  return (
    <>
      <PageHeader
        title="Fleet"
        actions={
          can("vehicle.create") && (
            <Button onClick={() => setAdding(true)} className="vms-shine">
              <Plus aria-hidden /> Add vehicle
            </Button>
          )
        }
      />

      <FleetSummary stats={stats.data} />

      <div className="mb-3 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative lg:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <TextInput
            aria-label="Search vehicles"
            placeholder="Search vehicles…"
            title="Registration, driver, vehicle type, make or model"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {list.isFetching && !list.isFetchingNextPage && q !== "" && <Loader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-subtle" aria-hidden />}
        </div>
        <div className="max-sm:-mx-3 max-sm:overflow-x-auto max-sm:px-3">
          <FilterChips
            label="Status"
            value={status}
            onChange={setStatus}
            scrollOnPhone
            options={[
              { value: "all", label: "All" },
              { value: "on_trip", label: "On trip" },
              { value: "assigned", label: "Assigned" },
              { value: "available", label: "Available" },
              { value: "maintenance", label: "Maintenance" },
              { value: "inactive", label: "Inactive" },
            ]}
          />
        </div>
        <div className="flex gap-2 lg:ml-auto">
          <Button variant="outline" aria-expanded={showMore} aria-controls="vehicle-more-filters" onClick={() => setShowMore((o) => !o)} className={cn(moreCount > 0 && "border-primary text-primary")}>
            <SlidersHorizontal aria-hidden /> More filters
            {moreCount > 0 && <span className="rounded-md bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">{moreCount}</span>}
          </Button>
          <div className="inline-flex rounded-lg bg-muted p-0.5" role="group" aria-label="View">
            {(
              [
                { key: "cards", label: "Cards", icon: LayoutGrid },
                { key: "table", label: "Table", icon: Table2 },
              ] as const
            ).map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                aria-label={`${label} view`}
                onClick={() => {
                  setView(key);
                  try {
                    window.localStorage.setItem(VIEW_KEY, key);
                  } catch {
                    // ignore
                  }
                }}
                className={cn("grid size-9 place-items-center rounded-md text-muted-foreground", view === key && "bg-card text-foreground shadow-sm")}
              >
                <Icon className="size-4" aria-hidden />
              </button>
            ))}
          </div>
        </div>
      </div>

      {showMore && (
        <div id="vehicle-more-filters" className="vms-card mb-3 grid grid-cols-2 gap-2 p-3 sm:grid-cols-3 xl:grid-cols-6">
          {(vendors.data?.length ?? 0) > 1 && (
            <NativeSelect aria-label="Vendor" value={more.vendorId} onChange={(e) => setFilter("vendorId", e.target.value)}>
              <option value="">All vendors</option>
              {vendors.data!.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </NativeSelect>
          )}
          <NativeSelect aria-label="Branch" value={more.branchId} onChange={(e) => setFilter("branchId", e.target.value)}>
            <option value="">All branches</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label="Vehicle type" value={more.vehicleType} onChange={(e) => setFilter("vehicleType", e.target.value)}>
            <option value="">All types</option>
            {VEHICLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {VEHICLE_TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label="Driver" value={more.driver} onChange={(e) => setFilter("driver", e.target.value)}>
            <option value="">Any driver</option>
            <option value="with">With driver</option>
            <option value="without">No driver</option>
          </NativeSelect>
          <NativeSelect aria-label="Documents" value={more.docs} onChange={(e) => setFilter("docs", e.target.value)}>
            <option value="">Any documents</option>
            <option value="attention">Need attention</option>
            <option value="expired">Expired</option>
            <option value="expiring">Expiring soon</option>
            <option value="missing">Missing a required document</option>
            <option value="ok">Complete</option>
          </NativeSelect>
          <NativeSelect aria-label="GPS" value={more.gps} onChange={(e) => setFilter("gps", e.target.value)}>
            <option value="">Any GPS</option>
            <option value="yes">With GPS</option>
            <option value="no">No GPS</option>
          </NativeSelect>
          {moreCount > 0 && (
            <Button variant="ghost" size="sm" className="col-span-full justify-self-start" onClick={() => setMore(NO_FILTERS)}>
              <X aria-hidden /> Clear filters
            </Button>
          )}
        </div>
      )}

      {list.isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-[196px] rounded-[var(--radius)]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="vms-card">
          <EmptyState icon={Truck} title="No vehicles found" text={filtered ? "Try different filters." : "Add your first vehicle to get started."} />
        </div>
      ) : view === "cards" ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {items.map((v) => (
              <VehicleCard key={v.id} v={v} />
            ))}
          </div>
          <div ref={sentinel} className="flex justify-center py-6" aria-hidden>
            {list.isFetchingNextPage && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
          </div>
        </>
      ) : (
        <VehicleTable items={items} onEnd={loadMore} />
      )}

      {can("vehicle.create") && <VehicleForm open={adding} onOpenChange={setAdding} />}
    </>
  );
}

export default function VehiclesPage() {
  return (
    <Suspense>
      <VehiclesScreen />
    </Suspense>
  );
}
