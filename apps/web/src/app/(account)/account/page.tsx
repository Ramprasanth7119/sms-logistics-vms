"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ADVANCE_TYPE_LABELS, type AdvanceAccount, type AdvanceDetail, type AdvanceItem, type InboxItem, type Page } from "@vms/contracts";
import { ArrowLeft, Bell, ChevronRight, HandCoins, Loader2, Search, Wallet } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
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
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const account = useQuery({
    queryKey: [tenant, "account", "advances", preview ?? "me"],
    queryFn: () => api<AdvanceAccount>(own ? "/account/advances" : `/drivers/${preview}/account`),
    enabled: allowed,
    refetchInterval: 60_000,
  });
  const history = useInfiniteQuery({
    queryKey: [tenant, "account", "advances", "list", preview ?? "me", filter, term],
    queryFn: ({ pageParam }) =>
      api<Page<AdvanceItem>>(own ? "/account/advances/list" : "/advances", {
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
        <EmptyState icon={Wallet} title="Nothing to show here" text="This page shows the advances paid to a driver's own sign-in." action={<Link href="/dashboard" className="text-sm font-medium text-primary hover:underline">Go to the dashboard</Link>} />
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
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">
          <span>
            Driver&apos;s view{d ? ` — ${d.driver.name}` : ""} · read-only
          </span>
          <Link href="/advances" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> Advances
          </Link>
        </div>
      )}

      {/* 1. What is still with them */}
      {!d || !t ? (
        <Skeleton className="h-40 rounded-[var(--radius)]" />
      ) : (
        <section className="vms-card grid gap-4 p-4 sm:p-5" aria-labelledby="balance-h">
          <div>
            <h1 id="balance-h" className="text-sm text-muted-foreground">
              {Number(t.outstanding) > 0 ? "Advance money still to settle" : "Nothing to settle"}
            </h1>
            <p className={cn("text-3xl font-semibold tabular-nums", Number(t.outstanding) > 0 ? "text-status-warning" : "text-status-good")}>{formatMoney(t.outstanding)}</p>
            <p className="mt-1 text-xs text-muted-foreground">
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
              <div key={k} className="rounded-lg bg-muted/60 px-3 py-2">
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="font-semibold tabular-nums">{formatMoney(v)}</dd>
                <dd className="text-[11px] text-muted-foreground">{sub}</dd>
              </div>
            ))}
          </dl>
          {t.pendingCount > 0 && (
            <p className="rounded-lg bg-status-warning/10 px-3 py-2 text-sm">
              {formatMoney(t.pending)} in {t.pendingCount} settlement{t.pendingCount === 1 ? "" : "s"} waiting for the office to approve.
            </p>
          )}
        </section>
      )}

      {/* 2. Open advances */}
      {d && d.open.length > 0 && (
        <section className="grid min-w-0 gap-2" aria-labelledby="open-h">
          <h2 id="open-h" className="text-sm font-semibold">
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
          <h2 id="moves-h" className="text-sm font-semibold">
            Recent payments and settlements
          </h2>
          {d.movements.length ? (
            <ul className="vms-card min-w-0 divide-y divide-border">
              {d.movements.map((m, i) => (
                <li key={`${m.at}-${i}`}>
                  <button type="button" onClick={() => setOpened(m.advanceId)} className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-muted/40">
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{m.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {m.code} · {formatDateTime(m.at)}
                        {m.kind === "submitted" ? " · waiting for office" : m.kind === "rejected" ? " · not accepted" : ""}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-sm font-semibold tabular-nums",
                        m.kind === "paid" && "text-[var(--series-1)]",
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
          <h2 id="updates-h" className="flex items-center gap-1.5 text-sm font-semibold">
            <Bell className="size-4" aria-hidden /> Updates
          </h2>
          <ul className="vms-card divide-y divide-border">
            {inbox.data.items.map((n) => (
              <li key={n.id} className="px-4 py-2.5">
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
        <h2 id="history-h" className="text-sm font-semibold">
          All advances
        </h2>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <TextInput aria-label="Search advances" placeholder="Reference, vehicle, UTR" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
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
        {history.isLoading ? (
          <Skeleton className="h-40 rounded-[var(--radius)]" />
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
      <button type="button" onClick={onOpen} className="vms-card vms-interactive flex w-full items-center gap-3 p-3 text-left">
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">{ADVANCE_TYPE_LABELS[a.type]} advance</span>
            <AdvanceStatePill a={a} />
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {[a.code, formatDate(a.paidOn ?? a.requestDate), a.vehicle?.registrationNumber, a.trip?.code].filter(Boolean).join(" · ")}
          </span>
          {a.status === "paid" && !a.acknowledgedAt && !!settleFrom && (a.paidOn ?? "") >= settleFrom && <span className="mt-0.5 block text-xs font-medium text-primary">Tap to confirm you received it</span>}
          {a.query && !a.query.resolvedAt && <span className="mt-0.5 block text-xs text-status-warning">Query sent — waiting for reply</span>}
        </span>
        <span className="shrink-0 text-right">
          <span className="block font-semibold tabular-nums">{formatMoney(a.amount)}</span>
          {(showLeft || (left > 0 && left < Number(a.amount))) && left > 0 && <span className="block text-xs text-status-warning tabular-nums">{formatMoney(String(left))} left</span>}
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
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle>{a ? `${ADVANCE_TYPE_LABELS[a.type]} advance · ${formatMoney(a.amount)}` : "Advance"}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {a && (
              <>
                <span className="font-mono">{a.code}</span>
                <AdvanceStatePill a={a} />
              </>
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-5 py-5">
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
