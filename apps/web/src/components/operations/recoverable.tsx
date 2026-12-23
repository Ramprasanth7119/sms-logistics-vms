"use client";

import { useQuery } from "@tanstack/react-query";
import type { RecoverableReport } from "@vms/contracts";
import Link from "next/link";
import { Banknote } from "lucide-react";
import { EmptyState, Skeleton } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatMoney, formatPhone } from "@/lib/format";

/**
 * Money still with drivers after their advances were not fully accounted for. It is recovered from
 * the next advance, from cash returned, or from pay at month-end; only an admin can write it off.
 */
export function RecoverableTab() {
  const tenant = useTenantKey();
  const q = useQuery({ queryKey: [tenant, "advances", "recoverable"], queryFn: () => api<RecoverableReport>("/advances/recoverable") });
  if (q.isLoading) return <Skeleton className="h-40" />;
  if (q.isError) return <QueryError query={q} what="the recoverable list" />;
  const r = q.data!;
  return (
    <div className="grid gap-3" data-testid="recoverable-list">
      <p className="text-sm text-muted-foreground">
        Advances given to drivers that were not fully accounted for. Each amount is taken from the driver&apos;s next advance, or recorded when the driver returns it. If a driver leaves, settle it before deactivating.
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span>
          To recover: <span className="num font-semibold">{formatMoney(r.total)}</span>
        </span>
        {Number(r.writtenOff.amount) > 0 && (
          <span className="text-status-critical" data-testid="recoverable-loss">
            Written off as loss: <span className="num font-semibold">{formatMoney(r.writtenOff.amount)}</span> ({r.writtenOff.count})
          </span>
        )}
      </div>
      {r.items.length === 0 ? (
        <EmptyState icon={Banknote} title="Nothing to recover" text="Every driver's advances are accounted for." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead className="text-left text-[0.8125rem] text-ink-3">
              <tr>
                <th className="p-2.5">Driver</th>
                <th className="p-2.5 text-right">Trips</th>
                <th className="p-2.5 text-right">Amount</th>
                <th className="p-2.5 text-right">Age</th>
              </tr>
            </thead>
            <tbody>
              {r.items.map((d) => (
                <tr key={d.driverId} className="border-t border-border">
                  <td className="p-2.5">
                    <Link href={`/drivers?id=${d.driverId}`} className="font-medium hover:underline">
                      {d.name}
                    </Link>
                    {d.phone && <span className="ml-2 text-xs text-muted-foreground">{formatPhone(d.phone)}</span>}
                    {!d.active && <span className="ml-2 text-xs font-medium text-status-critical">Inactive: settle before the driver leaves</span>}
                  </td>
                  <td className="num p-2.5 text-right">{d.trips}</td>
                  <td className="num p-2.5 text-right font-semibold">{formatMoney(d.amount)}</td>
                  <td className="num p-2.5 text-right">{d.ageDays} d</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
