"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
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
  CheckCircle2,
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
import { Suspense, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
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
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDate, formatMoney, formatPhone } from "@/lib/format";
import { usePersistentState } from "@/lib/persist";
import { cn } from "@/lib/utils";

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
  const tab = params.get("tab") === "month" ? "month" : "list";
  const statementFor = params.get("driver");
  const goTab = (t: "list" | "month", driver?: string | null) =>
    router.replace(
      t === "list"
        ? "/advances"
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
  const [search, setSearch] = useState("");
  const [requesting, setRequesting] = useState(false);
  usePrefetchAdvanceForm(can("advance.request"));
  const [editingLimits, setEditingLimits] = useState(false);
  const [paying, setPaying] = useState<AdvanceItem | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [closing, setClosing] = useState<{
    advance: AdvanceItem;
    mode: "reject" | "cancel";
  } | null>(null);

  const summary = useQuery({
    queryKey: [tenant, "advances", "summary"],
    queryFn: () => api<AdvanceSummary>("/advances/summary"),
    refetchInterval: 60_000,
  });
  const list = useInfiniteQuery({
    queryKey: [tenant, "advances", "list", status, type, search],
    queryFn: ({ pageParam }) =>
      api<Page<AdvanceItem>>("/advances", {
        query: {
          limit: 50,
          ...(status === "outstanding" ? { balance: "outstanding" } : status === "review" ? { review: "true" } : status !== "all" ? { status } : {}),
          ...(type ? { type } : {}),
          ...(search.trim() ? { search: search.trim() } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 60_000,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const s = summary.data;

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

      <div
        role="tablist"
        aria-label="Advances"
        className="mb-4 flex gap-1 border-b border-border"
      >
        {(
          [
            ["list", "Advances"],
            ["month", "Driver month-end"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => goTab(key)}
            className={cn(
              "border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground",
              tab === key && "border-primary text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "month" ? (
        <MonthEndTab
          driverId={statementFor}
          onOpenDriver={(id) => goTab("month", id)}
        />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
            {[
              {
                label: "Waiting for payment",
                value: s ? `${s.requested.count}` : "—",
                sub: s ? formatMoney(s.requested.amount) : "",
                icon: Clock,
                tone: "text-status-warning bg-status-warning/15",
                go: "requested" as const,
              },
              {
                label: "Paid today",
                value: s ? `${s.paidToday.count}` : "—",
                sub: s ? formatMoney(s.paidToday.amount) : "",
                icon: CheckCircle2,
                tone: "text-status-good bg-status-good/12",
                go: "paid" as const,
              },
              {
                label: "Paid this month",
                value: s ? `${s.paidThisMonth.count}` : "—",
                sub: s ? formatMoney(s.paidThisMonth.amount) : "",
                icon: HandCoins,
                tone: "text-primary bg-brand-soft",
                go: "paid" as const,
              },
              {
                label: "Outstanding with payees",
                value: s ? `${s.outstanding.count}` : "—",
                sub: s ? formatMoney(s.outstanding.amount) : "",
                icon: Wallet,
                tone: "text-status-warning bg-status-warning/15",
                go: "outstanding" as const,
              },
            ].map((t) => (
              <button
                key={t.label}
                type="button"
                onClick={() => setStatus(t.go)}
                className="vms-card vms-interactive flex items-center gap-3 p-3 text-left"
              >
                <span
                  className={cn(
                    "grid size-9 shrink-0 place-items-center rounded-lg",
                    t.tone,
                  )}
                >
                  <t.icon className="size-4.5" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs text-muted-foreground">
                    {t.label}
                  </span>
                  <span className="block text-lg font-semibold leading-tight tabular-nums">
                    {t.value}{" "}
                    {t.sub && (
                      <span className="text-sm font-normal text-muted-foreground">
                        · {t.sub}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            ))}
          </div>

          {!!s?.toReview && status !== "review" && (
            <button
              type="button"
              onClick={() => setStatus("review")}
              className="mb-3 flex w-full items-center gap-2 rounded-lg border border-status-warning/40 bg-status-warning/8 px-3 py-2 text-left text-sm"
            >
              <Inbox className="size-4 shrink-0 text-status-warning" aria-hidden />
              <span>
                <span className="font-medium">{s.toReview} to review</span> — settlements waiting for approval or questions from drivers.
              </span>
            </button>
          )}
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative sm:max-w-sm sm:flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle"
                aria-hidden
              />
              <TextInput
                aria-label="Search advances"
                placeholder="Driver, phone, vehicle, UTR, code"
                className="pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <NativeSelect
              aria-label="Advance type"
              className="sm:w-48"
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
            <Skeleton className="h-64 rounded-[var(--radius)]" />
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
                  <li key={a.id} className="vms-card p-3">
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
                        <p className="text-lg font-semibold tabular-nums">
                          {formatMoney(a.amount)}
                        </p>
                        {a.balance?.tracked && Number(a.balance.outstanding) > 0 && Number(a.balance.outstanding) < Number(a.amount) && (
                          <p className="text-xs text-status-warning tabular-nums">{formatMoney(a.balance.outstanding)} left</p>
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
              <div className="vms-card hidden overflow-hidden md:block">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-4 py-2 font-medium">
                          Date · code
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Paid to
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Vehicle · trip
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Type
                        </th>
                        <th
                          scope="col"
                          className="px-3 py-2 text-right font-medium"
                        >
                          Amount
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Status
                        </th>
                        <th scope="col" className="px-4 py-2">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {items.map((a) => (
                        <tr key={a.id} className="align-top hover:bg-muted/40">
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <p>{formatDate(a.requestDate)}</p>
                            <button type="button" className="font-mono text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => setOpened(a.id)}>
                              {a.code}
                            </button>
                          </td>
                          <td className="px-3 py-2.5">
                            <button type="button" className="text-left font-medium hover:underline" onClick={() => setOpened(a.id)}>
                              {payeeName(a)}
                            </button>
                            <p className="text-xs text-muted-foreground">
                              {a.driver
                                ? formatPhone(a.driver.phone)
                                : "Not a fleet driver"}
                            </p>
                            {a.narration && (
                              <p className="max-w-56 truncate text-xs text-muted-foreground">
                                {a.narration}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-xs">
                            {a.vehicle ? (
                              <Link
                                href={`/vehicles/view?id=${a.vehicle.id}`}
                                className="font-mono text-sm hover:underline"
                              >
                                {a.vehicle.registrationNumber}
                              </Link>
                            ) : (
                              "—"
                            )}
                            {a.trip && (
                              <Link
                                href={`/trips/view?id=${a.trip.id}`}
                                className="block text-muted-foreground hover:underline"
                              >
                                {a.trip.code}
                              </Link>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            {ADVANCE_TYPE_LABELS[a.type]}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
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
                          <td className="px-3 py-2.5">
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
