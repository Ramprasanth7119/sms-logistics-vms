"use client";

import { pickClients, pickExternal } from "@/lib/clients";
import { keepPreviousData, type QueryClient, useQuery } from "@tanstack/react-query";
import type { BranchItem, DeskVehicleItem, DriverListItem, Page, TripListItem, VehicleListItem, VendorSummary } from "@vms/contracts";
import { useMemo, useState } from "react";
import { api, errorMessage } from "./client";
import { useCan, useSession } from "@/lib/auth/session";
import { busyByTrip } from "@/lib/busy-trips";
import { useDebounced } from "@/lib/use-debounced";

/** Query keys are scoped by tenant so switching organization never shows stale data. */
export function useTenantKey(): string {
  return useSession((s) => s.me?.tenant?.id ?? "none");
}

/** True for a Trip Desk login: no amounts, no 3PL, no truck owners, trucks from /desk/vehicles. */
export function useIsDesk(): boolean {
  return useSession((s) => s.me?.membership?.scopeType === "desk");
}

/** The trucks a Trip Desk may put on a trip (any truck of the company), with whether each is busy. */
export function useDeskVehicles(tripId: string | null, enabled = true) {
  const tenant = useTenantKey();
  return useQuery({
    queryKey: [tenant, "desk", "vehicles", tripId],
    queryFn: () => api<DeskVehicleItem[]>("/desk/vehicles", { query: tripId ? { tripId } : {} }),
    enabled,
    staleTime: 15_000,
  });
}

/** Trucks and drivers held by another trip (id to trip code), so a picker can say so before saving. */
export function useBusyTrips(tripId: string, enabled = true) {
  const tenant = useTenantKey();
  const { data } = useQuery({
    queryKey: [tenant, "trips", "list", "busy"],
    queryFn: async () => {
      const [active, assigned] = await Promise.all([
        api<Page<TripListItem>>("/trips", { query: { view: "active", limit: 200 } }),
        api<Page<TripListItem>>("/trips", { query: { view: "upcoming", status: "assigned", limit: 200 } }),
      ]);
      return [...active.items, ...assigned.items];
    },
    enabled,
    staleTime: 15_000,
  });
  return useMemo(() => busyByTrip(data ?? [], tripId), [data, tripId]);
}

/** All vendors the caller can see (for filters and pickers). */
export function useVendorOptions() {
  const tenant = useTenantKey();
  const can = useCan();
  return useQuery({
    queryKey: [tenant, "vendors", "options"],
    queryFn: async () => (await api<Page<VendorSummary>>("/vendors", { query: { limit: 200 } })).items,
    enabled: can("vendor.read"),
    staleTime: 5 * 60_000,
  });
}

type CustomerOption = { id: string; name: string; code: string };

function useCustomerOptions<T>(select: (all: CustomerOption[]) => T, enabled: boolean, deskSelect: (own: CustomerOption[]) => T) {
  const tenant = useTenantKey();
  const can = useCan();
  const desk = useSession((s) => s.me?.membership?.scopeType === "desk");
  const deskClients = useSession((s) => s.me?.membership?.customers);
  // A Trip Desk may not list customers: its dropdowns hold its own clients, which the profile carries.
  const own = useQuery({
    queryKey: [tenant, "customers", "own"],
    queryFn: async () => (deskClients ?? []).map((c) => ({ id: c.id, name: c.name, code: c.name })),
    select: deskSelect,
    enabled: desk && enabled,
    staleTime: 60_000,
  });
  const all = useQuery({
    queryKey: [tenant, "customers", "options"],
    queryFn: async () => (await api<Page<CustomerOption>>("/customers", { query: { limit: 200 } })).items,
    select,
    enabled: enabled && !desk && can("customer.read"),
    staleTime: 5 * 60_000,
  });
  return desk ? own : all;
}

/** The clients for a client dropdown (MRF, Apollo, Apollo DC), from the shared customers list. */
// A Trip Desk lists exactly its own clients, under their own names.
export const useClientOptions = (enabled = true) => useCustomerOptions(pickClients, enabled, (own) => own.map((c) => ({ id: c.id, label: c.name })));

/** Every other customer: the 3PL (external) ones. */
export const useExternalOptions = (enabled = true) => useCustomerOptions(pickExternal, enabled, () => []);

export function useBranches() {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, "branches"], queryFn: () => api<BranchItem[]>("/branches"), staleTime: 5 * 60_000 });
}

/** A picker loads this many; past it the picker searches the server as the user types. */
export const OPTIONS_LIMIT = 200;

/**
 * Options for a vehicle or driver picker: the first OPTIONS_LIMIT matching `filter`, or those
 * matching what the user types (`setSearch`, sent 300 ms after typing stops). `truncated` says
 * more exist than are listed. `selectedId`, when not among them, is fetched so its label shows.
 */
type Family = "vehicles" | "drivers";
type Filter = Record<string, string | null | undefined>;
const clean = (filter: Filter) => Object.fromEntries(Object.entries(filter).filter(([, v]) => v)) as Record<string, string>;
const optionsQuery = <T,>(tenant: string, family: Family, filter: Filter, term: string) => {
  const query = clean(filter);
  return {
    queryKey: [tenant, family, "options", query, term],
    queryFn: ({ signal }: { signal: AbortSignal }) => api<Page<T>>(`/${family}`, { query: { ...query, ...(term ? { search: term } : {}), limit: OPTIONS_LIMIT }, signal }),
    staleTime: 60_000,
  };
};

/** Load a picker's first options in the background, so a form opens ready. */
export function prefetchOptions(qc: QueryClient, tenant: string, family: Family, filter: Filter): void {
  void qc.prefetchQuery(optionsQuery(tenant, family, filter, ""));
}

function useOptions<T extends { id: string }>(family: Family, filter: Filter, selectedId: string | null | undefined, enabled: boolean) {
  const tenant = useTenantKey();
  const [search, setSearch] = useState("");
  const term = useDebounced(search.trim());
  const list = useQuery({ ...optionsQuery<T>(tenant, family, filter, term), enabled, placeholderData: keepPreviousData });
  const items = list.data?.items ?? [];
  const missing = !!selectedId && !!list.data && !items.some((i) => i.id === selectedId);
  const selected = useQuery({
    queryKey: [tenant, family, "options", "one", selectedId],
    queryFn: ({ signal }) => api<T>(`/${family}/${selectedId}`, { signal }),
    enabled: enabled && missing,
    staleTime: 60_000,
  });
  return {
    items: missing && selected.data ? [selected.data, ...items] : items,
    truncated: !!list.data?.nextCursor,
    /** For the picker's footnote. */
    footnote: list.isError ? `Could not load the list: ${errorMessage(list.error)}` : list.data?.nextCursor ? `Showing the first ${OPTIONS_LIMIT}; type to search` : undefined,
    isLoading: list.isLoading,
    isError: list.isError,
    error: list.error,
    search,
    setSearch,
  };
}

export function useVehicleOptions(filter: { vendorId?: string | null; lifecycle?: "active" } = {}, opts: { selectedId?: string | null; enabled?: boolean } = {}) {
  return useOptions<VehicleListItem>("vehicles", filter, opts.selectedId, opts.enabled ?? true);
}

export function useDriverOptions(filter: { vendorId?: string | null; status?: "active" } = {}, opts: { selectedId?: string | null; enabled?: boolean } = {}) {
  return useOptions<DriverListItem>("drivers", filter, opts.selectedId, opts.enabled ?? true);
}
