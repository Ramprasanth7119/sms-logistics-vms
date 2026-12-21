"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { CLIENT_PAYMENT_LABELS, CLIENT_PAYMENT_STATUSES, type ClientPaymentStatus, type ClientTripsPage, TRIP_STATUS_LABELS, TRIP_STATUSES } from "@vms/contracts";
import { Download, Route, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { NativeSelect, TextInput } from "@/components/common/field";
import { DataTable, EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { Button } from "@/components/ui/button";
import { api, downloadFile, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatDate, formatDateTime } from "@/lib/format";
import { useSearchTerm } from "@/lib/use-debounced";

const SELECT = "w-44 rounded-full";
const PAYMENT_TONE: Record<ClientPaymentStatus, string> = { unbilled: "text-ink-3", billed: "text-foreground", paid: "text-foreground font-medium" };

/** A client login's one page: its own trips, their status and payment status. No amounts. */
export default function MyTripsPage() {
  const tenant = useTenantKey();
  const { term, inputProps } = useSearchTerm();
  const [status, setStatus] = useState("");
  const [payment, setPayment] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const filters = { status: status || undefined, paymentStatus: payment || undefined, from: from || undefined, to: to || undefined, search: term || undefined };

  const q = useInfiniteQuery({
    queryKey: [tenant, "client-trips", filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api<ClientTripsPage>("/client/trips", { query: { ...filters, cursor: pageParam, limit: 50 }, signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="My trips"
        description="Where your loads are and whether they are billed or paid."
        actions={
          <Button
            variant="outline"
            onClick={() => downloadFile("/client/trips/export", filters, "my-trips.xlsx").catch((e) => toast.error(errorMessage(e)))}
          >
            <Download aria-hidden /> Excel
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-[1.125rem] -translate-y-1/2 text-ink-3" aria-hidden />
          <TextInput aria-label="Search by trip no" placeholder="Trip no" className="rounded-full border-transparent bg-surface-warm pl-11" {...inputProps} />
        </div>
        <NativeSelect aria-label="Trip status" className={SELECT} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {TRIP_STATUSES.map((s) => (
            <option key={s} value={s}>
              {TRIP_STATUS_LABELS[s]}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label="Payment status" className={SELECT} value={payment} onChange={(e) => setPayment(e.target.value)}>
          <option value="">All payments</option>
          {CLIENT_PAYMENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {CLIENT_PAYMENT_LABELS[s]}
            </option>
          ))}
        </NativeSelect>
        <TextInput type="date" aria-label="From date" className="w-auto rounded-full border-transparent bg-surface-warm" value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextInput type="date" aria-label="To date" className="w-auto rounded-full border-transparent bg-surface-warm" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <div className="vms-card overflow-hidden">
        {q.isError && !q.data ? (
          <QueryError query={q} what="Trips" card={false} />
        ) : q.isPending ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState icon={Route} title="No trips" text="No trips match these filters yet." />
        ) : (
          <DataTable
            head={
              <>
                {["Trip no", "Date", "Vehicle", "From", "To", "Status", "Reached", "Payment"].map((h) => (
                  <th key={h} className="px-4 py-3 font-medium">
                    {h}
                  </th>
                ))}
              </>
            }
          >
            {items.map((t) => (
              <tr key={t.id}>
                <td className="px-4 py-3 font-medium">
                  {t.tripNo}
                  {t.customerName && <span className="block text-xs font-normal text-ink-3">{t.customerName}</span>}
                </td>
                <td className="px-4 py-3">{formatDate(t.date.slice(0, 10))}</td>
                <td className="px-4 py-3">{t.vehicleNo ?? "—"}</td>
                <td className="px-4 py-3">{t.from ?? "—"}</td>
                <td className="px-4 py-3">{t.to ?? "—"}</td>
                <td className="px-4 py-3">{TRIP_STATUS_LABELS[t.status]}</td>
                <td className="px-4 py-3">{t.reachedAt ? formatDateTime(t.reachedAt) : "—"}</td>
                <td className={`px-4 py-3 ${PAYMENT_TONE[t.paymentStatus]}`}>
                  {CLIENT_PAYMENT_LABELS[t.paymentStatus]}
                  {t.paymentDueDate && <span className="block text-xs font-normal text-ink-3">Due {formatDate(t.paymentDueDate)}</span>}
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </div>
      {q.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
