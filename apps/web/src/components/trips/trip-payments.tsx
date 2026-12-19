"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type Page, type TripListItem, type TripPaymentFilter, type TripPaymentSummary, type TripPaymentTotal, UNBILLED_REASON_LABELS } from "@vms/contracts";
import { Loader2, ReceiptIndianRupee } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, Skeleton } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { ClientChoiceSelect } from "@/components/trips/client-choice";
import { PaymentPill } from "@/components/trips/trip-finance";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatDate, formatMoney } from "@/lib/format";
import { choiceFilter } from "@/lib/sheet/client-choice";
import { useDebounced } from "@/lib/use-debounced";
import { cn } from "@/lib/utils";

const TILES: { key: TripPaymentFilter; label: string }[] = [
  { key: "unbilled", label: "Unbilled" },
  { key: "billed", label: "Billed, payment due" },
  { key: "overdue", label: "Overdue (part of billed)" },
  { key: "paid", label: "Paid" },
];

export function useTripPayments(filter: ReturnType<typeof choiceFilter> = {}) {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, "trips", "payments", filter], queryFn: () => api<TripPaymentSummary>("/trips/payments", { query: filter }), placeholderData: keepPreviousData });
}

function Total({ t }: { t: TripPaymentTotal | undefined }) {
  if (!t) return <>—</>;
  return (
    <>
      {formatMoney(t.amount)}
      <span className="mt-2 block whitespace-normal text-[13px] leading-snug tracking-normal opacity-80">
        {t.trips} {t.trips === 1 ? "trip" : "trips"}
        {t.withoutFreight > 0 && ` · ${t.withoutFreight} without freight`}
      </span>
    </>
  );
}

/** The four totals. On the dashboard each tile opens the list; on the list it filters. */
export function TripPaymentTotals({ filter, value, onPick }: { filter?: ReturnType<typeof choiceFilter>; value?: TripPaymentFilter; onPick?: (v: TripPaymentFilter) => void }) {
  const router = useRouter();
  const q = useTripPayments(filter);
  if (q.isError && !q.data) return <QueryError query={q} what="Trip payments" />;
  return (
    <SummaryStrip
      items={TILES.map(({ key, label }) => ({
        label,
        value: <Total t={q.data?.[key]} />,
        active: value === key,
        onClick: () => (onPick ? onPick(key) : router.push(`/trips?view=payments&payment=${key}`)),
      }))}
    />
  );
}

const COLS = "lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)_minmax(0,0.8fr)_minmax(0,1.2fr)_minmax(0,1.1fr)]";

/** Completed trips by payment status, for admin (Trips, Payments) and finance (Billing & payments). */
export function TripPayments({ initial = "billed" }: { initial?: TripPaymentFilter }) {
  const tenant = useTenantKey();
  const [payment, setPayment] = useState<TripPaymentFilter>(initial);
  const [client, setClient] = useState("");
  const [search, setSearch] = useState("");
  const filter = choiceFilter(client);
  const query = { view: "history", payment, search: useDebounced(search.trim()), ...filter };
  const list = useInfiniteQuery({
    queryKey: [tenant, "trips", "list", query],
    queryFn: ({ pageParam, signal }) => api<Page<TripListItem>>("/trips", { query: { ...query, limit: 40, cursor: pageParam }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <TripPaymentTotals filter={filter} value={payment} onPick={setPayment} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <TextInput aria-label="Search trips" placeholder="Trip or LR number" value={search} onChange={(e) => setSearch(e.target.value)} className="rounded-full border-transparent bg-surface-warm sm:w-60" />
        <ClientChoiceSelect aria-label="Client" emptyLabel="All clients" value={client} onChange={setClient} className="w-44 rounded-full" />
        <div className="sm:ml-auto">
          <ExportExcelButton path="/trips/export" name={`trips-${payment}`} permission="trip.read" query={query} />
        </div>
      </div>
      {list.isError && !list.data ? (
        <QueryError query={list} what="Trips" />
      ) : list.isLoading ? (
        <Skeleton className="h-72 rounded-[24px]" />
      ) : items.length === 0 ? (
        <div className="vms-card">
          <EmptyState icon={ReceiptIndianRupee} title="No trips here" text={search || client ? "Try different filters." : "Finance sets the payment status on each completed trip."} />
        </div>
      ) : (
        <div className="vms-card p-2 sm:p-3">
          <div className={cn("hidden gap-4 px-4 py-2 text-xs font-medium text-ink-3 lg:grid", COLS)}>
            <span>Trip / LR</span>
            <span>Client and route</span>
            <span className="text-right">Freight</span>
            <span>Bill</span>
            <span>Payment</span>
          </div>
          <ul className="grid gap-1">
            {items.map((t) => (
              <li key={t.id}>
                <Link href={`/trips/view?id=${t.id}`} className={cn("grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl px-4 py-3 text-sm transition-colors hover:bg-surface-inset lg:items-center", COLS)}>
                  <span className="min-w-0">
                    <span className="block font-medium">{t.code}</span>
                    <span className="block break-words text-xs text-ink-3">{t.lrNumber ? `LR ${t.lrNumber}` : "No LR number"}</span>
                  </span>
                  <span className="min-w-0 max-lg:order-last max-lg:col-span-2">
                    <span className="block break-words">{t.customer?.name ?? (t.thirdParty ? "3PL (external)" : "No client")}</span>
                    <span className="block break-words text-xs text-ink-3">
                      {t.origin.short} → {t.destination.short}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">{t.incomeAmount === null ? <span className="text-ink-3">No freight</span> : formatMoney(t.incomeAmount)}</span>
                  <Bill t={t} />
                  <span className="justify-self-start max-lg:justify-self-end">
                    <PaymentPill billing={t.billing} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {list.hasNextPage && (
            <div className="flex justify-center py-3">
              <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                {list.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />} Show more
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Bill({ t }: { t: TripListItem }) {
  const b = t.billing;
  if (!b || b.status === "unbilled") return <span className="min-w-0 break-words text-ink-3">{b?.unbilledReason ? (b.unbilledReason === "other" && b.unbilledNote ? b.unbilledNote : UNBILLED_REASON_LABELS[b.unbilledReason]) : "No reason entered"}</span>;
  return (
    <span className="min-w-0">
      <span className="block break-words">{b.invoiceNumber}</span>
      <span className="block text-xs text-ink-3">{b.status === "paid" ? `Paid ${formatDate(b.paidDate)}` : `Due ${formatDate(b.dueDate)}`}</span>
    </span>
  );
}
