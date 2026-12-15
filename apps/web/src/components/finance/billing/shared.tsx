"use client";

import { useQuery } from "@tanstack/react-query";
import type { Page } from "@vms/contracts";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";

/** An invoice raised or cancelled changes which trips are billed. */
export const INVOICE_VIEWS = ["trips", "trip"] as const;

/** Lines per invoice (the API limit). */
export const MAX_LINES = 200;

export type Party = { id: string; name: string; gstin?: string | null };

export function useParties(kind: "customers" | "suppliers") {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, kind, "options"], queryFn: async () => (await api<Page<Party>>(`/${kind}`, { query: { limit: 200 } })).items, staleTime: 5 * 60_000 });
}

export function Overdue({ days }: { days: number }) {
  if (days <= 0) return null;
  return <span className="text-xs font-medium text-status-critical"> · {days} days overdue</span>;
}

export function fieldErrors(err: unknown): Record<string, string> {
  return (err as { fieldErrors?: () => Record<string, string> }).fieldErrors?.() ?? {};
}

// ── invoices ──
