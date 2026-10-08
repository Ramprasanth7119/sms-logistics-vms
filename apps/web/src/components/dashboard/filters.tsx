"use client";

import { useQuery } from "@tanstack/react-query";
import type { Page } from "@vms/contracts";
import { CalendarRange, SlidersHorizontal, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { SearchSelect } from "@/components/common/search-select";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PRESETS, type PresetKey, periodLabel, presetRange } from "./dash-utils";

export interface DashboardFilters {
  preset: PresetKey;
  from: string;
  to: string;
  vehicleId: string;
  driverId: string;
  route: string;
  category: string;
}

type Patch = Partial<Omit<DashboardFilters, "from" | "to"> & { from: string; to: string }>;

/** Dashboard filters live in the address, so a filtered view can be shared or bookmarked. */
export function useDashboardFilters() {
  const params = useSearchParams();
  const router = useRouter();
  const today = localToday();
  const raw = params.get("range") as PresetKey | null;
  const preset: PresetKey = raw && PRESETS.some((p) => p.key === raw) ? raw : "this_month";
  const custom = preset === "custom" && params.get("from") && params.get("to");
  const range = custom ? { from: params.get("from")!, to: params.get("to")! } : presetRange(preset === "custom" ? "this_month" : preset, today);
  const filters: DashboardFilters = {
    preset,
    ...range,
    vehicleId: params.get("vehicle") ?? "",
    driverId: params.get("driver") ?? "",
    route: params.get("route") ?? "",
    category: params.get("category") ?? "",
  };
  const set = (patch: Patch) => {
    const next = { ...filters, ...patch };
    const sp = new URLSearchParams();
    if (next.preset !== "this_month") sp.set("range", next.preset);
    if (next.preset === "custom") {
      sp.set("from", next.from);
      sp.set("to", next.to);
    }
    if (next.vehicleId) sp.set("vehicle", next.vehicleId);
    if (next.driverId) sp.set("driver", next.driverId);
    if (next.route) sp.set("route", next.route);
    if (next.category) sp.set("category", next.category);
    const qs = sp.toString();
    router.replace(qs ? `/dashboard?${qs}` : "/dashboard", { scroll: false });
  };
  const clear = () => router.replace("/dashboard", { scroll: false });
  return { filters, set, clear };
}

type Option = { value: string; label: string; hint?: string };

function useOptions(kind: "vehicles" | "drivers", vendorId: string, enabled: boolean) {
  const tenant = useTenantKey();
  return useQuery({
    queryKey: [tenant, kind, "options", "dashboard", vendorId],
    queryFn: async (): Promise<Option[]> => {
      const page = await api<Page<{ id: string; name?: string; registrationNumber?: string; code?: string }>>(`/${kind}`, { query: { limit: 200, ...(vendorId ? { vendorId } : {}) } });
      return page.items.map((x) => ({ value: x.id, label: x.registrationNumber ? formatRegistration(x.registrationNumber) : (x.name ?? "—"), hint: x.code }));
    },
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function FilterBar({
  filters,
  set,
  clear,
  vendorId,
  routes,
  categories,
}: {
  filters: DashboardFilters;
  set: (p: Patch) => void;
  clear: () => void;
  vendorId: string;
  routes: string[];
  categories: { code: string; name: string }[];
}) {
  const [open, setOpen] = useState(false);
  // Labels for the chips: loaded once something is filtered or the drawer opens.
  const vehicles = useOptions("vehicles", vendorId, open || !!filters.vehicleId);
  const drivers = useOptions("drivers", vendorId, open || !!filters.driverId);
  const nameOf = (list: Option[] | undefined, id: string) => list?.find((o) => o.value === id)?.label ?? "Selected";
  const chips = [
    filters.vehicleId && { key: "vehicle", label: `Vehicle: ${nameOf(vehicles.data, filters.vehicleId)}`, clear: { vehicleId: "" } },
    filters.driverId && { key: "driver", label: `Driver: ${nameOf(drivers.data, filters.driverId)}`, clear: { driverId: "" } },
    filters.route && { key: "route", label: `Route: ${filters.route}`, clear: { route: "" } },
    filters.category && { key: "category", label: `Expenses: ${categories.find((c) => c.code === filters.category)?.name ?? filters.category}`, clear: { category: "" } },
  ].filter(Boolean) as { key: string; label: string; clear: Patch }[];
  const today = localToday();

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Dashboard filters">
      <label className="relative flex items-center">
        <CalendarRange className="pointer-events-none absolute left-3 size-4 text-muted-foreground" aria-hidden />
        <span className="sr-only">Period</span>
        <NativeSelect
          className="h-9 w-auto pl-9 text-sm"
          value={filters.preset}
          onChange={(e) => {
            const key = e.target.value as PresetKey;
            set(key === "custom" ? { preset: key, from: filters.from, to: filters.to } : { preset: key });
          }}
        >
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.key === "custom" ? "Custom range" : p.label}
            </option>
          ))}
        </NativeSelect>
      </label>
      {filters.preset === "custom" ? (
        <span className="flex items-center gap-1.5">
          <TextInput aria-label="From" type="date" className="h-9 w-[9.5rem]" value={filters.from} max={filters.to} onChange={(e) => e.target.value && set({ preset: "custom", from: e.target.value, to: filters.to })} />
          <span className="text-muted-foreground">–</span>
          <TextInput aria-label="To" type="date" className="h-9 w-[9.5rem]" value={filters.to} min={filters.from} max={today} onChange={(e) => e.target.value && set({ preset: "custom", from: filters.from, to: e.target.value })} />
        </span>
      ) : (
        <span className="text-xs text-muted-foreground tabular-nums">{periodLabel(filters.from, filters.to)}</span>
      )}

      <span className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden />
      {chips.map((c) => (
        <span key={c.key} className="inline-flex max-w-[16rem] items-center gap-1 rounded-full border border-primary/30 bg-brand-soft py-0.5 pr-1 pl-2.5 text-xs font-medium text-primary">
          <span className="truncate">{c.label}</span>
          <button type="button" className="grid size-5 place-items-center rounded-full hover:bg-primary/15" aria-label={`Remove ${c.label}`} onClick={() => set(c.clear)}>
            <X className="size-3.5" aria-hidden />
          </button>
        </span>
      ))}
      <Button variant="outline" size="sm" className="h-9" onClick={() => setOpen(true)}>
        <SlidersHorizontal aria-hidden /> Filters
        {chips.length > 0 && <span className="grid size-5 place-items-center rounded-full bg-primary text-[11px] text-primary-foreground">{chips.length}</span>}
      </Button>
      {(chips.length > 0 || filters.preset !== "this_month") && (
        <button type="button" className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline" onClick={clear}>
          Clear all
        </button>
      )}

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b border-border px-6 py-4">
            <SheetTitle>Filter the dashboard</SheetTitle>
            <SheetDescription>Money, trips, fuel and vehicle figures follow these filters. Live fleet status always shows the whole fleet.</SheetDescription>
          </SheetHeader>
          <div className="grid content-start gap-4 overflow-y-auto px-6 py-5">
            <Field label="Vehicle">
              {(id) => <SearchSelect id={id} value={filters.vehicleId} onChange={(v) => set({ vehicleId: v })} options={vehicles.data ?? []} loading={vehicles.isLoading} placeholder="All vehicles" clearable />}
            </Field>
            <Field label="Driver">
              {(id) => <SearchSelect id={id} value={filters.driverId} onChange={(v) => set({ driverId: v })} options={drivers.data ?? []} loading={drivers.isLoading} placeholder="All drivers" clearable />}
            </Field>
            <Field label="Route">
              {(id) => (
                <SearchSelect id={id} value={filters.route} onChange={(v) => set({ route: v })} options={routes.map((r) => ({ value: r, label: r }))} placeholder="All routes" emptyText="No trips in this period" clearable />
              )}
            </Field>
            <Field label="Expense category" hint="Narrows the expense figures; revenue is unchanged.">
              {(id) => (
                <NativeSelect id={id} value={filters.category} onChange={(e) => set({ category: e.target.value })}>
                  <option value="">All categories</option>
                  {categories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          </div>
          <div className={cn("mt-auto flex justify-between gap-2 border-t border-border px-6 py-3")}>
            <Button variant="ghost" onClick={clear}>
              Clear all
            </Button>
            <Button onClick={() => setOpen(false)}>Done</Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
