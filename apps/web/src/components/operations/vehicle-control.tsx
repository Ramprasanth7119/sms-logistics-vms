"use client";

import { useQuery } from "@tanstack/react-query";
import type { VehicleDetail, VehicleOverview, VehicleTimelineItem } from "@vms/contracts";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Fuel,
  HandCoins,
  History,
  Info,
  MapPin,
  Route,
  Truck,
  UserRound,
  Wrench,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ContactDriver } from "@/components/common/contact-driver";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { FuelDialog } from "@/components/fuel/fuel-ui";
import { AdvanceRequestSheet } from "@/components/operations/advance-ui";
import { AdvancesMonth, BOARD_STATUS, LoadDialog, MOVE, MOVE_PERMISSION, MoveDialog, PositionDialog, lrCopyHref, lrCopyMissing, primaryMove, shortDate, type TripMove } from "@/components/operations/board-ui";
import { formatWhen, timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatInt, formatMoney, formatPhone, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Vehicle 360 control centre (top of the Overview tab): where the truck is in the day with its
 * next step, what needs attention, this month's money and what happened lately — so nobody has
 * to open Trips, Advances, Documents and Finance to understand one vehicle.
 */

const SEVERITY = {
  critical: { icon: AlertOctagon, cls: "tone-critical" },
  warning: { icon: AlertTriangle, cls: "tone-warning" },
  info: { icon: Info, cls: "tone-info" },
};
const TIMELINE_ICON: Record<VehicleTimelineItem["kind"], typeof Route> = { trip: Route, advance: HandCoins, driver: UserRound, fuel: Fuel, maintenance: Wrench, place: MapPin };

export function useVehicleOverview(vehicleId: string) {
  const tenant = useTenantKey();
  return useQuery({
    queryKey: [tenant, "vehicle", vehicleId, "overview"],
    queryFn: () => api<VehicleOverview>(`/vehicles/${vehicleId}/overview`),
    refetchInterval: 60_000,
  });
}

export function VehicleControlCentre({ v, startLoad }: { v: VehicleDetail; startLoad?: boolean }) {
  const can = useCan();
  const q = useVehicleOverview(v.id);
  const [dialog, setDialog] = useState<{ kind: "move"; move: TripMove } | { kind: "position" } | { kind: "load" } | { kind: "advance" } | { kind: "fuel" } | null>(startLoad ? { kind: "load" } : null);
  if (q.isLoading) return <Skeleton className="h-56 rounded-2xl" />;
  if (q.isError || !q.data) return <p className="text-sm text-status-critical">Could not load the vehicle overview: {errorMessage(q.error)}</p>;
  const o = q.data;
  const r = o.board;
  const move = r ? primaryMove(r) : null;
  const close = () => setDialog(null);

  return (
    <div className="grid gap-3">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel
          title="Right now"
          description={r?.location ? `Last reported at ${r.location}, ${timeAgo(r.locationAt)}` : undefined}
          actions={r && <StatusPill styles={BOARD_STATUS} value={r.status} />}
        >
          {!r ? (
            <p className="text-sm text-muted-foreground">This vehicle is not active, so it is not on the daily board.</p>
          ) : (
            <div className="grid gap-4">
              {r.trip ? (
                <div>
                  <p className="flex flex-wrap items-center gap-1.5 text-base font-semibold">
                    {r.trip.origin ?? "—"} <ArrowRight className="size-4 text-muted-foreground" aria-hidden /> {r.trip.destination ?? "—"}
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {[r.trip.customerName, r.trip.lrNumber && `LR ${r.trip.lrNumber}`].filter(Boolean).join(" · ")}{" "}
                    <Link href={`/trips/view?id=${r.trip.id}`} className="text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">
                      {r.trip.code}
                    </Link>
                  </p>
                  <ol className="mt-3 grid grid-cols-3 gap-2 text-xs">
                    {[
                      { label: "Assigned", at: r.trip.loadingAt },
                      { label: "In transit", at: r.trip.startedAt },
                      { label: "Arrived", at: r.trip.reachedAt },
                    ].map((s) => (
                      <li key={s.label} className={cn("rounded-xl px-3 py-2", s.at ? "tone-good" : "bg-surface-inset text-ink-3")}>
                        <span className="flex items-center gap-1 font-medium">
                          {s.at && <CheckCircle2 className="size-3.5 text-status-good" aria-hidden />} {s.label}
                        </span>
                        <span className="num">{s.at ? shortDate(s.at) : "—"}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No load right now.</p>
              )}
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                <div>
                  {/* The board shows the trip's driver; say so when it is not the vehicle's default driver. */}
                  <dt className="text-xs text-muted-foreground">{r.trip && r.driver && r.driver.id !== v.driver?.id ? "Trip driver" : "Driver"}</dt>
                  <dd className="font-medium">{r.driver?.name ?? "Not assigned"}</dd>
                  {r.driver && (
                    <dd className="text-xs text-muted-foreground">
                      {formatPhone(r.driver.phone)}
                      <ContactDriver
                        driver={r.driver}
                        trip={r.trip && { code: r.trip.code, origin: r.trip.origin, destination: r.trip.destination, truck: formatRegistration(v.registrationNumber) }}
                        className="mt-1.5 flex"
                      />
                    </dd>
                  )}
                  {r.trip && r.driver && r.driver.id !== v.driver?.id && <dd className="text-xs text-muted-foreground">Default: {v.driver?.name ?? "none"}</dd>}
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">KM reading</dt>
                  <dd className="font-medium num">{r.odometerKm !== null ? `${formatInt(r.odometerKm)} km` : "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Advances this month</dt>
                  <dd>
                    <AdvancesMonth row={r} align="start" />
                  </dd>
                </div>
              </dl>
              <div className="flex flex-wrap gap-2">
                {move && can(MOVE_PERMISSION[move]) && (lrCopyMissing(r!, move) ? (
                  <Button variant="outline" title="Add the LR copy first, then complete the trip" nativeButton={false} render={<Link href={lrCopyHref(r!)} />}>
                    Add LR copy
                  </Button>
                ) : (
                  <Button onClick={() => setDialog({ kind: "move", move })}>{MOVE[move].label}</Button>
                ))}
                {r.status === "available" && can("trip.create") && (
                  <Button onClick={() => setDialog({ kind: "load" })}>
                    <Truck aria-hidden /> Assign
                  </Button>
                )}
                {can("trip.update") && (
                  <Button variant="outline" onClick={() => setDialog({ kind: "position" })}>
                    <MapPin aria-hidden /> Update place / KM
                  </Button>
                )}
                {can("fuel.create") && (
                  <Button variant="outline" onClick={() => setDialog({ kind: "fuel" })}>
                    <Fuel aria-hidden /> Record diesel
                  </Button>
                )}
                {can("advance.request") && (
                  <Button variant="outline" onClick={() => setDialog({ kind: "advance" })}>
                    <HandCoins aria-hidden /> Request advance
                  </Button>
                )}
              </div>
            </div>
          )}
        </Panel>

        <Panel title="Needs attention" bodyClassName="p-0">
          {o.attention.length ? (
            <ul className="divide-y divide-border">
              {o.attention.map((a) => {
                const S = SEVERITY[a.severity];
                return (
                  <li key={a.key}>
                    <Link href={a.href} className="flex items-center gap-3 px-5 py-3 hover:bg-[var(--row-hover)] sm:px-6">
                      <span className={cn("grid size-8 shrink-0 place-items-center rounded-xl", S.cls)}>
                        <S.icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{a.title}</span>
                        {a.detail && <span className="block truncate text-xs text-muted-foreground">{a.detail}</span>}
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState icon={CheckCircle2} title="All in order" text="Documents, service, alerts and advances need nothing right now." />
          )}
        </Panel>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {o.month && (
          <Panel title="This month" description={new Date(`${o.month.month}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}>
            <dl className="grid grid-cols-3 gap-2 text-sm">
              {[
                { label: "Income", value: formatMoney(o.month.income) },
                { label: "Costs", value: formatMoney(o.month.expenses) },
                { label: "Profit", value: formatMoney(o.month.profit), tone: Number(o.month.profit) < 0 ? "text-status-critical" : "text-status-good" },
              ].map((x) => (
                <div key={x.label} className="rounded-2xl bg-surface-inset px-4 py-3">
                  <dt className="text-xs text-muted-foreground">{x.label}</dt>
                  <dd className={cn("font-semibold num", x.tone)}>{x.value}</dd>
                </div>
              ))}
            </dl>
            <dl className="mt-3 grid gap-1.5 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Trips completed</dt>
                <dd className="num">{o.month.tripsCompleted}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Advances paid</dt>
                <dd className="num">{formatMoney(o.month.advancesPaid)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Cost per km</dt>
                <dd className="num">{o.month.costPerKm ? `₹${o.month.costPerKm}` : "Needs KM readings"}</dd>
              </div>
            </dl>
            {o.month.topExpenses.length > 0 && (
              <div className="mt-3 grid gap-1.5">
                <p className="text-xs font-medium text-muted-foreground">Biggest costs</p>
                {o.month.topExpenses.map((e) => {
                  const pct = Number(o.month!.expenses) ? (Number(e.amount) / Number(o.month!.expenses)) * 100 : 0;
                  return (
                    <div key={e.name} className="text-xs">
                      <div className="flex justify-between">
                        <span>{e.name}</span>
                        <span className="num">{formatMoney(e.amount)}</span>
                      </div>
                      <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-inset">
                        <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(2, pct)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        )}

        <Panel title="Recent activity" bodyClassName="p-0" className={cn(!o.month && "lg:col-span-2")}>
          {o.timeline.length ? (
            <ol className="divide-y divide-border">
              {o.timeline.map((t, i) => {
                const Icon = TIMELINE_ICON[t.kind] ?? History;
                const body = (
                  <>
                    <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-inset text-ink-3">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">{t.title}</span>
                      {t.detail && <span className="block truncate text-xs text-muted-foreground">{t.detail}</span>}
                    </span>
                    <time className="shrink-0 text-xs text-muted-foreground num" dateTime={t.at}>
                      {formatWhen(t.at)}
                    </time>
                  </>
                );
                return (
                  <li key={`${t.at}-${i}`}>
                    {t.href ? (
                      <Link href={t.href} className="flex items-center gap-3 px-5 py-2.5 hover:bg-[var(--row-hover)] sm:px-6">
                        {body}
                      </Link>
                    ) : (
                      <div className="flex items-center gap-3 px-5 py-2.5 sm:px-6">{body}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          ) : (
            <EmptyState icon={History} title="Nothing yet" text="Trips, advances, driver changes, fuel and service for this vehicle appear here." />
          )}
        </Panel>
      </div>

      {dialog?.kind === "fuel" && <FuelDialog vehicleId={v.id} onClose={close} />}
      {r && dialog?.kind === "move" && <MoveDialog row={r} move={dialog.move} onClose={close} />}
      {r && dialog?.kind === "position" && <PositionDialog row={r} onClose={close} />}
      {r && dialog?.kind === "load" && r.status === "available" && <LoadDialog row={r} onClose={close} />}
      {dialog?.kind === "advance" && (
        <AdvanceRequestSheet open onOpenChange={(open) => !open && close()} preset={{ driverId: r?.driver?.id, vehicleId: v.id, tripId: r?.trip?.id, type: r?.status === "waiting_unloading" ? "unloading" : "trip" }} />
      )}
    </div>
  );
}
