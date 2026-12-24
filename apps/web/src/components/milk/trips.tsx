"use client";

import { Clock, MapPinned, OctagonPause, Route as RouteIcon, Truck } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import type { FleetView } from "@/lib/milk/engine";
import { DAY_MS } from "@/lib/milk/generate";
import { geofence } from "@/lib/milk/geo";
import { routePerformance } from "@/lib/milk/route-performance";
import { odometerCheck, tripPoints } from "@/lib/milk/tankers";
import type { LoadEvidence, Trip, TripEvent, TripStatus } from "@/lib/milk/types";
import { Facts, MilkDetail, More, RowButton } from "./milk-detail";
import { CLIENT_NAME, dayTime, duration, hhmm, LINK, nf, Pill, TD, TDR, TH, THR } from "./milk-ui";

const STATUS: Record<TripStatus, { label: string; tone: string }> = {
  planned: { label: "Planned", tone: "tone-neutral" },
  in_transit: { label: "On the way", tone: "tone-moving" },
  delayed: { label: "Delayed", tone: "tone-warning" },
  completed: { label: "Completed", tone: "tone-good" },
};
const PROOF: Record<LoadEvidence, { label: string; tone: string }> = {
  plant_confirmation: { label: "Plant confirmed", tone: "tone-good" },
  driver_confirmation: { label: "Driver confirmed", tone: "tone-info" },
  trip_assignment: { label: "Trip plan only", tone: "tone-neutral" },
  gps_only: { label: "Unverified (GPS only)", tone: "tone-warning" },
};
const SOURCE: Record<TripEvent["source"], string> = { gps: "GPS", plant: "Plant", driver: "Driver", system: "System" };

function eventText(e: TripEvent): string {
  const place = e.geofenceId ? geofence(e.geofenceId).name : "";
  switch (e.kind) {
    case "geofence_enter":
      return `Entered ${place}`;
    case "geofence_exit":
      return `Left ${place}`;
    case "loading_start":
      return `Loading started at ${place}`;
    case "loading_confirmed":
      return `Loading confirmed${place ? ` at ${place}` : ""}`;
    case "unloading_confirmed":
      return `Unloading confirmed at ${place}`;
    case "stoppage":
      return `Halt of ${e.minutes ?? 0} min`;
    case "route_deviation":
      return "Route deviation";
  }
}

const delayText = (m: number) => (m > 0 ? `+${duration(m)}` : m < 0 ? `${duration(-m)} early` : "On time");

type Range = "1" | "2" | "7" | "30";
type Filter = "all" | TripStatus;
const PAGE = 15;

/** The milk vehicles' demo trips, planned against actual, and how each route performs. Not the trips on Trips and Sheet. */
export function MilkTrips({ view }: { view: FleetView }) {
  const [range, setRange] = useState<Range>("7");
  const [client, setClient] = useState("all");
  const [status, setStatus] = useState<Filter>("all");
  const [routeId, setRouteId] = useState("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [openId, setOpenId] = useState<string | null>(null);
  const threshold = view.settings.delayThresholdMin;

  const scoped = useMemo(() => {
    const from = view.today0 - (range === "2" ? 1 : Number(range) - 1) * DAY_MS;
    const to = view.today0 + (range === "2" ? 0 : DAY_MS);
    return view.trips.filter((t) => {
      const d = Date.parse(t.plannedDeparture);
      return d >= from && d < to && (client === "all" || t.clientId === client) && (routeId === "all" || t.routeId === routeId);
    });
  }, [view, range, client, routeId]);
  const route = (id: string) => view.ds.routes.find((r) => r.id === id)!;
  const reg = (id: string) => view.vehicleById.get(id)?.registration ?? id;
  const driver = (id: string) => view.ds.drivers.find((d) => d.id === id)?.name ?? "—";
  const needle = q.trim().toLowerCase();
  const rows = scoped
    .filter((t) => (status === "all" || t.status === status) && (!needle || `${reg(t.vehicleId)} ${t.id} ${route(t.routeId).name} ${driver(t.driverId)}`.toLowerCase().includes(needle)))
    .sort((a, b) => b.plannedDeparture.localeCompare(a.plannedDeparture));

  const arrived = scoped.filter((t) => t.actualArrival);
  const late = arrived.filter((t) => t.delayMinutes >= threshold).length;
  const halts = scoped.reduce((s, t) => s + t.stoppages.filter((x) => !x.explained && x.minutes >= view.settings.stoppageThresholdMin).length, 0);
  const deviations = scoped.filter((t) => t.deviationKm > 0).length;
  let loaded = 0;
  let empty = 0;
  for (const t of scoped) {
    for (const l of [t.actualArrival ? t.legs[0] : undefined, t.actualReturn ? t.legs[1] : undefined]) {
      if (l?.kind === "loaded") loaded += l.km;
      else if (l) empty += l.km;
    }
  }
  const performance = routePerformance(scoped, threshold, view.ds.routes);
  const trip = openId ? view.trips.find((t) => t.id === openId) : undefined;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <SummaryStrip
        items={[
          { label: "Trips", value: scoped.length, icon: Truck, tone: "brand" },
          { label: "On-time arrival", value: arrived.length ? `${Math.round(((arrived.length - late) / arrived.length) * 100)}%` : "—", icon: Clock, tone: "info" },
          { label: "Late trips", value: late, icon: Clock, tone: late ? "warn" : "good" },
          { label: "Unexplained halts", value: halts, icon: OctagonPause, tone: halts ? "warn" : "good" },
          { label: "Route deviations", value: deviations, icon: RouteIcon, tone: deviations ? "warn" : "good" },
          { label: "Loaded share of km", value: loaded + empty ? `${Math.round((loaded / (loaded + empty)) * 100)}%` : "—", icon: MapPinned, tone: "info" },
        ]}
      />
      <Panel title="Milk trips" description="Demo trips of the milk vehicles. Real Milk trips are under Trips and Sheet." bodyClassName="p-0">
        <div className="grid gap-3 px-5 pb-3 sm:px-6">
          <div className="overflow-x-auto">
            <FilterChips
              label="Days"
              scrollOnPhone
              value={range}
              onChange={setRange}
              options={[
                { value: "1", label: "Today" },
                { value: "2", label: "Yesterday" },
                { value: "7", label: "7 days" },
                { value: "30", label: "30 days" },
              ]}
            />
          </div>
          <div className="overflow-x-auto">
            <FilterChips
              label="Status"
              scrollOnPhone
              value={status}
              onChange={setStatus}
              options={[{ value: "all", label: "All", count: scoped.length }, ...(Object.keys(STATUS) as TripStatus[]).map((s) => ({ value: s, label: STATUS[s].label, count: scoped.filter((t) => t.status === s).length }))]}
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search vehicle, trip or driver" aria-label="Search vehicle, trip or driver" />
            <NativeSelect
              value={client}
              aria-label="Client"
              onChange={(e) => {
                setClient(e.target.value);
                setRouteId("all");
              }}
            >
              <option value="all">All clients</option>
              {Object.entries(CLIENT_NAME).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect value={routeId} onChange={(e) => setRouteId(e.target.value)} aria-label="Route">
              <option value="all">All routes</option>
              {view.ds.routes
                .filter((r) => client === "all" || r.clientId === client)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </NativeSelect>
          </div>
        </div>
        {rows.length === 0 ? (
          <EmptyState icon={Truck} title="No trips" text="No trip matches these filters." />
        ) : (
          <DataTable
            head={
              <>
                <th className={TH}>Vehicle</th>
                <th className={TH}>Route</th>
                <th className={TH}>Left (plan / actual)</th>
                <th className={TH}>Arrival (plan / actual)</th>
                <th className={THR}>Delay</th>
                <th className={THR}>Km</th>
                <th className={TH}>Load proof</th>
                <th className={TH}>Status</th>
              </>
            }
          >
            {rows.slice(0, shown).map((t) => (
              <tr key={t.id}>
                <td className={TD}>
                  <RowButton onClick={() => setOpenId(t.id)}>{reg(t.vehicleId)}</RowButton>
                  <span className="block text-xs text-ink-3">{t.id}</span>
                </td>
                <td className={TD}>{route(t.routeId).name}</td>
                <td className={`num ${TD}`}>
                  <span className="text-ink-3">{dayTime(t.plannedDeparture)}</span> / {t.actualDeparture ? hhmm(t.actualDeparture) : "—"}
                </td>
                <td className={`num ${TD}`}>
                  <span className="text-ink-3">{hhmm(t.plannedArrival)}</span> / {t.actualArrival ? hhmm(t.actualArrival) : t.eta ? `ETA ${hhmm(t.eta)}` : "—"}
                </td>
                <td className={TDR}>{t.status === "planned" ? "—" : delayText(t.delayMinutes)}</td>
                <td className={TDR}>{nf(t.gpsKm)}</td>
                <td className={TD}>
                  <Pill tone={PROOF[t.legs[0]!.evidence].tone}>{PROOF[t.legs[0]!.evidence].label}</Pill>
                </td>
                <td className={TD}>
                  <Pill tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Pill>
                </td>
              </tr>
            ))}
          </DataTable>
        )}
        <More shown={shown} total={rows.length} onMore={() => setShown(shown + PAGE)} />
      </Panel>

      <Panel title="Route performance" description="Average actual journey against the standard time, arrived trips of the days above." bodyClassName="p-0">
        <DataTable
          head={
            <>
              <th className={TH}>Route</th>
              <th className={TH}>Corridor</th>
              <th className={THR}>Trips</th>
              <th className={THR}>Average (h)</th>
              <th className={THR}>Standard (h)</th>
              <th className={THR}>Late</th>
            </>
          }
        >
          {performance.map((r) => (
            <tr key={r.routeId}>
              <td className={`${TD} font-medium`}>{r.name}</td>
              <td className={`${TD} text-ink-3`}>{r.corridor}</td>
              <td className={TDR}>{r.trips}</td>
              <td className={TDR}>{r.avgHours}</td>
              <td className={TDR}>{r.standardHours}</td>
              <td className={TDR}>
                <Pill tone={r.latePct >= 40 ? "tone-critical" : r.latePct >= 20 ? "tone-warning" : "tone-good"}>{r.latePct}%</Pill>
              </td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      <Panel title="How load status is decided">
        <ol className="grid gap-1.5 text-sm">
          <li>1. The planned trip says which leg should carry load.</li>
          <li>2. GPS geofences show the vehicle entering and leaving the plant, loading points and destination.</li>
          <li>3. The plant or the driver confirms loading and unloading.</li>
        </ol>
        <p className="mt-2 text-[0.8125rem] text-ink-3">GPS alone is never treated as proof that a vehicle was loaded or empty; such a trip is shown as unverified.</p>
      </Panel>

      <MilkDetail open={!!trip} onClose={() => setOpenId(null)} title={trip && `${trip.id} · ${reg(trip.vehicleId)}`} description={trip && `${route(trip.routeId).name} · ${driver(trip.driverId)} · Demo data`}>
        {trip && <TripRecord view={view} trip={trip} />}
      </MilkDetail>
    </div>
  );
}

function TripRecord({ view, trip }: { view: FleetView; trip: Trip }) {
  const route = view.ds.routes.find((r) => r.id === trip.routeId)!;
  const odo = odometerCheck(trip, view.settings.odoMismatchPct);
  const vehicle = view.vehicleById.get(trip.vehicleId)!;
  return (
    <>
      <Facts
        title="Planned against actual"
        rows={[
          ["Departure", `${dayTime(trip.plannedDeparture)} / ${trip.actualDeparture ? hhmm(trip.actualDeparture) : "—"}`],
          ["Arrival", `${hhmm(trip.plannedArrival)} / ${trip.actualArrival ? hhmm(trip.actualArrival) : trip.eta ? `ETA ${hhmm(trip.eta)}` : "—"}`],
          ["Against plan", trip.status === "planned" ? "—" : delayText(trip.delayMinutes)],
          ["Standard time", `${route.standardHours} h`],
          ["Back at base", trip.actualReturn ? dayTime(trip.actualReturn) : `Plan ${dayTime(trip.plannedReturn)}`],
        ]}
      />
      <Facts
        title="Waiting and distance"
        rows={[
          ["Loading wait", duration(trip.loadingWaitMinutes)],
          ["Unloading wait", duration(trip.unloadingWaitMinutes)],
          ["GPS distance", `${nf(trip.gpsKm)} km`],
          ["Deviation", trip.deviationKm > 0 ? `${trip.deviationKm} km` : "None"],
          ["Odometer against GPS", odo.diffPct === undefined ? "No closing reading" : `${odo.diffPct > 0 ? "+" : ""}${odo.diffPct}%`],
          ...(trip.litresLoaded ? [["Milk collected", `${nf(trip.litresLoaded)} L`] as [string, string]] : []),
        ]}
      />
      {trip.delayReason && (
        <p className="rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem]">
          <Pill tone={trip.delayReasonConfirmed ? "tone-good" : "tone-warning"}>{trip.delayReasonConfirmed ? "Confirmed cause" : "Suspected cause, not proven"}</Pill>
          <span className="mt-1.5 block">{trip.delayReason}</span>
        </p>
      )}
      {vehicle.category === "tanker" && trip.status !== "planned" && (
        <Facts title="Loading points" rows={tripPoints(trip, route).map((p) => [`${p.name} (${p.role})`, `${p.arrivedAt ? hhmm(p.arrivedAt) : "—"}${p.litres ? ` · ${nf(p.litres)} L` : ""}`])} />
      )}
      <Facts title="Legs" rows={trip.legs.map((l) => [`${geofence(l.fromId).town} → ${geofence(l.toId).town}`, `${l.kind === "loaded" ? "Loaded" : "Empty"} · ${PROOF[l.evidence].label} · ${nf(l.km)} km`])} />
      <section>
        <h3 className="mb-1.5 text-xs font-semibold text-ink-2">Timeline</h3>
        <ol className="divide-y divide-border rounded-xl bg-surface-inset px-4">
          {trip.events.map((e, i) => (
            <li key={`${e.at}-${i}`} className="flex gap-3 py-2 text-[0.8125rem]">
              <span className="num w-11 shrink-0 text-ink-3">{hhmm(e.at)}</span>
              <span className="min-w-0 flex-1">{eventText(e)}</span>
              <span className="text-ink-3">{SOURCE[e.source]}</span>
            </li>
          ))}
        </ol>
      </section>
      <p className="flex flex-wrap gap-4">
        <Link href="/milk/tracking" className={LINK}>
          Live tracking
        </Link>
        {vehicle.hasTemperatureSensor && (
          <Link href="/milk/cold-chain" className={LINK}>
            Temperature
          </Link>
        )}
      </p>
    </>
  );
}
