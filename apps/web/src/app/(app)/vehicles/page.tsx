"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type Page, VEHICLE_TYPE_LABELS, type VehicleListItem, type VehicleStats } from "@vms/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CircleOff, Fuel, LayoutGrid, Loader2, MapPin, Plus, Radio, Search, Table2, Truck, UserRound, Wrench, CheckCircle2, CircleDot } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { DocAlertBadge, FilterChips, StatusPill, VEHICLE_STATUS } from "@/components/common/status";
import { VehicleForm } from "@/components/fleet/vehicle-form";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useBranches, useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatKm, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

const TYPE_SHORT: Record<string, string> = { lcv: "LCV", icv: "ICV", hcv: "HCV", trailer: "Trailer", container: "Container", tanker: "Tanker", reefer: "Reefer", tipper: "Tipper", car: "Car", bus: "Bus", other: "Other" };

type StatusFilter = "all" | "assigned" | "available" | "maintenance" | "inactive";
const VIEW_KEY = "vms.vehicles.view";

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function VehicleCard({ v }: { v: VehicleListItem }) {
  const s = VEHICLE_STATUS[v.displayStatus]!;
  const StatusIcon = s.icon;
  return (
    <Link href={`/vehicles/view?id=${v.id}`} className="vms-card vms-interactive group flex flex-col p-4 outline-none focus-visible:ring-3 focus-visible:ring-primary/30">
      <div className="flex items-start gap-3">
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", s.cls)}>
          <Truck className="size-5" aria-hidden />
        </span>
        {/* Registration gets the full width; status sits with the model so nothing is cut off. */}
        <div className="min-w-0 flex-1">
          <p className="font-semibold tracking-wide whitespace-nowrap">{formatRegistration(v.registrationNumber)}</p>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="truncate">{[v.make, v.model].filter(Boolean).join(" ") || VEHICLE_TYPE_LABELS[v.vehicleType]}</span>
            <span className={cn("inline-flex shrink-0 items-center gap-1 font-medium", s.cls.split(" ").find((c) => c.startsWith("text-")))}>
              <StatusIcon className="size-3.5" aria-hidden /> {s.label}
            </span>
          </p>
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
        {[
          { k: "Type", v: TYPE_SHORT[v.vehicleType] ?? v.vehicleType },
          { k: "Odometer", v: v.odometerKm ? formatKm(v.odometerKm).replace(" km", "") : "—" },
          { k: "Vendor", v: v.vendor.name },
        ].map((m) => (
          <div key={m.k} className="rounded-lg bg-muted/60 px-2 py-2">
            <dd className="truncate text-sm font-semibold tabular-nums">{m.v}</dd>
            <dt className="text-[0.68rem] text-muted-foreground">{m.k}</dt>
          </div>
        ))}
      </dl>
      <div className="mt-3 grid gap-1.5 text-sm">
        <p className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <UserRound className="size-3.5" aria-hidden /> Driver
          </span>
          <span className="truncate font-medium">{v.driver?.name ?? "Unassigned"}</span>
        </p>
        <p className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <MapPin className="size-3.5" aria-hidden /> Branch
          </span>
          <span className="truncate">{v.branch?.name ?? "—"}</span>
        </p>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
        <DocAlertBadge {...v.documentAlerts} />
        <span
          className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs", v.hasGps ? "bg-muted text-foreground" : "bg-muted text-subtle line-through")}
          title={v.hasGps ? "GPS device installed" : "No GPS device"}
        >
          <Radio className="size-3" aria-hidden /> GPS
        </span>
        <span
          className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs", v.hasFuelSensor ? "bg-muted text-foreground" : "bg-muted text-subtle line-through")}
          title={v.hasFuelSensor ? "Fuel sensor installed" : "No fuel sensor"}
        >
          <Fuel className="size-3" aria-hidden /> Fuel
        </span>
      </div>
    </Link>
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
  const cols = "grid-cols-[1.3fr_1.4fr_1fr_1.1fr_1fr_0.9fr_1.1fr]";
  return (
    <div className="vms-card overflow-hidden">
      <div className="overflow-x-auto">
        <div className="min-w-[960px]">
          <div className={cn("grid border-b border-border bg-muted/60 px-4 py-2 text-xs font-medium text-muted-foreground", cols)} role="row">
            {["Registration", "Make / model", "Vendor", "Driver", "Status", "Odometer", "Documents"].map((h) => (
              <span key={h} role="columnheader">
                {h}
              </span>
            ))}
          </div>
          <div ref={parentRef} className="h-[calc(100dvh-24rem)] min-h-[360px] overflow-y-auto" role="rowgroup">
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualItems.map((row) => {
                const v = items[row.index]!;
                return (
                  <button
                    key={v.id}
                    type="button"
                    role="row"
                    onClick={() => router.push(`/vehicles/view?id=${v.id}`)}
                    className={cn("absolute left-0 grid w-full items-center border-b border-border px-5 text-left text-sm hover:bg-muted/40", cols)}
                    style={{ height: row.size, transform: `translateY(${row.start}px)` }}
                  >
                    <span className="font-semibold">{formatRegistration(v.registrationNumber)}</span>
                    <span className="truncate text-muted-foreground">{[v.make, v.model].filter(Boolean).join(" ") || "—"}</span>
                    <span className="truncate">{v.vendor.name}</span>
                    <span className="truncate">{v.driver?.name ?? <span className="text-subtle">Unassigned</span>}</span>
                    <span>
                      <StatusPill styles={VEHICLE_STATUS} value={v.displayStatus} />
                    </span>
                    <span className="tabular-nums">{formatKm(v.odometerKm)}</span>
                    <span>
                      <DocAlertBadge {...v.documentAlerts} />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function VehiclesScreen() {
  const can = useCan();
  const tenant = useTenantKey();
  const params = useSearchParams();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>((params.get("status") as StatusFilter) ?? "all");
  const [vendorId, setVendorId] = useState(params.get("vendorId") ?? "");
  const [branchId, setBranchId] = useState("");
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

  const stats = useQuery({ queryKey: [tenant, "vehicles", "stats"], queryFn: () => api<VehicleStats>("/vehicles/stats") });
  const filterQuery = {
    search: q,
    vendorId,
    branchId,
    ...(status === "inactive" ? { lifecycle: "inactive" } : status === "all" ? {} : { status }),
  };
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

  const s = stats.data?.byStatus;
  const activeTotal = s ? stats.data!.total - s.inactive : undefined;

  return (
    <>
      <PageHeader
        title="Fleet"
        description={stats.data ? `${stats.data.total} vehicles · ${stats.data.withoutGps} active without GPS` : "Vehicles across your vendors"}
        actions={
          can("vehicle.create") && (
            <Button onClick={() => setAdding(true)} className="vms-shine">
              <Plus aria-hidden /> Add vehicle
            </Button>
          )
        }
      />

      <SummaryStrip
        items={[
          { label: "Active vehicles", value: activeTotal ?? "—", icon: Truck, tone: "blue", onClick: () => setStatus("all"), active: status === "all" },
          { label: "Assigned", value: s ? s.assigned + s.running + s.idle : "—", icon: CircleDot, tone: "violet", onClick: () => setStatus("assigned"), active: status === "assigned" },
          { label: "Available", value: s?.available ?? "—", icon: CheckCircle2, tone: "emerald", onClick: () => setStatus("available"), active: status === "available" },
          { label: "Maintenance", value: s?.maintenance ?? "—", icon: Wrench, tone: "orange", onClick: () => setStatus("maintenance"), active: status === "maintenance" },
          { label: "Docs expired", value: stats.data?.documentAlerts.vehiclesWithExpired ?? "—", icon: CircleOff, tone: "red" },
        ]}
      />

      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center">
        <div className="relative xl:w-80">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <TextInput aria-label="Search vehicles" placeholder="Registration, make or model" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <FilterChips
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "All" },
            { value: "assigned", label: "Assigned", count: s ? s.assigned : undefined },
            { value: "available", label: "Available", count: s?.available },
            { value: "maintenance", label: "Maintenance", count: s?.maintenance },
            { value: "inactive", label: "Inactive", count: s?.inactive },
          ]}
        />
        <div className="flex gap-2 xl:ml-auto">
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
          <NativeSelect aria-label="Branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="w-40">
            <option value="">All branches</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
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

      {list.isLoading ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[250px] rounded-[var(--radius)]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="vms-card">
          <EmptyState icon={Truck} title="No vehicles found" text={q || status !== "all" || vendorId || branchId ? "Try different filters." : "Add your first vehicle to get started."} />
        </div>
      ) : view === "cards" ? (
        <>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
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
