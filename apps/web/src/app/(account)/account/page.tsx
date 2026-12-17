"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ADVANCE_TYPE_LABELS, type AdvanceAccount, type AdvanceDetail, type AdvanceItem, type InboxItem, type Page } from "@vms/contracts";
import { ArrowLeft, Bell, ChevronRight, HandCoins, Loader2, Search, Wallet } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { TextInput } from "@/components/common/field";
import { EmptyState, Skeleton } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { AdvanceDetailBody, AdvanceStatePill } from "@/components/operations/advance-detail";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useSearchTerm } from "@/lib/use-debounced";
import { QueryError } from "@/components/common/query-error";

/**
 * "My account" for the people advances are paid to (drivers): what is still with them first, then
 * the open advances, the latest money movements and the full history. Read-only for the office
 * when opened as /account?driver=<id> (Advances → open an advance → Driver's view).
 */

export default function AccountPage() {
  return (
    <Suspense>
      <AccountScreen />
    </Suspense>
  );
}

type Filter = "all" | "outstanding" | "settled";

function AccountScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const qc = useQueryClient();
  const preview = useSearchParams().get("driver");
  const own = !preview;
  const allowed = own ? can("advance.own") : can("advance.read");
  const [opened, setOpened] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const { term, inputProps: searchProps } = useSearchTerm(250);

  const account = useQuery({
    queryKey: [tenant, "account", "advances", preview ?? "me"],
    queryFn: () => api<AdvanceAccount>(own ? "/account/advances" : `/drivers/${preview}/account`),
    enabled: allowed,
    refetchInterval: 60_000,
  });
  const history = useInfiniteQuery({
    queryKey: [tenant, "account", "advances", "list", preview ?? "me", filter, term],
    queryFn: ({ pageParam, signal }) =>
      api<Page<AdvanceItem>>(own ? "/account/advances/list" : "/advances", {
        signal,
        query: {
          limit: 20,
          ...(own ? {} : { driverId: preview! }),
          ...(filter !== "all" ? { balance: filter } : {}),
          ...(term ? { search: term } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: allowed,
  });
  const inbox = useQuery({
    queryKey: [tenant, "notifications", "inbox", "account"],
    queryFn: () => api<{ items: InboxItem[]; unread: number }>("/notifications/inbox", { query: { limit: 5 } }),
    enabled: own && allowed,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: [tenant, "account"] });

  if (!allowed) {
    return (
      <div className="vms-card mt-6">
        <EmptyState icon={Wallet} title="Nothing to show here" text="This page shows the advances paid to a driver's own sign-in." action={<Link href="/dashboard" className="text-sm font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">Go to the dashboard</Link>} />
      </div>
    );
  }
  if (account.isError) {
    return (
      <div className="vms-card mt-6">
        <EmptyState icon={Wallet} title="Your account could not load" text={errorMessage(account.error)} action={<Button onClick={() => void account.refetch()}>Try again</Button>} />
      </div>
    );
  }
  const d = account.data;
  const t = d?.totals;
  const items = history.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      {!own && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-card px-4 py-3 text-sm">
          <span>
            Driver&apos;s view{d ? ` — ${d.driver.name}` : ""} · read-only
          </span>
          <Link href="/advances" className="inline-flex items-center gap-1 font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">
            <ArrowLeft className="size-4" aria-hidden /> Advances
          </Link>
        </div>
      )}

      {/* 1. What is still with them */}
      {!d || !t ? (
        <Skeleton className="h-40 rounded-[28px]" />
      ) : (
        <section className="vms-card grid gap-5 p-5 sm:p-6" aria-labelledby="balance-h">
          <div>
            <h1 id="balance-h" className="text-[15px] text-ink-3">
              {Number(t.outstanding) > 0 ? "Advance money still to settle" : "Nothing to settle"}
            </h1>
            <p className={cn("num mt-1 text-[40px] leading-none font-normal tracking-[-0.02em]", Number(t.outstanding) > 0 ? "text-status-warning" : "text-status-good")}>{formatMoney(t.outstanding)}</p>
            <p className="mt-2 text-[13px] text-ink-3">
              {d.driver.name}
              {d.driver.vehicle ? ` · ${d.driver.vehicle}` : ""}
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                ["Received", t.received, `${t.receivedCount} paid`],
                ["Settled", t.settled, "spent, approved"],
                ["Returned", t.recovered, "money back"],
                ["No settlement needed", t.untracked, "food, salary, older"],
              ] as const
            ).map(([k, v, sub]) => (
              <div key={k} className="rounded-[20px] bg-surface-inset px-4 py-3">
                <dt className="text-[13px] text-ink-3">{k}</dt>
                <dd className="num mt-1 text-lg font-medium">{formatMoney(v)}</dd>
                <dd className="text-xs text-muted-foreground">{sub}</dd>
              </div>
            ))}
          </dl>
          {t.pendingCount > 0 && (
            <p className="tone-warning rounded-2xl px-4 py-3 text-sm">
              {formatMoney(t.pending)} in {t.pendingCount} settlement{t.pendingCount === 1 ? "" : "s"} waiting for the office to approve.
            </p>
          )}
        </section>
      )}

      {/* 2. Open advances */}
      {d && d.open.length > 0 && (
        <section className="grid min-w-0 gap-2" aria-labelledby="open-h">
          <h2 id="open-h" className="px-1 text-lg font-semibold">
            To settle ({d.open.length})
          </h2>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
            {d.open.map((a) => (
              <AdvanceRow key={a.id} a={a} onOpen={() => setOpened(a.id)} showLeft settleFrom={d.settleFrom} />
            ))}
          </ul>
        </section>
      )}

      {/* 3. Latest money movements */}
      {d && (
        <section className="grid min-w-0 gap-2" aria-labelledby="moves-h">
          <h2 id="moves-h" className="px-1 text-lg font-semibold">
            Recent payments and settlements
          </h2>
          {d.movements.length ? (
            <ul className="vms-card min-w-0 divide-y divide-border overflow-hidden rounded-[24px] p-0">
              {d.movements.map((m, i) => (
                <li key={`${m.at}-${i}`}>
                  <button type="button" onClick={() => setOpened(m.advanceId)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-[var(--row-hover)]">
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{m.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {m.code} · {formatDateTime(m.at)}
                        {m.kind === "submitted" ? " · waiting for office" : m.kind === "rejected" ? " · not accepted" : ""}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-sm font-semibold num",
                        m.kind === "paid" && "text-brand-text",
                        (m.kind === "settled" || m.kind === "recovered") && "text-status-good",
                        m.kind === "rejected" && "text-muted-foreground line-through",
                      )}
                    >
                      {m.kind === "paid" ? "+" : m.kind === "settled" || m.kind === "recovered" ? "−" : ""}
                      {formatMoney(m.amount)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No payments yet.</p>
          )}
        </section>
      )}

      {/* Updates from the office */}
      {own && !!inbox.data?.items.length && (
        <section className="grid min-w-0 gap-2" aria-labelledby="updates-h">
          <h2 id="updates-h" className="flex items-center gap-2 px-1 text-lg font-semibold">
            <Bell className="size-4" aria-hidden /> Updates
          </h2>
          <ul className="vms-card divide-y divide-border overflow-hidden rounded-[24px] p-0">
            {inbox.data.items.map((n) => (
              <li key={n.id} className="px-5 py-3">
                <p className={cn("text-sm", !n.read && "font-medium")}>{n.title}</p>
                <p className="text-xs text-muted-foreground">
                  {n.body} · {formatDateTime(n.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 4. Full history */}
      <section className="grid min-w-0 gap-2" aria-labelledby="history-h">
        <h2 id="history-h" className="px-1 text-lg font-semibold">
          All advances
        </h2>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
          <TextInput aria-label="Search advances" placeholder="Reference, vehicle, UTR" className="rounded-full border-transparent bg-surface-warm pl-11" {...searchProps} />
        </div>
        <div className="-mx-4 overflow-x-auto px-4 pb-1">
          <FilterChips
            scrollOnPhone
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "outstanding", label: "To settle" },
              { value: "settled", label: "Settled" },
            ]}
          />
        </div>
        {history.isError && !history.data ? (
          <QueryError query={history} what="Advances" />
        ) : history.isLoading ? (
          <Skeleton className="h-40 rounded-[28px]" />
        ) : !items.length ? (
          <div className="vms-card">
            <EmptyState icon={HandCoins} title="No advances" text={term || filter !== "all" ? "Nothing matches." : "Advances paid to you appear here."} />
          </div>
        ) : (
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
            {items.map((a) => (
              <AdvanceRow key={a.id} a={a} onOpen={() => setOpened(a.id)} settleFrom={d?.settleFrom} />
            ))}
          </ul>
        )}
        {history.hasNextPage && (
          <Button variant="outline" className="justify-self-center" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {history.isFetchingNextPage ? "Loading…" : "Show more"}
          </Button>
        )}
      </section>

      {opened && <DetailSheet id={opened} own={own} onClose={() => setOpened(null)} onChanged={refresh} />}
    </div>
  );
}

function AdvanceRow({ a, onOpen, showLeft, settleFrom }: { a: AdvanceItem; onOpen: () => void; showLeft?: boolean; settleFrom?: string }) {
  const left = Number(a.balance?.outstanding ?? 0);
  return (
    <li>
      <button type="button" onClick={onOpen} className="vms-card vms-interactive flex w-full items-center gap-3 rounded-[24px] p-4 text-left">
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">{ADVANCE_TYPE_LABELS[a.type]} advance</span>
            <AdvanceStatePill a={a} />
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {[a.code, formatDate(a.paidOn ?? a.requestDate), a.vehicle?.registrationNumber, a.trip?.code].filter(Boolean).join(" · ")}
          </span>
          {a.status === "paid" && !a.acknowledgedAt && !!settleFrom && (a.paidOn ?? "") >= settleFrom && <span className="mt-1 block text-xs font-semibold text-brand-text">Tap to confirm you received it</span>}
          {a.query && !a.query.resolvedAt && <span className="mt-0.5 block text-xs text-status-warning">Query sent — waiting for reply</span>}
        </span>
        <span className="shrink-0 text-right">
          <span className="block font-semibold num">{formatMoney(a.amount)}</span>
          {(showLeft || (left > 0 && left < Number(a.amount))) && left > 0 && <span className="block text-xs text-status-warning num">{formatMoney(String(left))} left</span>}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
    </li>
  );
}

function DetailSheet({ id, own, onClose, onChanged }: { id: string; own: boolean; onClose: () => void; onChanged: () => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const key = [tenant, "account", "advance", id];
  const q = useQuery({ queryKey: key, queryFn: () => api<AdvanceDetail>(own ? `/account/advances/${id}` : `/advances/${id}/detail`) });
  const a = q.data?.advance;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 data-[side=right]:w-full sm:max-w-xl">
        <SheetHeader className="border-b border-border pb-4">
          <SheetTitle>{a ? `${ADVANCE_TYPE_LABELS[a.type]} advance · ${formatMoney(a.amount)}` : "Advance"}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {a && (
              <>
                <span>{a.code}</span>
                <AdvanceStatePill a={a} />
              </>
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {q.isLoading ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" aria-label="Loading" />
          ) : q.isError ? (
            <p className="text-sm text-status-critical">{errorMessage(q.error)}</p>
          ) : (
            q.data && (
              <AdvanceDetailBody
                detail={q.data}
                mode="own"
                readOnly={!own}
                onChange={(next) => {
                  qc.setQueryData(key, next);
                  onChanged();
                }}
              />
            )
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
