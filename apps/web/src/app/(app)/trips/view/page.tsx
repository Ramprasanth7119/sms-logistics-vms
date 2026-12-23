"use client";

import { useQuery } from "@tanstack/react-query";
import { INDENT_TYPE_LABELS, RATE_TYPE_LABELS, type TrackResponse, type TripDetail, type VehicleLive } from "@vms/contracts";
import { allowedTripActions, LR_COPY_REQUIRED_MESSAGE, buildTripTimeline, type TripStatus } from "@vms/domain";
import { ArrowLeft, CircleCheck, Circle, MapPin, Pencil, Printer, Radio, Repeat2, Truck, UserRound } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { CONNECTIVITY_STATUS, StatusPill, TRIP_STATUS } from "@/components/common/status";
import { TripLayer, VehiclesLayer } from "@/components/map/layers";
import { MapView, useMapEffect } from "@/components/map/map-view";
import { CustomFieldsList } from "@/components/trips/custom-fields";
import { LrCell } from "@/components/trips/lr-cell";
import { LrCopyPanel } from "@/components/trips/lr-copy-panel";
import { CreateTripDialog } from "@/components/trips/create-trip-dialog";
import { TripForm } from "@/components/trips/trip-form";
import { TripAdvances } from "@/components/trips/trip-advances";
import { DestinationPanel, ReportButtons } from "@/components/trips/destination";
import { TripFinance } from "@/components/trips/trip-finance";
import { ContactDriver } from "@/components/common/contact-driver";
import { AutoCallLog, EtaText, JourneyTrail } from "@/components/trips/journey";
import { formatWhen, OdometerDialog, ProgressBar, ReasonDialog, timeAgo, useTripAction, VehicleDialog } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useIsDesk, useTenantKey } from "@/lib/api/queries";
import { DeskBilling } from "@/components/trips/desk-billing";
import { useCan } from "@/lib/auth/session";
import { tenantTimeZone } from "@/lib/dates";
import { formatKm, formatMoney, formatPhone, formatRegistration } from "@/lib/format";
import { boundsOf } from "@/lib/map";
import { cn } from "@/lib/utils";
import { QueryError } from "@/components/common/query-error";

type Dialog = { kind: "reason"; action: "cancel" | "abort" | "hold" } | { kind: "odometer"; action: "start" | "complete" } | { kind: "vehicle"; mode: "assign" | "swap" } | { kind: "edit" } | { kind: "repeat" } | null;

/** A stop as the Create trip form's place: customer sites and geofences keep their link (arrival detection). */
const stopPlace = (s: TripDetail["stops"][number]) => ({ name: s.name, ref: s.customerSiteId ? `site:${s.customerSiteId}` : s.geofenceId ? `fence:${s.geofenceId}` : null });

function Actions({ trip, open }: { trip: TripDetail; open: (d: Dialog) => void }) {
  const can = useCan();
  const desk = useIsDesk();
  const act = useTripAction(trip);
  const allowed = new Set(allowedTripActions(trip.status as TripStatus));
  const busy = act.isPending;
  const underway = trip.status === "dispatched" || trip.status === "running" || (trip.status === "on_hold" && (trip.heldFromStatus === "running" || trip.heldFromStatus === "dispatched"));
  const buttons: { show: boolean; label: string; onClick: () => void; variant?: "default" | "outline" | "destructive"; disabled?: boolean }[] = [
    { show: allowed.has("schedule") && can("trip.update") && !!trip.plannedDepartureAt, label: "Schedule", onClick: () => act.mutate({ action: "schedule" }) },
    { show: allowed.has("assign") && can("trip.assign"), label: trip.vehicle ? "Change vehicle" : "Assign vehicle", onClick: () => open({ kind: "vehicle", mode: "assign" }), variant: trip.vehicle ? "outline" : "default" },
    { show: allowed.has("dispatch") && can("trip.assign"), label: "Dispatch", onClick: () => act.mutate({ action: "dispatch" }) },
    { show: allowed.has("start") && can("trip.start"), label: "Start trip", onClick: () => open({ kind: "odometer", action: "start" }), variant: trip.status === "dispatched" ? "default" : "outline" },
    { show: allowed.has("arrive") && can("trip.complete"), label: "Mark arrived", onClick: () => act.mutate({ action: "arrive" }) },
    { show: allowed.has("complete") && can("trip.complete"), label: "Complete", disabled: !trip.hasLrCopy, onClick: () => open({ kind: "odometer", action: "complete" }) },
    { show: allowed.has("resume") && can("trip.cancel"), label: "Resume", onClick: () => act.mutate({ action: "resume" }) },
    { show: underway && can("trip.swap_vehicle"), label: "Swap vehicle", onClick: () => open({ kind: "vehicle", mode: "swap" }), variant: "outline" },
    { show: allowed.has("unassign") && can("trip.assign"), label: "Unassign", onClick: () => act.mutate({ action: "unassign" }), variant: "outline" },
    { show: allowed.has("hold") && can("trip.cancel"), label: "Hold", onClick: () => open({ kind: "reason", action: "hold" }), variant: "outline" },
    { show: allowed.has("cancel") && can("trip.cancel"), label: "Cancel trip", onClick: () => open({ kind: "reason", action: "cancel" }), variant: "destructive" },
    { show: allowed.has("abort") && can("trip.cancel"), label: "Abort", onClick: () => open({ kind: "reason", action: "abort" }), variant: "destructive" },
  ];
  return (
    <div className="flex flex-wrap gap-2 print:hidden">
      {buttons
        .filter((b) => b.show)
        .map((b) => (
          <Button key={b.label} size="sm" variant={b.variant ?? "default"} disabled={busy || b.disabled} title={b.disabled ? LR_COPY_REQUIRED_MESSAGE : undefined} onClick={b.onClick}>
            {b.label}
          </Button>
        ))}
      {allowed.has("complete") && can("trip.complete") && !trip.hasLrCopy && (
        <p className="w-full text-sm text-muted-foreground">
          Add the LR copy first, then complete the trip. <a href="#lr-copy" className="font-medium text-brand underline">Go to LR copy</a>
        </p>
      )}
      {can("trip.update") && !["completed", "cancelled", "aborted"].includes(trip.status) && (
        <Button size="sm" variant="secondary" onClick={() => open({ kind: "edit" })}>
          <Pencil aria-hidden /> Edit
        </Button>
      )}
      {can("trip.create") && can("trip.assign") && !desk && trip.stops.length >= 2 && (
        <Button size="sm" variant="secondary" onClick={() => open({ kind: "repeat" })}>
          <Repeat2 aria-hidden /> Repeat trip
        </Button>
      )}
      <ReportButtons trip={trip} />
      <Button size="sm" variant="secondary" onClick={() => window.print()}>
        <Printer aria-hidden /> Print
      </Button>
    </div>
  );
}

function FitTrip({ trip, track }: { trip: TripDetail; track: TrackResponse | undefined }) {
  const points = useMemo(
    () => [
      ...trip.stops.filter((s) => s.latitude !== null).map((s) => ({ lat: s.latitude!, lng: s.longitude! })),
      ...(track?.points ?? []).map((p) => ({ lat: p.latitude, lng: p.longitude })),
      ...(trip.live ? [{ lat: trip.live.latitude, lng: trip.live.longitude }] : []),
    ],
    [trip, track],
  );
  const [fitted, setFitted] = useState(false);
  useMapEffect(
    (map) => {
      const b = boundsOf(points);
      if (!b || fitted) return;
      map.fitBounds(b, { padding: 50, maxZoom: 13, duration: 0 });
      setFitted(true);
    },
    [points],
  );
  return null;
}

function Detail({ id }: { id: string }) {
  const tenant = useTenantKey();
  const desk = useIsDesk();
  const [dialog, setDialog] = useState<Dialog>(null);
  const trip = useQuery({
    queryKey: [tenant, "trip", id],
    queryFn: () => api<TripDetail>(`/trips/${id}`),
    refetchInterval: (q) => (["running", "dispatched"].includes(q.state.data?.status ?? "") ? 20_000 : false),
  });
  const t = trip.data;
  const track = useQuery({
    queryKey: [tenant, "trip", id, "track"],
    queryFn: () => api<TrackResponse>(`/trips/${id}/track`),
    enabled: !!t && !!t.startedAt && !desk,
    refetchInterval: t?.status === "running" ? 60_000 : false,
    retry: false,
  });

  if (trip.isError && !trip.data) return <QueryError query={trip} what="Trip" />;

  if (trip.isLoading) return <Skeleton className="h-[30rem] rounded-2xl" />;
  if (!t) return <EmptyState icon={Truck} title="Trip not found" text="It may have been removed, or you do not have access to it." />;

  const liveVehicle: VehicleLive[] =
    t.live && t.vehicle
      ? [
          {
            vehicleId: t.vehicle.id,
            registrationNumber: t.vehicle.registrationNumber,
            vehicleType: "",
            vendor: t.vendor,
            driver: null,
            trip: null,
            latitude: t.live.latitude,
            longitude: t.live.longitude,
            speedKph: t.live.speedKph,
            heading: t.live.heading,
            ignition: null,
            motion: (t.live.speedKph ?? 0) >= 5 ? "moving" : "stopped",
            motionSince: t.live.lastAt,
            connectivity: t.live.connectivity,
            lastAt: t.live.lastAt,
            fuelLevelPct: null,
            odometerKm: null,
            displayStatus: t.live.connectivity === "offline" ? "offline" : (t.live.speedKph ?? 0) >= 5 ? "running" : "idle",
            overspeed: false,
            geofences: [],
            simulated: false,
          },
        ]
      : [];

  return (
    <>
      <div className="mb-3 print:hidden">
        <Link href="/trips" className="inline-flex h-9 items-center gap-1.5 rounded-full text-sm text-ink-3 hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Trips
        </Link>
      </div>

      <section className="vms-card mb-3 p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl leading-[1.15] font-medium tracking-[-0.01em] sm:text-[1.75rem]">{t.code}</h1>
              <StatusPill styles={TRIP_STATUS} value={t.status} />
              {t.status === "running" && t.journey && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs">
                  <EtaText journey={t.journey} planAt={t.expectedArrivalAt} />
                </span>
              )}
              {t.status === "on_hold" && t.closeReason && <span className="text-sm text-ink-3">({t.closeReason})</span>}
            </div>
            <p className="mt-1.5 text-sm text-ink-3">
              {t.origin.name} → {t.destination.name}
              {t.customer && ` · ${t.customer.name}`} · {t.vendor.name}
              {t.branch && ` · ${t.branch.name}`}
            </p>
            <p className="mt-1 text-[0.8125rem] text-ink-3">
              <LrCell trip={t} className="text-[0.8125rem]" /> · E-way bill {t.ewayBillNumber ?? "—"} · {INDENT_TYPE_LABELS[t.indentType]} indent
              {t.thirdParty && " · 3PL (external client)"}
            </p>
          </div>
          <Actions trip={t} open={setDialog} />
        </div>
      </section>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:items-start">
        <div className="grid gap-3">
          <section className="vms-card overflow-hidden p-2 print:hidden">
            <MapView className="h-[23.75rem]" basemapSwitch>
              <TripLayer stops={t.stops} track={track.data?.points ?? []} />
              <VehiclesLayer vehicles={liveVehicle} />
              <FitTrip trip={t} track={track.data} />
            </MapView>
            {t.live && (
              <div className="flex flex-wrap items-center gap-3 px-4 pt-3 pb-2 text-sm">
                <StatusPill styles={CONNECTIVITY_STATUS} value={t.live.connectivity} />
                <span className="num">{t.live.speedKph !== null ? `${Math.round(t.live.speedKph)} km/h` : "—"}</span>
                <span className="text-ink-3">position {timeAgo(t.live.lastAt)}</span>
                {track.data && <span className="ml-auto text-ink-3">GPS distance so far <span className="num">{track.data.distanceKm.toFixed(1)} km</span></span>}
              </div>
            )}
          </section>

          <Panel title="Stops" description={t.status === "running" ? "Arrivals are recorded automatically from GPS when the vehicle reaches a stop." : undefined}>
            <ol className="relative grid gap-4">
              {t.stops.map((s, i) => {
                const done = !!s.departedAt || (s.kind === "drop" && !!s.arrivedAt);
                const Icon = done ? CircleCheck : s.arrivedAt ? MapPin : Circle;
                return (
                  <li key={s.id} className="flex gap-3">
                    <Icon className={cn("mt-0.5 size-5 shrink-0", done ? "text-status-good" : s.arrivedAt ? "text-brand" : "text-ink-4")} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {s.name} <span className="font-normal text-muted-foreground">· {i === 0 ? "pickup" : s.kind === "drop" ? "drop" : "waypoint"}</span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {[s.address, s.plannedAt && `planned ${formatWhen(s.plannedAt)}`, s.arrivedAt && `arrived ${formatWhen(s.arrivedAt)}${s.arrivalSource === "gps" ? " (GPS)" : ""}`, s.kind === "drop" && s.unloadStartedAt && `unloading ${formatWhen(s.unloadStartedAt)}${s.unloadFinishedAt ? ` to ${formatWhen(s.unloadFinishedAt)}` : " (in progress)"}`, s.departedAt && `left ${formatWhen(s.departedAt)}`]
                          .filter(Boolean)
                          .join(" · ") || "—"}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </Panel>

          <Panel title="Stages" description="Each step of the trip: the status it reached, when, and who did it. Oldest first.">
            {buildTripTimeline(t.events).length === 0 && (
              <p className="text-sm text-muted-foreground">No stage history yet. Stages are recorded from the next status change; trips imported from Excel start with none.</p>
            )}
            <ol className="grid gap-3">
              {buildTripTimeline(t.events).map((e) => (
                <li key={e.id} className="grid grid-cols-[6.875rem_minmax(0,1fr)] gap-3 text-sm">
                  <span className="num text-[0.8125rem] text-ink-3">{formatWhen(e.at)}</span>
                  <span>
                    {e.status && (
                      <>
                        <StatusPill styles={TRIP_STATUS} value={e.status} />{" "}
                      </>
                    )}
                    {e.label}
                    {e.reason && <span className="text-muted-foreground"> · {e.reason}</span>}
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      · {e.by === "GPS" ? (
                        <>
                          <Radio className="inline size-3" aria-hidden /> GPS
                        </>
                      ) : (
                        e.by
                      )}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </Panel>
        </div>

        <div className="grid gap-3">
          <Panel title="Vehicle and driver">
            {t.vehicle ? (
              <div className="grid gap-3 text-sm">
                <Link href={`/vehicles/view?id=${t.vehicle.id}`} className="flex items-center gap-2 font-medium hover:underline">
                  <Truck className="size-4 text-muted-foreground" aria-hidden /> {formatRegistration(t.vehicle.registrationNumber)}
                </Link>
                <p className="flex flex-wrap items-center gap-2">
                  <UserRound className="size-4 text-muted-foreground" aria-hidden /> {t.driver?.name ?? "No driver"}
                  {t.driver?.phone && <span className="text-muted-foreground tabular-nums">{formatPhone(t.driver.phone)}</span>}
                  {["assigned", "dispatched", "running"].includes(t.status) && (
                    <ContactDriver
                      driver={t.driver}
                      trip={{ code: t.code, origin: t.origin.short ?? t.origin.name, destination: t.destination.short ?? t.destination.name, truck: formatRegistration(t.vehicle.registrationNumber) }}
                      className="sm:ml-auto"
                    />
                  )}
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No vehicle assigned yet.</p>
            )}
            {t.segments.length > 1 && (
              <div className="mt-4 border-t border-border pt-3">
                <p className="mb-2 flex items-center gap-1.5 text-[0.8125rem] font-medium text-ink-3">
                  <Repeat2 className="size-3.5" aria-hidden /> Vehicles on this trip
                </p>
                <ol className="grid gap-2 text-sm">
                  {t.segments.map((s) => (
                    <li key={s.id}>
                      <span className="font-medium">{formatRegistration(s.vehicle.registrationNumber)}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        · {formatWhen(s.startsAt)} → {s.endsAt ? formatWhen(s.endsAt) : "now"}
                        {s.gpsDistanceKm && ` · ${s.gpsDistanceKm} km`}
                      </span>
                      {s.endReason && s.endReason !== "Trip completed" && <p className="text-xs text-muted-foreground">{s.endReason}</p>}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </Panel>

          <div id="lr-copy" className="scroll-mt-24">
            <LrCopyPanel tripId={t.id} />
          </div>

          {t.status === "running" && t.journey && (
            <Panel title="Journey">
              <div className="grid gap-3 text-sm">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-base font-semibold">{t.journey.headline}</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {t.journey.source === "gps" ? "From GPS" : "Estimated automatically"}
                  </span>
                </p>
                <ProgressBar value={t.journey.progressPct} className="h-2" />
                <p className="flex flex-wrap justify-between gap-2 text-muted-foreground">
                  <span className="tabular-nums">{t.journey.remainingKm} km to go of {t.journey.totalKm} km</span>
                  <EtaText journey={t.journey} planAt={t.expectedArrivalAt} />
                </p>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-md bg-muted/40 p-3 text-xs sm:grid-cols-3">
                  {[
                    ["Left pickup", formatWhen(t.startedAt)],
                    ["Planned arrival", t.expectedArrivalAt ? formatWhen(t.expectedArrivalAt) : "—"],
                    ...(t.journey.etaAt ? [["Estimated arrival", formatWhen(t.journey.etaAt)]] : []),
                    ["Pace", t.journey.behindMinutes > 0 ? `Running late by ${Math.floor(t.journey.behindMinutes / 60)} h ${t.journey.behindMinutes % 60} min` : !t.expectedArrivalAt ? "—" : t.journey.etaAt && t.journey.etaAt > t.expectedArrivalAt ? "May arrive late" : "On time"],
                    ...(t.journey.averageKph !== null ? [["Average speed", `${t.journey.averageKph} km/h`]] : []),
                    ["Last updated", trip.dataUpdatedAt ? new Date(trip.dataUpdatedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: tenantTimeZone() }) : "—"],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="font-medium tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
                {t.journey.behindMinutes > 0 && t.driver?.phone && <AutoCallLog name={t.driver.name} place={t.journey.near ?? t.journey.nextTown ?? t.journey.headline} />}
                <JourneyTrail journey={t.journey} origin={t.origin.short ?? t.origin.name} destination={t.destination.short ?? t.destination.name} />
              </div>
            </Panel>
          )}

          <DestinationPanel trip={t} />

          {!desk && !["cancelled"].includes(t.status) && <TripAdvances trip={t} />}

          {desk ? <DeskBilling trip={t} /> : <TripFinance trip={t} />}

          <Panel title="Progress">
            <div className="grid gap-3 text-sm">
              {(() => {
                const pct = t.progressPct ?? t.journey?.progressPct ?? (["arrived", "completed"].includes(t.status) ? 100 : 0);
                return (
                  <div className="flex items-center gap-3">
                    <ProgressBar value={pct} className="h-4" />
                    <span className="num shrink-0 text-sm font-medium">{pct}%</span>
                  </div>
                );
              })()}
              <dl className="grid grid-cols-2 gap-3">
                <div>
                  <dt className="text-[0.8125rem] text-ink-3">Planned departure</dt>
                  <dd className="num">{formatWhen(t.plannedDepartureAt)}</dd>
                </div>
                <div>
                  <dt className="text-[0.8125rem] text-ink-3">Started</dt>
                  <dd className="num">{formatWhen(t.startedAt)}</dd>
                </div>
                <div>
                  <dt className="text-[0.8125rem] text-ink-3">Expected arrival</dt>
                  <dd className="num">{formatWhen(t.expectedArrivalAt)}</dd>
                </div>
                <div>
                  <dt className="text-[0.8125rem] text-ink-3">{t.arrivedAt ? "Arrived" : "Estimated arrival"}</dt>
                  <dd className="num font-medium">{formatWhen(t.arrivedAt ?? t.etaAt)}</dd>
                </div>
                <div>
                  <dt className="text-[0.8125rem] text-ink-3">Distance (planned)</dt>
                  <dd className="num">{t.estimatedDistanceKm ? formatKm(t.estimatedDistanceKm) : "—"}</dd>
                </div>
                <div>
                  <dt className="text-[0.8125rem] text-ink-3">{t.actualDistanceKm ? `Distance (${t.distanceSource === "gps" ? "GPS" : "odometer"})` : "To go"}</dt>
                  <dd className="num">{t.actualDistanceKm ? formatKm(t.actualDistanceKm) : t.remainingKm !== null ? `${Math.round(t.remainingKm)} km` : "—"}</dd>
                </div>
              </dl>
            </div>
          </Panel>

          <Panel title="Cargo and income">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div className="col-span-2">
                <dt className="text-[0.8125rem] text-ink-3">Cargo</dt>
                <dd>{t.cargoDescription ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] text-ink-3">Weight</dt>
                <dd className="num">{t.cargoWeightTonnes ? `${t.cargoWeightTonnes} t` : "—"}</dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] text-ink-3">Packages</dt>
                <dd className="num">{t.packages ?? "—"}</dd>
              </div>
              {!desk && (
                <>
                  <div>
                    <dt className="text-[0.8125rem] text-ink-3">Rate</dt>
                    <dd>{t.rateType ? `${formatMoney(t.rateAmount)} ${RATE_TYPE_LABELS[t.rateType].toLowerCase()}` : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-[0.8125rem] text-ink-3">{t.status === "completed" ? "Income" : "Expected income"}</dt>
                    <dd className="num font-semibold">{formatMoney(t.incomeAmount)}</dd>
                  </div>
                </>
              )}
            </dl>
            {t.notes && <p className="mt-3 border-t border-border pt-3 text-sm text-muted-foreground">{t.notes}</p>}
          </Panel>

          {/* trips cached offline before extra fields existed have none */}
          {(t.customFields ?? []).length > 0 && (
            <Panel title="More details">
              <CustomFieldsList fields={t.customFields} />
            </Panel>
          )}
        </div>
      </div>

      {dialog?.kind === "reason" && <ReasonDialog trip={t} action={dialog.action} onClose={() => setDialog(null)} />}
      {dialog?.kind === "odometer" && <OdometerDialog trip={t} action={dialog.action} onClose={() => setDialog(null)} />}
      {dialog?.kind === "vehicle" && <VehicleDialog trip={t} mode={dialog.mode} onClose={() => setDialog(null)} />}
      {dialog?.kind === "edit" && <TripForm open onOpenChange={(o) => !o && setDialog(null)} trip={t} />}
      {dialog?.kind === "repeat" && (
        <CreateTripDialog
          open
          onClose={() => setDialog(null)}
          repeat={{
            customerId: t.customer?.id ?? "",
            thirdParty: !!t.thirdParty,
            indentType: t.indentType ?? "actual",
            origin: stopPlace(t.stops[0]!),
            destination: stopPlace(t.stops[t.stops.length - 1]!),
          }}
        />
      )}
    </>
  );
}

function TripView() {
  const id = useSearchParams().get("id");
  if (!id) return <EmptyState icon={Truck} title="No trip selected" text="Open a trip from the board." />;
  return <Detail id={id} />;
}

export default function TripViewPage() {
  return (
    <Suspense>
      <TripView />
    </Suspense>
  );
}
