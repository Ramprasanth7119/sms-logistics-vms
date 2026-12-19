"use client";

import type { TripListItem } from "@vms/contracts";
import { AlertTriangle, ArrowRight, FileCheck2, MapPin, Phone, Timer, Truck, UserRound } from "lucide-react";
import Link from "next/link";
import { StatusPill, TONE, TRIP_STATUS } from "@/components/common/status";
import { AutoCallNote } from "@/components/trips/journey";
import { LrCell } from "@/components/trips/lr-cell";
import { reachedLine } from "@/components/trips/destination";
import { PaymentPill } from "@/components/trips/trip-finance";
import { formatWhen, ProgressBar } from "@/components/trips/trip-ui";
import { formatMoney, formatPhone, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

export type View = "active" | "upcoming" | "history";

/** Board columns (shared by the header and every row). Under 1440 px, departure folds into the ETA cell. */
export const BOARD_COLS =
  "xl:max-[1439px]:grid-cols-[10.5rem_minmax(8rem,1fr)_5.5rem_minmax(8rem,11rem)_minmax(8.5rem,10rem)] min-[1440px]:grid-cols-[10.5rem_minmax(0,1fr)_4.5rem_5rem_minmax(9rem,12rem)_minmax(8.5rem,11.75rem)]";

export const WIDE = "hidden min-[1440px]:block";

export const COMPACT = "min-[1440px]:hidden";

/** "Near destination" when a running trip has covered 90 % or has under 25 km to go. */
export const nearDestination = (t: TripListItem) =>
  t.status === "running" &&
  ((t.progressPct ?? 0) >= 90 ||
    (t.remainingKm !== null && t.remainingKm <= 25));

/**
 * Row marker by state, a 4px rounded bar at the row's left edge (not a whole-row wash, so ten
 * marked rows do not turn the list orange): in transit (orange), near destination (amber),
 * delivered (green), on hold or aborted (red).
 */
export function rowTone(t: TripListItem): string {
  if (nearDestination(t)) return "before:bg-status-warning";
  if (t.status === "running") return "before:bg-brand";
  if (t.status === "arrived" || t.status === "completed") return "before:bg-status-good";
  if (t.status === "on_hold" || t.status === "aborted") return "before:bg-status-critical";
  return "";
}

/** "Near destination" shown as a status pill of its own. */
const NEAR_STATUS = { near: { label: "Near destination", icon: Timer, cls: TONE.warning } };

export function Place({ name, full }: { name: string; full: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1" title={full}>
      <MapPin
        className="size-3.5 shrink-0 text-ink-3"
        aria-hidden
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** The row is itself a link, so the call button is a button (an anchor inside an anchor is invalid). */
function CallBtn({ driver }: { driver: { name: string; phone: string | null } }) {
  if (!driver.phone) return null;
  return (
    <button
      type="button"
      aria-label={`Call driver ${driver.name}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        window.location.href = `tel:${driver.phone!.replace(/[^\d+]/g, "")}`;
      }}
      className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card px-1.5 text-xs font-medium text-foreground hover:bg-muted"
    >
      <Phone className="size-3 text-primary" aria-hidden />
      Call
    </button>
  );
}

/** One row of the board: departures and arrivals at a glance. */
export function BoardRow({ t, view }: { t: TripListItem; view: View }) {
  const near = nearDestination(t);
  const s = TRIP_STATUS[t.status]!;
  const pill = near ? <StatusPill styles={NEAR_STATUS} value="near" /> : <StatusPill styles={TRIP_STATUS} value={t.status} label={s.label} />;
  const arrived =
    t.arrivedAt ?? (t.status === "completed" ? t.completedAt : null);
  const eta =
    t.status === "running"
      ? (t.etaAt ?? t.expectedArrivalAt)
      : (arrived ?? t.expectedArrivalAt);
  const journey = t.status === "running" ? t.journey : null;
  const totalKm =
    Number(t.actualDistanceKm ?? t.estimatedDistanceKm ?? 0) || null;
  const pct =
    t.progressPct ?? journey?.progressPct ?? (arrived ? 100 : t.status === "running" ? null : 0);
  const remainingKm = t.remainingKm ?? journey?.remainingKm ?? null;
  const canCall = ["assigned", "dispatched", "running"].includes(t.status);
  const alertsOpen = t.openAlerts ?? 0;
  return (
    <Link
      href={`/trips/view?id=${t.id}`}
      data-testid="trip-row"
      className={cn(
        "vms-card vms-interactive relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 rounded-[24px] py-3.5 pr-4 pl-6",
        "before:absolute before:inset-y-4 before:left-2 before:w-1 before:rounded-full",
        BOARD_COLS,
        rowTone(t),
      )}
    >
      {/* Vehicle, then the LR (the trip number is on the trip page) */}
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold">
          <Truck className="size-4 shrink-0 text-ink-3" aria-hidden />
          <span className="truncate">
            {t.vehicle ? (
              formatRegistration(t.vehicle.registrationNumber)
            ) : (
              <span className="font-normal text-muted-foreground">No vehicle</span>
            )}
          </span>
        </p>
        <p className="truncate text-[13px] text-ink-3">
          {t.vendor.name}
          {t.swapped && " · swapped"}
        </p>
        <div className="flex flex-wrap items-center gap-x-2">
          <LrCell trip={t} />
          {t.hasLrCopy && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-status-good" title="LR copy uploaded">
              <FileCheck2 className="size-3.5" aria-hidden /> LR copy
            </span>
          )}
          {t.indentType === "additional" && <span className="text-xs font-medium text-ink-3">Additional</span>}
          {t.thirdParty === true && <span className="text-xs font-medium text-ink-3">3PL</span>}
        </div>
        {alertsOpen > 0 && (
          <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-status-warning">
            <AlertTriangle className="size-3.5" aria-hidden />
            {alertsOpen} alert{alertsOpen === 1 ? "" : "s"}
          </p>
        )}
      </div>

      {/* Status first on phones */}
      <div className="flex items-center justify-end xl:hidden">{pill}</div>

      {/* Route: short names, full ones on hover */}
      <div className="min-w-0 max-xl:col-span-2">
        <p className="flex min-w-0 items-center gap-2 text-[15px] font-semibold text-foreground">
          <Place name={t.origin.short ?? t.origin.name} full={t.origin.name} />
          <ArrowRight
            className="size-3.5 shrink-0 text-ink-3"
            aria-hidden
          />
          <Place
            name={t.destination.short ?? t.destination.name}
            full={t.destination.name}
          />
        </p>
        <p className="mt-0.5 truncate text-[13px] text-ink-3">
          {[
            t.customer?.name,
            t.stopCount > 2
              ? `${t.stopCount - 2} stop${t.stopCount > 3 ? "s" : ""} on the way`
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || "—"}
        </p>
        {reachedLine(t) && <p className="mt-0.5 truncate text-xs font-medium text-status-good">{reachedLine(t)}</p>}
      </div>

      {/* Departure */}
      <div className={cn("num text-[13px] xl:text-center", WIDE)}>
        <p className="font-medium">
          {formatWhen(t.startedAt ?? t.plannedDepartureAt)}
        </p>
      </div>

      {/* ETA / arrival */}
      <div className="num text-[13px] max-xl:text-right xl:text-center">
        <p className={cn("font-medium", near && "text-status-warning")}>
          {formatWhen(eta)}
        </p>
        {journey && t.expectedArrivalAt && journey.behindMinutes > 0 ? (
          <p className="text-xs text-muted-foreground">plan {formatWhen(t.expectedArrivalAt)}</p>
        ) : (
          <p className="text-xs text-muted-foreground xl:hidden">
            {arrived ? "Arrived" : "ETA"}
          </p>
        )}
        <p className={cn("text-xs text-muted-foreground", COMPACT)}>
          {t.startedAt ? "Dep" : "Plan"}{" "}
          {formatWhen(t.startedAt ?? t.plannedDepartureAt)}
        </p>
      </div>

      {/* Progress / history figures */}
      <div className="min-w-0 max-xl:col-span-2">
        {view === "history" ? (
          <p className="num text-[13px]">
            {t.actualDistanceKm
              ? `${Number(t.actualDistanceKm).toFixed(0)} km`
              : "—"}
            {t.incomeAmount !== null && (
              <span className="text-muted-foreground">
                {" "}
                · {formatMoney(t.incomeAmount)}
              </span>
            )}
            {t.status === "completed" && <PaymentPill billing={t.billing} className="mt-1 flex w-fit" />}
          </p>
        ) : (
          <>
            <p className="num flex justify-between text-xs text-ink-3">
              <span>{pct !== null ? `${pct}%` : "—"}</span>
              {remainingKm !== null && t.status === "running" && (
                <span>{Math.round(remainingKm)} km to go</span>
              )}
            </p>
            <ProgressBar
              value={pct}
              className="mt-1.5 h-2"
              fill={near ? "bg-status-warning" : arrived ? "bg-status-good" : "bg-brand"}
            />
            {journey ? (
              <>
                <p className="mt-1 flex items-center gap-1 truncate text-xs font-medium text-foreground" title={journey.headline}>
                  <MapPin className="size-3 shrink-0 text-primary" aria-hidden />
                  {journey.headline}
                </p>
                {canCall && t.driver?.phone && journey.behindMinutes > 0 && <AutoCallNote name={t.driver.name} place={journey.near ?? journey.nextTown ?? journey.headline} />}
              </>
            ) : (
              <p className="num mt-1 text-xs text-ink-3">
                {totalKm ? `${Math.round(totalKm)} km` : "—"}
              </p>
            )}
          </>
        )}
      </div>

      {/* Phones: driver under the progress (the status column is hidden there). */}
      {t.driver && (
        <p className="col-span-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground xl:hidden">
          <UserRound className="size-3.5 shrink-0" aria-hidden />
          <span>{t.driver.name}</span>
          {t.driver.phone && (
            <span className="tabular-nums">
              · {formatPhone(t.driver.phone)}
            </span>
          )}
          {canCall && <CallBtn driver={t.driver} />}
        </p>
      )}

      {/* Status, then the driver: name and phone */}
      <div className="hidden min-w-0 xl:block">
        {pill}
        {t.driver ? (
          <>
            <p className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <UserRound className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{t.driver.name}</span>
            </p>
            {t.driver.phone && (
              <p className="num flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <Phone className="size-3.5 shrink-0" aria-hidden />
                  {formatPhone(t.driver.phone)}
                </span>
                {canCall && <CallBtn driver={t.driver} />}
              </p>
            )}
          </>
        ) : (
          <p className="mt-1.5 text-xs text-muted-foreground">No driver</p>
        )}
      </div>
    </Link>
  );
}
