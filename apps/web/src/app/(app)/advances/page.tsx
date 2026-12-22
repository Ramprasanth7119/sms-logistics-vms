"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  ADVANCE_STATUSES,
  ADVANCE_TYPE_LABELS,
  ADVANCE_TYPES,
  type AdvanceItem,
  type AdvanceStatus,
  type AdvanceSummary,
  type AdvanceType,
  type Page,
} from "@vms/contracts";
import {
  BadgeCheck,
  CalendarCheck,
  Clock,
  HandCoins,
  Inbox,
  Plus,
  Search,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { FilterChips } from "@/components/common/status";
import { AdvanceDetailSheet, AdvanceStatePill } from "@/components/operations/advance-detail";
import {
  ADVANCE_STATUS,
  AdvanceLimitsSheet,
  AdvanceRequestSheet,
  usePrefetchAdvanceForm,
  CloseAdvanceDialog,
  PayAdvanceDialog,
  payeeName,
} from "@/components/operations/advance-ui";
import { MonthEndTab } from "@/components/operations/month-end";
import { RecoverableTab } from "@/components/operations/recoverable";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDate, formatMoney, formatPhone } from "@/lib/format";
import { usePersistentState } from "@/lib/persist";
import { useSearchTerm } from "@/lib/use-debounced";
import { TabPanel, UnderlineTabs } from "@/components/common/tabs";

/**
 * Driver advances (replaces the AppSheet "Advance" book). Operations raise requests; accounts work
 * through "To pay", pay from the company account and record the UTR; operations see it as paid.
 * After payment the advance stays outstanding until it is settled or the money comes back; opening
 * a row shows its balance, settlements and history.
 */

type StatusFilter = AdvanceStatus | "all" | "outstanding" | "review";

export default function AdvancesPage() {
  return (
    <Suspense>
      <AdvancesScreen />
    </Suspense>
  );
}

function AdvancesScreen() {
  const tenant = useTenantKey();
  const router = useRouter();
  const params = useSearchParams();
  // ?tab=month opens the driver month-end; &driver=<id> opens that driver's statement.
  const tab = params.get("tab") === "month" ? "month" : params.get("tab") === "recoverable" ? "recoverable" : "list";
  const statementFor = params.get("driver");
  const goTab = (t: "list" | "month" | "recoverable", driver?: string | null) =>
    router.replace(
      t === "list"
        ? "/advances"
        : t === "recoverable"
          ? "/advances?tab=recoverable"
          : `/advances?tab=month${driver ? `&driver=${driver}` : ""}`,
    );
  const can = useCan();
  const userId = useSession((s) => s.me?.user.id);
  const payer = can("advance.pay");
  const [status, setStatus] = usePersistentState<StatusFilter>(
    // "All" opens first, with the advances waiting for payment at the top.
    "advances.status.v2",
    "all",
  );
  const [type, setType] = usePersistentState<AdvanceType | "">(
    "advances.type",
    "",
  );
  const { value: search, term, inputProps: searchProps } = useSearchTerm();
  const [requesting, setRequesting] = useState(false);
  usePrefetchAdvanceForm(can("advance.request"));
  const [editingLimits, setEditingLimits] = useState(false);
  const [paying, setPaying] = useState<AdvanceItem | null>(null);
  // The advances report links here with ?advance=<id>: open that advance.
  const [opened, setOpened] = useState<string | null>(() => params.get("advance"));
  const [closing, setClosing] = useState<{
    advance: AdvanceItem;
    mode: "reject" | "cancel";
  } | null>(null);

  const summary = useQuery({
    queryKey: [tenant, "advances", "summary"],
    queryFn: () => api<AdvanceSummary>("/advances/summary"),
    refetchInterval: 60_000,
  });
  const filterQuery: Record<string, string> = {
    ...(status === "outstanding" ? { balance: "outstanding" } : status === "review" ? { review: "true" } : status !== "all" ? { status } : {}),
    ...(type ? { type } : {}),
    ...(term ? { search: term } : {}),
  };
  const list = useInfiniteQuery({
    queryKey: [tenant, "advances", "list", status, type, term],
    queryFn: ({ pageParam, signal }) =>
      api<Page<AdvanceItem>>("/advances", {
        query: {
          limit: 50,
          ...filterQuery,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        signal,
      }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Only the first page polls: with more loaded, a refresh would download them all again (the
    // summary keeps polling and the list offers a refresh when it changes).
    refetchInterval: (q) => ((q.state.data?.pages.length ?? 1) <= 1 ? 60_000 : false),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  // Accounts open on "To pay" when something waits for payment (once, and not when a link says what to show).
  const openedOnToPay = useRef(false);
  const waiting = summary.data?.requested.count;
  const linked = !!params.get("advance") || !!params.get("status");
  useEffect(() => {
    if (openedOnToPay.current || waiting === undefined) return;
    openedOnToPay.current = true;
    if (payer && waiting > 0 && !linked) setStatus("requested");
  }, [waiting, payer, linked, setStatus]);
  const s = summary.data;
  // The summary as it was when the list last loaded: a change means new or changed advances.
  const summaryNow = JSON.stringify(summary.data ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- captured on each list load only
  const summaryAtList = useMemo(() => summaryNow, [list.dataUpdatedAt]);
  const listBehind = (list.data?.pages.length ?? 0) > 1 && summary.isSuccess && summaryNow !== summaryAtList;

  const actions = (a: AdvanceItem) =>
    a.status === "requested" ? (
      <div className="flex justify-end gap-1.5">
        {payer && (
          <Button size="sm" onClick={() => setPaying(a)}>
            Pay
          </Button>
        )}
        {payer ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setClosing({ advance: a, mode: "reject" })}
          >
            Reject
          </Button>
        ) : (
          can("advance.request") &&
          a.requestedBy === userId && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setClosing({ advance: a, mode: "cancel" })}
            >
              Cancel
            </Button>
          )
        )}
      </div>
    ) : null;

  const outcome = (a: AdvanceItem) =>
    a.status === "paid" ? (
      <span className="text-xs text-muted-foreground">
        {a.paymentReference} · {formatDate(a.paidOn)}
      </span>
    ) : a.status === "rejected" ? (
      <span className="text-xs text-status-critical">{a.rejectReason}</span>
    ) : null;

  return (
    <>
      <PageHeader
        title="Driver advances"
        description={
          payer
            ? "Requests from operations waiting for payment, and everything paid."
            : "Request advances for drivers and see when accounts have paid them."
        }
        actions={
          <>
            <ExportExcelButton path="/advances/export" name="advances" permission="advance.read" query={filterQuery} />
            {can("tenant.settings.update") && (
              <Button variant="outline" onClick={() => setEditingLimits(true)}>
                <SlidersHorizontal aria-hidden /> Limits
              </Button>
            )}
            {can("advance.request") && (
              <Button onClick={() => setRequesting(true)}>
                <Plus aria-hidden /> Request advance
              </Button>
            )}
          </>
        }
      />

      <UnderlineTabs
        variant="pill"
        label="Advances"
        panelId="advances-panel"
        scroll
        tabs={[
          { key: "list", label: "Advances" },
          { key: "month", label: "Driver month-end" },
          ...(can("advance.read") ? [{ key: "recoverable" as const, label: "Recoverable from drivers" }] : []),
        ]}
        value={tab}
        onChange={(key) => goTab(key)}
      />

      <TabPanel id="advances-panel" value={tab}>
{tab === "recoverable" ? (
        <RecoverableTab />
      ) : tab === "month" ? (
        <MonthEndTab
          driverId={statementFor}
          onOpenDriver={(id) => goTab("month", id)}
        />
      ) : (
        <>
          <SummaryStrip
            items={[
              { label: "Waiting for payment", count: s?.requested.count, amount: s?.requested.amount, go: "requested" as const, icon: Clock, tone: "warn" as const },
              { label: "Paid today", count: s?.paidToday.count, amount: s?.paidToday.amount, go: "paid" as const, icon: BadgeCheck, tone: "good" as const },
              { label: "Paid this month", count: s?.paidThisMonth.count, amount: s?.paidThisMonth.amount, go: "paid" as const, icon: CalendarCheck, tone: "good" as const },
              { label: "Outstanding with payees", count: s?.outstanding.count, amount: s?.outstanding.amount, go: "outstanding" as const, icon: Wallet, tone: "info" as const },
            ].map((t) => ({
              label: t.label,
              icon: t.icon,
              tone: t.tone,
              onClick: () => setStatus(t.go),
              value: s ? (
                <>
                  <span className="num">{t.count}</span>
                  <span className="num ml-2 text-base text-ink-3">{formatMoney(t.amount!)}</span>
                </>
              ) : (
                "—"
              ),
            }))}
          />

          {!!s?.toReview && status !== "review" && (
            <button
              type="button"
              onClick={() => setStatus("review")}
              className="vms-interactive mb-3 flex w-full items-center gap-3 rounded-xl border-l-4 border-status-warning bg-card px-4 py-3 text-left text-sm"
            >
              <Inbox className="size-[1.125rem] shrink-0 text-status-warning" aria-hidden />
              <span>
                <span className="font-medium">{s.toReview} to review</span> — settlements waiting for approval or questions from drivers.
              </span>
            </button>
          )}
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative sm:max-w-sm sm:flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-4 size-[1.125rem] -translate-y-1/2 text-ink-3"
                aria-hidden
              />
              <TextInput
                aria-label="Search advances"
                placeholder="Driver, phone, vehicle, UTR, code"
                className="rounded-full border-transparent bg-surface-warm pl-11"
                {...searchProps}
              />
            </div>
            <NativeSelect
              aria-label="Advance type"
              className="rounded-full sm:w-48"
              value={type}
              onChange={(e) => setType(e.target.value as AdvanceType | "")}
            >
              <option value="">All types</option>
              {ADVANCE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ADVANCE_TYPE_LABELS[t]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="-mx-3 mb-4 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0">
            <FilterChips
              scrollOnPhone
              label="Status"
              value={status}
              onChange={setStatus}
              options={[
                { value: "all" as StatusFilter, label: "All" },
                ...(payer
                  ? [
                      {
                        value: "requested" as StatusFilter,
                        label: "To pay",
                        count: s?.requested.count,
                      },
                    ]
                  : []),
                { value: "outstanding" as StatusFilter, label: "Outstanding", count: s?.outstanding.count },
                { value: "review" as StatusFilter, label: "To review", count: s?.toReview || undefined },
                ...ADVANCE_STATUSES.filter(
                  (x) => !(payer && x === "requested"),
                ).map((x) => ({
                  value: x as StatusFilter,
                  label:
                    x === "requested" ? "Waiting" : ADVANCE_STATUS[x].label,
                })),
              ]}
            />
          </div>

          {listBehind && (
            <div role="status" className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-card px-4 py-2.5 text-sm">
              New or changed advances.
              <Button size="sm" variant="outline" onClick={() => void list.refetch()} disabled={list.isFetching}>
                Refresh
              </Button>
            </div>
          )}
          {list.isError ? (
            <div className="vms-card">
              <EmptyState
                icon={HandCoins}
                title="Advances could not load"
                text={errorMessage(list.error)}
                action={
                  <Button onClick={() => void list.refetch()}>Try again</Button>
                }
              />
            </div>
          ) : list.isLoading ? (
            <Skeleton className="h-64 rounded-2xl" />
          ) : !items.length ? (
            <div className="vms-card">
              <EmptyState
                icon={HandCoins}
                title={
                  status === "requested"
                    ? "Nothing waiting for payment"
                    : status === "outstanding"
                      ? "Nothing outstanding"
                      : status === "review"
                        ? "Nothing to review"
                        : "No advances"
                }
                text={
                  search || type
                    ? "Nothing matches the search or type."
                    : status === "requested"
                      ? "New requests from operations appear here."
                      : status === "outstanding"
                        ? "Every paid advance that needs settlement is settled or returned."
                        : status === "review"
                          ? "Settlements from drivers and their questions appear here."
                          : "Requested and paid advances appear here."
                }
                action={
                  can("advance.request") && !search ? (
                    <Button
                      variant="outline"
                      onClick={() => setRequesting(true)}
                    >
                      Request advance
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <ul className="grid gap-2 md:hidden">
                {items.map((a) => (
                  <li key={a.id} className="vms-card rounded-xl p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <button type="button" className="text-left font-medium hover:underline" onClick={() => setOpened(a.id)}>
                          {payeeName(a)}
                        </button>
                        <p className="truncate text-xs text-muted-foreground">
                          {[
                            a.driver && formatPhone(a.driver.phone),
                            a.vehicle?.registrationNumber,
                            ADVANCE_TYPE_LABELS[a.type],
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-lg font-semibold num">
                          {formatMoney(a.amount)}
                        </p>
                        {a.balance?.tracked && Number(a.balance.outstanding) > 0 && Number(a.balance.outstanding) < Number(a.amount) && (
                          <p className="text-xs text-status-warning num">{formatMoney(a.balance.outstanding)} left</p>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <AdvanceStatePill a={a} />
                      <span className="text-xs text-muted-foreground">
                        {a.code} · {formatDate(a.requestDate)}
                      </span>
                    </div>
                    {outcome(a) && <div className="mt-1">{outcome(a)}</div>}
                    {a.narration && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {a.narration}
                      </p>
                    )}
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <Button size="sm" variant="outline" onClick={() => setOpened(a.id)}>
                        Open
                      </Button>
                      {actions(a)}
                    </div>
                  </li>
                ))}
              </ul>
              <div className="vms-card hidden overflow-hidden p-2 md:block">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className={TABLE_HEAD}>
                      <tr>
                        <th scope="col" className="h-10 px-4 font-medium">
                          Date · code
                        </th>
                        <th scope="col" className="h-10 px-3 font-medium">
                          Paid to
                        </th>
                        <th scope="col" className="h-10 px-3 font-medium">
                          Vehicle · trip
                        </th>
                        <th scope="col" className="h-10 px-3 font-medium">
                          Type
                        </th>
                        <th
                          scope="col"
                          className="h-10 px-3 text-right font-medium"
                        >
                          Amount
                        </th>
                        <th scope="col" className="h-10 px-3 font-medium">
                          Status
                        </th>
                        <th scope="col" className="h-10 px-4">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {items.map((a) => (
                        <tr key={a.id} className="align-top">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <p>{formatDate(a.requestDate)}</p>
                            <button type="button" className="text-[0.8125rem] text-ink-3 hover:text-foreground hover:underline" onClick={() => setOpened(a.id)}>
                              {a.code}
                            </button>
                          </td>
                          <td className="px-3 py-3">
                            <button type="button" className="text-left font-medium hover:underline" onClick={() => setOpened(a.id)}>
                              {payeeName(a)}
                            </button>
                            <p className="text-xs text-muted-foreground">
                              {a.driver
                                ? formatPhone(a.driver.phone)
                                : "Not a fleet driver"}
                            </p>
                            {a.narration && (
                              <p className="line-clamp-2 max-w-56 text-xs text-muted-foreground" title={a.narration}>
                                {a.narration}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-3 text-xs whitespace-nowrap">
                            {a.vehicle ? (
                              <Link
                                href={`/vehicles/view?id=${a.vehicle.id}`}
                                className="text-sm font-medium hover:underline"
                              >
                                {a.vehicle.registrationNumber}
                              </Link>
                            ) : (
                              "—"
                            )}
                            {a.trip && (
                              <Link
                                href={`/trips/view?id=${a.trip.id}`}
                                className="block whitespace-nowrap text-muted-foreground hover:underline"
                              >
                                {a.trip.code}
                              </Link>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            {ADVANCE_TYPE_LABELS[a.type]}
                          </td>
                          <td className="px-3 py-3 text-right num">
                            <p className="font-semibold">
                              {formatMoney(a.amount)}
                            </p>
                            {a.balance?.tracked && Number(a.balance.outstanding) > 0 && Number(a.balance.outstanding) < Number(a.amount) && (
                              <p className="text-xs text-status-warning">{formatMoney(a.balance.outstanding)} left</p>
                            )}
                            {Number(a.payeeMonthTotal) > 0 && (
                              <p className="text-xs text-muted-foreground">
                                +{formatMoney(a.payeeMonthTotal)} this month
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <AdvanceStatePill a={a} />
                            {(a.query && !a.query.resolvedAt) || Number(a.balance?.pending ?? 0) > 0 ? (
                              <p className="mt-0.5 text-xs font-medium text-status-warning">To review</p>
                            ) : null}
                            <div className="mt-0.5">{outcome(a)}</div>
                          </td>
                          <td className="px-4 py-2">{actions(a)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              {list.hasNextPage && (
                <div className="mt-3 flex justify-center">
                  <Button
                    variant="outline"
                    onClick={() => void list.fetchNextPage()}
                    disabled={list.isFetchingNextPage}
                  >
                    {list.isFetchingNextPage ? "Loading…" : "Show more"}
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}
      </TabPanel>

      {requesting && <AdvanceRequestSheet open onOpenChange={setRequesting} />}
      {editingLimits && <AdvanceLimitsSheet open onOpenChange={setEditingLimits} />}
      {paying && (
        <PayAdvanceDialog advance={paying} onClose={() => setPaying(null)} />
      )}
      {opened && <AdvanceDetailSheet advanceId={opened} onClose={() => setOpened(null)} onPay={(a) => setPaying(a)} />}
      {closing && (
        <CloseAdvanceDialog
          advance={closing.advance}
          mode={closing.mode}
          onClose={() => setClosing(null)}
        />
      )}
    </>
  );
}
