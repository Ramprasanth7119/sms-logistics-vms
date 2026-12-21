"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ADVANCE_TYPE_LABELS, ADVANCE_TYPES, type DriverMonthRow, type DriverMonthStatement, type DriverMonthSummary } from "@vms/contracts";
import { ArrowRight, Download, HandCoins, Loader2, Phone, Printer, Receipt, Route, Users } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { ADVANCE_STATUS } from "@/components/operations/advance-ui";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, downloadFile, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { formatDate, formatMoney, formatPhone } from "@/lib/format";
import { usePersistentState } from "@/lib/persist";
import { cn } from "@/lib/utils";

/**
 * Driver month-end: every driver's trips, advances by type and other costs for a month, with
 * each driver's statement one tap away and the whole month as an Excel workbook for accounts.
 */

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });

export function MonthEndTab({ driverId, onOpenDriver }: { driverId: string | null; onOpenDriver: (id: string | null) => void }) {
  const tenant = useTenantKey();
  const vendors = useVendorOptions();
  const [month, setMonth] = usePersistentState("monthend.month", localToday().slice(0, 7));
  const [fleet, setFleet] = usePersistentState<string>("board.fleet", "default");
  const mrfId = vendors.data?.find((v) => v.code === "MRF")?.id;
  const vendorId = fleet === "default" ? (mrfId ?? "") : fleet;
  const q = useQuery({
    queryKey: [tenant, "advances", "month-end", month, vendorId],
    queryFn: () => api<DriverMonthSummary>("/drivers/month-end", { query: { month, ...(vendorId ? { vendorId } : {}) } }),
    enabled: fleet !== "default" || !vendors.isLoading,
  });
  const exportFile = useMutation({
    mutationFn: () => downloadFile("/drivers/month-end/export", { month, vendorId: vendorId || undefined }, `Driver month-end ${month}.xlsx`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const s = q.data;
  const types = ADVANCE_TYPES.filter((t) => s?.totals.advances[t]);

  return (
    <>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <TextInput aria-label="Month" type="month" className="sm:w-48" value={month} max={localToday().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        {(vendors.data?.length ?? 0) > 1 && (
          <NativeSelect aria-label="Truck owner" className="sm:w-48" value={vendorId} onChange={(e) => setFleet(e.target.value)}>
            <option value="">All truck owners</option>
            {vendors.data?.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </NativeSelect>
        )}
        <Button variant="outline" className="sm:ml-auto" onClick={() => exportFile.mutate()} disabled={exportFile.isPending || !s?.rows.length}>
          {exportFile.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Excel for {monthLabel(month)}
        </Button>
      </div>

      {s && (
        <SummaryStrip
          items={[
            { label: "Drivers with activity", icon: Users, tone: "brand", value: <span className="num">{s.rows.length}</span> },
            { label: "Trips", icon: Route, tone: "info", value: <span className="num">{s.totals.trips}</span> },
            { label: "Advances paid", icon: HandCoins, tone: "good", value: <span className="num">{formatMoney(s.totals.advanceTotal)}</span> },
            { label: "Other costs", icon: Receipt, tone: "neutral", value: <span className="num">{formatMoney(s.totals.otherExpenses)}</span> },
          ]}
        />
      )}

      {q.isError ? (
        <div className="vms-card">
          <EmptyState icon={Users} title="Month-end could not load" text={errorMessage(q.error)} action={<Button onClick={() => void q.refetch()}>Try again</Button>} />
        </div>
      ) : q.isLoading || !s ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : !s.rows.length ? (
        <div className="vms-card">
          <EmptyState icon={Users} title={`Nothing in ${monthLabel(month)}`} text="Drivers appear here once they run a trip or receive an advance in the month." />
        </div>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {s.rows.map((r) => (
              <li key={r.driver.id}>
                <button type="button" onClick={() => onOpenDriver(r.driver.id)} className="vms-card vms-interactive w-full rounded-xl p-4 text-left">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">{r.driver.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{[r.vehicle, `${r.trips} trip${r.trips === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</p>
                    </div>
                    <p className="font-semibold num">{formatMoney(r.advanceTotal)}</p>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {Object.entries(r.advances)
                      .map(([t, v]) => `${ADVANCE_TYPE_LABELS[t as keyof typeof ADVANCE_TYPE_LABELS]} ${formatMoney(v)}`)
                      .join(" · ") || "No advances"}
                  </p>
                </button>
              </li>
            ))}
          </ul>
          <div className="vms-card hidden overflow-hidden p-2 md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-surface-inset text-left text-xs text-ink-3">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Driver</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Trips</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Freight</th>
                    {types.map((t) => (
                      <th key={t} scope="col" className="px-3 py-2 text-right font-medium whitespace-nowrap">
                        {ADVANCE_TYPE_LABELS[t]}
                      </th>
                    ))}
                    <th scope="col" className="px-3 py-2 text-right font-medium whitespace-nowrap">Total advances</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium whitespace-nowrap">Other costs</th>
                    <th scope="col" className="px-4 py-2 font-medium">Bank</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {s.rows.map((r) => (
                    <tr key={r.driver.id} className="cursor-pointer hover:bg-[var(--row-hover)]" onClick={() => onOpenDriver(r.driver.id)}>
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          className="text-left font-medium hover:underline"
                          onClick={(e) => {
                            e.stopPropagation(); // the row opens the driver too: once is enough
                            onOpenDriver(r.driver.id);
                          }}
                        >
                          {r.driver.name}
                        </button>
                        <p className="text-xs text-muted-foreground">{[r.vehicle, formatPhone(r.driver.phone)].filter(Boolean).join(" · ")}</p>
                      </td>
                      <td className="px-3 py-2.5 text-right num">{r.trips}</td>
                      <td className="px-3 py-2.5 text-right num">{formatMoney(r.freight)}</td>
                      {types.map((t) => (
                        <td key={t} className="px-3 py-2.5 text-right num">
                          {r.advances[t] ? formatMoney(r.advances[t]) : <span className="text-muted-foreground">—</span>}
                        </td>
                      ))}
                      <td className="px-3 py-2.5 text-right font-semibold num">{formatMoney(r.advanceTotal)}</td>
                      <td className="px-3 py-2.5 text-right num">{Number(r.otherExpenses) ? formatMoney(r.otherExpenses) : <span className="text-muted-foreground">—</span>}</td>
                      <td className="px-4 py-2.5 text-xs">{r.bankOnFile ? <span className="text-status-good">On file</span> : <span className="text-status-warning">Missing</span>}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-line-strong bg-surface-inset font-semibold">
                  <tr>
                    <td className="px-4 py-2">Total</td>
                    <td className="px-3 py-2 text-right num">{s.totals.trips}</td>
                    <td className="px-3 py-2 text-right num">{formatMoney(s.totals.freight)}</td>
                    {types.map((t) => (
                      <td key={t} className="px-3 py-2 text-right num">
                        {formatMoney(s.totals.advances[t])}
                      </td>
                    ))}
                    <td className="px-3 py-2 text-right num">{formatMoney(s.totals.advanceTotal)}</td>
                    <td className="px-3 py-2 text-right num">{formatMoney(s.totals.otherExpenses)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </>
      )}
      {driverId && <DriverStatementSheet driverId={driverId} month={month} onClose={() => onOpenDriver(null)} />}
    </>
  );
}

function DriverStatementSheet({ driverId, month, onClose }: { driverId: string; month: string; onClose: () => void }) {
  const tenant = useTenantKey();
  const q = useQuery({ queryKey: [tenant, "advances", "statement", driverId, month], queryFn: () => api<DriverMonthStatement>(`/drivers/${driverId}/statement`, { query: { month } }) });
  const s = q.data;
  const r: DriverMonthRow | undefined = s?.row;
  const maxMonth = Math.max(1, ...(s?.history ?? []).map((h) => Number(h.total)));
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-x-hidden overflow-y-auto p-0 sm:max-w-2xl">
        <SheetHeader className="border-b border-border pb-4">
          <SheetTitle>{r ? `${r.driver.name} · ${monthLabel(month)}` : "Driver statement"}</SheetTitle>
          {r && (
            <SheetDescription>
              <a href={`tel:${r.driver.phone}`} className="inline-flex items-center gap-1 hover:underline">
                <Phone className="size-3.5" aria-hidden /> {formatPhone(r.driver.phone)}
              </a>
              {r.vehicle ? ` · ${r.vehicle}` : ""} · {r.driver.code}
            </SheetDescription>
          )}
        </SheetHeader>
        {q.isLoading || !s || !r ? (
          <div className="p-6">{q.isError ? <p className="text-sm text-status-critical">{errorMessage(q.error)}</p> : <Skeleton className="h-64" />}</div>
        ) : (
          <div className="grid min-w-0 gap-5 px-6 py-5 [&>*]:min-w-0">
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { label: "Trips", value: String(r.trips) },
                { label: "Freight", value: formatMoney(r.freight) },
                { label: "Advances", value: formatMoney(r.advanceTotal) },
                { label: "Other costs", value: formatMoney(r.otherExpenses) },
              ].map((x) => (
                <div key={x.label} className="rounded-2xl bg-surface-inset px-4 py-3">
                  <dt className="text-xs text-muted-foreground">{x.label}</dt>
                  <dd className="font-semibold num">{x.value}</dd>
                </div>
              ))}
            </dl>
            {Object.keys(r.advances).length > 0 && (
              <section>
                <h3 className="mb-1.5 text-sm font-semibold">Advances by type</h3>
                <div className="flex flex-wrap gap-2 text-sm">
                  {Object.entries(r.advances).map(([t, v]) => (
                    <span key={t} className="rounded-full bg-surface-inset px-3 py-1">
                      {ADVANCE_TYPE_LABELS[t as keyof typeof ADVANCE_TYPE_LABELS]} <span className="font-semibold num">{formatMoney(v)}</span>
                    </span>
                  ))}
                </div>
              </section>
            )}
            <section>
              <h3 className="mb-1.5 text-sm font-semibold">Advances ({s.advances.length})</h3>
              {s.advances.length ? (
                <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface-inset text-sm">
                  {s.advances.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        {formatDate(a.requestDate)} · {ADVANCE_TYPE_LABELS[a.type]}
                        <span className="block truncate text-xs text-muted-foreground">{[a.code, a.paymentReference, a.narration].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {a.status !== "paid" && <StatusPill styles={ADVANCE_STATUS} value={a.status} />}
                        <span className="font-semibold num">{formatMoney(a.amount)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No advances this month.</p>
              )}
            </section>
            <section>
              <h3 className="mb-1.5 text-sm font-semibold">Trips ({s.trips.length})</h3>
              {s.trips.length ? (
                <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface-inset text-sm">
                  {s.trips.map((t) => (
                    <li key={t.id}>
                      <Link href={`/trips/view?id=${t.id}`} className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-[var(--row-hover)]">
                        <span className="min-w-0">
                          <span className="flex items-center gap-1">
                            {t.origin ?? "—"} <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden /> {t.destination ?? "—"}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">{[formatDate(t.date), t.lrNumber ? `LR ${t.lrNumber}` : t.code, t.vehicle, t.status].filter(Boolean).join(" · ")}</span>
                        </span>
                        <span className="shrink-0 num">{formatMoney(t.freight)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No trips this month.</p>
              )}
            </section>
            {s.expenses.length > 0 && (
              <section>
                <h3 className="mb-1.5 text-sm font-semibold">Other costs</h3>
                <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface-inset text-sm">
                  {s.expenses.map((e) => (
                    <li key={e.id} className="flex justify-between gap-3 px-3 py-2">
                      <span>
                        {formatDate(e.date)} · {e.category}
                        {e.description && <span className="block text-xs text-muted-foreground">{e.description}</span>}
                      </span>
                      <span className="num">{formatMoney(e.amount)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {s.history.length > 0 && (
              <section>
                <h3 className="mb-1.5 text-sm font-semibold">Advances, last six months</h3>
                <ul className="grid gap-1.5 text-xs">
                  {s.history.map((h) => (
                    <li key={h.month} className="grid grid-cols-[6rem_minmax(0,1fr)_6rem] items-center gap-2">
                      <span className={cn(h.month === month && "font-semibold")}>{monthLabel(h.month)}</span>
                      <span className="h-2 overflow-hidden rounded-full bg-surface-inset">
                        <span className="block h-full rounded-full bg-brand" style={{ width: `${(Number(h.total) / maxMonth) * 100}%` }} />
                      </span>
                      <span className="text-right num">
                        {formatMoney(h.total)} · {h.count}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <div className="no-print">
              <Button variant="outline" onClick={() => window.print()}>
                <Printer aria-hidden /> Print statement
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
