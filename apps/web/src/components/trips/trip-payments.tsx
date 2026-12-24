"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type Page, type TripListItem, type TripPaymentFilter, type TripPaymentSummary, type TripPaymentTotal, UNBILLED_REASON_LABELS } from "@vms/contracts";
import { AlertTriangle, BadgeCheck, CircleDollarSign, FileClock, Loader2, type LucideIcon, ReceiptIndianRupee, ReceiptText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { TextInput } from "@/components/common/field";
import { type KpiTone, SummaryStrip } from "@/components/common/kpi";
import { EmptyState, Skeleton } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { ClientChoiceSelect } from "@/components/trips/client-choice";
import { AskFinance, OpenPaymentQuestions, PaymentQuestionFromUrl, useCanAskFinance, useSeesPaymentQuestions } from "@/components/trips/payment-questions";
import { PaymentPill, paymentHint } from "@/components/trips/trip-finance";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatDate, formatMoney } from "@/lib/format";
import { choiceFilter } from "@/lib/sheet/client-choice";
import { useDebounced } from "@/lib/use-debounced";
import { cn } from "@/lib/utils";

/** `within`: the tile's amount is already counted in another tile. */
const TILES: { key: TripPaymentFilter; label: string; within?: string; icon: LucideIcon; tone: KpiTone }[] = [
  { key: "unbilled", label: "Unbilled", icon: FileClock, tone: "brand" },
  { key: "billed", label: "Billed, payment due", icon: ReceiptText, tone: "info" },
  { key: "part_paid", label: "Partially billed", within: "part of billed", icon: CircleDollarSign, tone: "info" },
  { key: "overdue", label: "Overdue", within: "part of billed", icon: AlertTriangle, tone: "bad" },
  { key: "paid", label: "Paid", icon: BadgeCheck, tone: "good" },
];

export function useTripPayments(filter: ReturnType<typeof choiceFilter> = {}) {
  const tenant = useTenantKey();
  return useQuery({ queryKey: [tenant, "trips", "payments", filter], queryFn: () => api<TripPaymentSummary>("/trips/payments", { query: filter }), placeholderData: keepPreviousData });
}

function Total({ t, within }: { t: TripPaymentTotal | undefined; within?: string }) {
  if (!t) return <>—</>;
  return (
    <>
      {formatMoney(t.amount)}
      <span className="mt-2.5 block whitespace-normal text-balance text-[clamp(0.8125rem,5.6cqi,1.25rem)] leading-snug font-normal tracking-normal opacity-85">
        {t.trips} {t.trips === 1 ? "trip" : "trips"}
        {within && `\u00a0· ${within}`}
        {t.withoutFreight > 0 && `\u00a0· ${t.withoutFreight} without freight`}
        {Number(t.received) > 0 && t.received !== t.amount && `\u00a0· ${formatMoney(t.received)} received`}
      </span>
    </>
  );
}

/** The four totals. On the dashboard each tile opens the sidebar; on the list it filters. */
export function TripPaymentTotals({ filter, value, onPick, demo }: { filter?: ReturnType<typeof choiceFilter>; value?: TripPaymentFilter; onPick?: (v: TripPaymentFilter) => void; demo?: TripPaymentSummary }) {
  const [open, setOpen] = useState<TripPaymentFilter | null>(null);
  const q = useTripPayments(filter);
  // Sample totals (the dashboard's demo switch) show the figures only: the tiles open no real trips.
  if (demo) return <SummaryStrip items={TILES.map(({ key, label, within, icon, tone }) => ({ label, icon, tone, value: <Total t={demo[key]} within={within} /> }))} />;
  if (q.isError && !q.data) return <QueryError query={q} what="Trip payments" />;
  return (
    <>
      <SummaryStrip
        items={TILES.map(({ key, label, within, icon, tone }) => ({
          label,
          icon,
          tone,
          value: <Total t={q.data?.[key]} within={within} />,
          active: value === key,
          onClick: () => (onPick ?? setOpen)(key),
        }))}
      />
      <TripPaymentSheet payment={open} onClose={() => setOpen(null)} />
    </>
  );
}

/** The completed trips of one payment status, 40 at a time. */
function usePaymentTrips(query: ReturnType<typeof choiceFilter> & { view: string; payment: TripPaymentFilter; search?: string }, enabled = true) {
  const tenant = useTenantKey();
  return useInfiniteQuery({
    queryKey: [tenant, "trips", "list", query],
    queryFn: ({ pageParam, signal }) => api<Page<TripListItem>>("/trips", { query: { ...query, limit: 40, cursor: pageParam }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled,
  });
}

const SHEET_TITLES: Record<TripPaymentFilter, string> = { unbilled: "Unbilled trips", billed: "Billed, payment due", part_paid: "Partially billed trips", overdue: "Overdue payments", paid: "Paid trips" };

/** A short look at one payment status without leaving the page. A trip opens its own page. */
export function TripPaymentSheet({ payment, onClose }: { payment: TripPaymentFilter | null; onClose: () => void }) {
  // Keep the last status while the sheet slides out, so its content does not jump.
  const [shown, setShown] = useState<TripPaymentFilter>(payment ?? "billed");
  if (payment && payment !== shown) setShown(payment);
  return (
    <Sheet open={payment !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex flex-col gap-0 p-0 data-[side=right]:w-[92vw] sm:max-w-md">
        <PaymentSheetBody key={shown} payment={shown} open={payment !== null} />
      </SheetContent>
    </Sheet>
  );
}

function PaymentSheetBody({ payment, open }: { payment: TripPaymentFilter; open: boolean }) {
  const [client, setClient] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const sees = useSeesPaymentQuestions();
  const canAsk = useCanAskFinance() && payment !== "paid";
  const filter = choiceFilter(client);
  const total = useTripPayments(filter).data?.[payment];
  const list = usePaymentTrips({ view: "history", payment, ...filter }, open);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <SheetHeader>
        <SheetTitle>{SHEET_TITLES[payment]}</SheetTitle>
        <SheetDescription>{total ? `${formatMoney(total.amount)} · ${total.trips} ${total.trips === 1 ? "trip" : "trips"}` : "Loading"}</SheetDescription>
      </SheetHeader>
      <div className="px-6 pb-3">
        <ClientChoiceSelect aria-label="Client" emptyLabel="All clients" value={client} onChange={(v) => (setClient(v), setPicked([]))} className="w-full rounded-full" />
        {canAsk && items.length > 0 && <p className="mt-3 text-[0.8125rem] text-ink-3">Tick trips to ask finance why they are pending.</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {list.isError && !list.data ? (
          <QueryError query={list} what="Trips" card={false} />
        ) : !list.data ? (
          <Skeleton className="mx-3 h-60 rounded-xl" />
        ) : items.length === 0 ? (
          <EmptyState icon={ReceiptIndianRupee} title={payment === "overdue" ? "Nothing is overdue" : "No trips here"} text={client ? "Try another client." : payment === "overdue" ? "A billed trip shows here once its due date has passed." : "Finance sets the payment status on each completed trip."} />
        ) : (
          <ul className="grid gap-1">
            {items.map((t) => (
              <li key={t.id} className="flex items-start">
                {canAsk && (
                  <Checkbox
                    aria-label={t.paymentQuestion?.status === "open" ? `${t.code}: finance is already asked` : `Choose ${t.code}`}
                    title={t.paymentQuestion?.status === "open" ? "Finance is already asked about this trip" : undefined}
                    className="mt-3.5 ml-3 shrink-0"
                    disabled={t.paymentQuestion?.status === "open"}
                    checked={picked.includes(t.id)}
                    onCheckedChange={(on) => setPicked((p) => (on ? [...p, t.id] : p.filter((x) => x !== t.id)))}
                  />
                )}
                <Link href={`/trips/view?id=${t.id}`} className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 rounded-2xl px-3 py-3 text-sm transition-colors hover:bg-surface-inset">
                  <span className="font-medium">{t.code}</span>
                  <span className="text-right font-medium tabular-nums">{t.incomeAmount === null ? <span className="font-normal text-ink-3">No freight</span> : formatMoney(t.incomeAmount)}</span>
                  <span className="min-w-0 break-words text-[0.8125rem] text-ink-3">{t.customer?.name ?? (t.thirdParty ? "3PL (external)" : "No client")}</span>
                  <span className="text-right text-[0.8125rem] text-ink-3">{paymentNote(t)}</span>
                  {sees && t.paymentQuestion && <span className="col-span-2 break-words text-[0.8125rem]">{t.paymentQuestion.status === "open" ? "Asked finance, waiting for a reply" : `Finance: ${t.paymentQuestion.reply}`}</span>}
                </Link>
              </li>
            ))}
            {list.hasNextPage && (
              <li className="flex justify-center py-2">
                <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                  {list.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />} Show more
                </Button>
              </li>
            )}
          </ul>
        )}
      </div>
      <div className="border-t border-border px-6 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {canAsk && picked.length > 0 ? (
          <AskFinance tripIds={picked} onDone={() => setPicked([])} />
        ) : (
          <Link href={`/trips?view=payments&payment=${payment}`} className="text-sm font-medium underline underline-offset-4">
            Open the full list
          </Link>
        )}
      </div>
    </>
  );
}

/** Why it waits, in a few words: the unbilled reason, the due date or the paid date. */
function paymentNote({ billing: b }: TripListItem): string {
  if (!b || b.status === "unbilled") return unbilledReason(b);
  if (b.status === "paid") return `Paid ${formatDate(b.paidDate)}`;
  const got = b.status === "part_paid" && b.receivedAmount ? `${formatMoney(b.receivedAmount)} received · ` : "";
  if (b.daysLeft !== null && b.daysLeft < 0) return `${got}${-b.daysLeft} ${b.daysLeft === -1 ? "day" : "days"} overdue`;
  return `${got}Due ${formatDate(b.dueDate)}`;
}

function unbilledReason(b: TripListItem["billing"]): string {
  if (!b?.unbilledReason) return "No reason entered";
  return b.unbilledReason === "other" && b.unbilledNote ? b.unbilledNote : UNBILLED_REASON_LABELS[b.unbilledReason];
}

const COLS = "lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)_minmax(0,0.8fr)_minmax(0,1.2fr)_minmax(0,1.1fr)]";

/** Completed trips by payment status, for admin (Trips, Payments) and finance (Billing & payments). */
export function TripPayments({ initial = "billed" }: { initial?: TripPaymentFilter }) {
  const [payment, setPayment] = useState<TripPaymentFilter>(initial);
  const [client, setClient] = useState("");
  const [search, setSearch] = useState("");
  const filter = choiceFilter(client);
  const query = { view: "history", payment, search: useDebounced(search.trim()), ...filter };
  const list = usePaymentTrips(query);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink-3">Client</span>
        <ClientChoiceSelect aria-label="Client" emptyLabel="All clients" value={client} onChange={setClient} className="w-52 rounded-full" />
      </div>
      <TripPaymentTotals filter={filter} value={payment} onPick={setPayment} />
      <OpenPaymentQuestions />
      <PaymentQuestionFromUrl />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <TextInput aria-label="Search trips" placeholder="Trip or LR number" value={search} onChange={(e) => setSearch(e.target.value)} className="rounded-full border-transparent bg-surface-warm sm:w-60" />
        <div className="sm:ml-auto">
          <ExportExcelButton path="/trips/export" name={`trips-${payment}`} permission="trip.read" query={query} />
        </div>
      </div>
      {list.isError && !list.data ? (
        <QueryError query={list} what="Trips" />
      ) : list.isLoading ? (
        <Skeleton className="h-72 rounded-xl" />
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
  if (!b || b.status === "unbilled") return <span className="min-w-0 break-words text-ink-3">{unbilledReason(b)}</span>;
  return (
    <span className="min-w-0">
      <span className="block break-words">{b.invoiceNumber}</span>
      <span className="block text-xs text-ink-3">{b.status === "paid" ? `Paid ${formatDate(b.paidDate)}` : `Due ${formatDate(b.dueDate)}`}</span>
      {b.status === "part_paid" && <span className="block text-xs text-ink-3">{paymentHint(b)}</span>}
    </span>
  );
}
