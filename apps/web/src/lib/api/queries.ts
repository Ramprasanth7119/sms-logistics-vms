"use client";

import { useQuery } from "@tanstack/react-query";
import type { BranchItem, Page, VendorSummary } from "@vms/contracts";
import { api } from "./client";
import { useCan, useSession } from "@/lib/auth/session";

/** Query keys are scoped by tenant so switching organization never shows stale data. */
export function useTenantKey(): string {
  return useSession((s) => s.me?.tenant?.id ?? "none");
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

export function useBranches() {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, "branches"], queryFn: () => api<BranchItem[]>("/branches"), staleTime: 5 * 60_000 });
}
