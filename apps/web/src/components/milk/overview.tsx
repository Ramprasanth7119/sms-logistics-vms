"use client";

import { AlertTriangle, Clock, Fuel, Gauge, Route, Snowflake, Truck, Wrench } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { TrendLineChart } from "@/components/charts/line-chart";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { MapView } from "@/components/map/map-view";
import { dailySeries, fleetCounts, type FleetView, kmInWindow, positions } from "@/lib/milk/engine";
import { temperatureSeries } from "@/lib/milk/telemetry";
import type { TempStatus } from "@/lib/milk/temperature";
import type { ClientId, LivePosition, LiveState } from "@/lib/milk/types";
import { ALERT_PAGE } from "./alerts";
import { MilkCamera, MilkVehiclesLayer } from "./milk-map";
import { useSampleClock } from "./milk-page";
import { CLIENT_NAME, dayTime, nf, Pill, SeverityPill, STATE_LABEL, STATE_TONE, TEMP_STATUS, tempRank } from "./milk-ui";

const MAP_STATES: LiveState[] = ["moving", "loading", "idle", "stopped", "offline"];
/** The same colours as the dots on the map (milk-map.tsx stateColors). */
const DOT: Record<LiveState, string> = {
  moving: "var(--series-1)",
  loading: "var(--series-3)",
  idle: "var(--status-warning)",
  stopped: "var(--status-good)",
  offline: "var(--muted-foreground)",
};

const openLink = "text-[0.8125rem] font-medium whitespace-nowrap underline underline-offset-2";

function LiveMap({ view, pos }: { view: FleetView; pos: LivePosition[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const regOf = useCallback((id: string) => view.vehicleById.get(id)?.registration ?? id, [view]);
  const selected = pos.find((p) => p.vehicleId === selectedId) ?? null;
  return (
    <Panel
      className="xl:col-span-2"
      title="Live map"
      description="Tankers and A/C containers on the demo clock. Pick a dot for its status."
      actions={
        <Link href="/milk/tracking" className={openLink}>
          Open tracking
        </Link>
      }
    >
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[0.8125rem]" aria-label="Vehicles by state">
        {MAP_STATES.map((s) => (
          <li key={s} className="flex items-center gap-1.5 text-ink-2">
            <span className="size-2.5 rounded-full" style={{ background: DOT[s] }} aria-hidden />
            {STATE_LABEL[s]} <b className="num font-semibold text-foreground">{pos.filter((p) => p.state === s).length}</b>
          </li>
        ))}
      </ul>
      <MapView className="h-[20rem] sm:h-[26rem] 2xl:h-[34rem]" basemapSwitch initial={{ center: [78.4, 12.2], zoom: 6 }}>
        <MilkVehiclesLayer positions={pos} regOf={regOf} selectedId={selectedId} onSelect={setSelectedId} />
        <MilkCamera positions={pos} selected={selected} />
      </MapView>
      {selected && (
        <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl bg-surface-inset px-4 py-3 text-sm" role="status">
          <b className="font-semibold">{regOf(selected.vehicleId)}</b>
          <Pill tone={STATE_TONE[selected.state]}>{STATE_LABEL[selected.state]}</Pill>
          <span className="num text-ink-3">{selected.state === "moving" ? `${selected.speedKmh} km/h` : `Last position ${dayTime(selected.updatedAt)}`}</span>
          <button type="button" className={`ml-auto ${openLink}`} onClick={() => setSelectedId(null)}>
            Close
          </button>
        </p>
      )}
    </Panel>
  );
}

function Attention({ view }: { view: FleetView }) {
  const items = view.alerts.filter((a) => a.severity !== "info");
  return (
    <Panel
      title="Needs attention"
      description={`${items.length} critical and warning items.`}
      actions={
        <Link href="/milk/alerts" className={openLink}>
          All alerts
        </Link>
      }
      bodyClassName="p-0"
    >
      {items.length === 0 ? (
        <EmptyState icon={Gauge} title="Nothing needs attention" text="No critical or warning alerts right now." />
      ) : (
        // As tall as the map beside it on wide screens; the list scrolls inside.
        <ul className="max-h-[26rem] divide-y divide-border overflow-y-auto 2xl:max-h-[36rem]" aria-label="Alerts" tabIndex={0}>
          {items.map((a) => (
            <li key={a.id} className="flex items-start gap-3 px-5 py-3 sm:px-6">
              <div className="min-w-0 flex-1">
                <SeverityPill severity={a.severity} />
                <p className="mt-1 text-sm font-medium">
                  {view.vehicleById.get(a.vehicleId)?.registration}: {a.title}
                </p>
                <p className="text-[0.8125rem] text-ink-3">{dayTime(a.at)}</p>
              </div>
              <Link href={ALERT_PAGE[a.type]} className={openLink}>
                Open
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ColdChain({ view }: { view: FleetView }) {
  const rows = useMemo(
    () =>
      view.vehicles
        .filter((v) => v.hasTemperatureSensor)
        .map((v) => ({
          v,
          status: (view.tempStatus.get(v.id) ?? "no_sensor") as TempStatus,
          last: temperatureSeries(view.ds, v, view.nowMs - 20 * 60_000, view.nowMs).at(-1),
        }))
        .sort((a, b) => tempRank(a.status) - tempRank(b.status) || (b.last?.celsius ?? 0) - (a.last?.celsius ?? 0)),
    [view],
  );
  return (
    <Panel
      title="Cold chain"
      description={`Warmest first. Limit ${view.settings.tempThresholdC} °C for ${view.settings.tempSustainMin} minutes. Tankers have no reefer sensor.`}
      actions={
        <Link href="/milk/cold-chain" className={openLink}>
          Open cold chain
        </Link>
      }
    >
      <ul className="divide-y divide-border">
        {rows.slice(0, 7).map(({ v, status, last }) => (
          <li key={v.id} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{v.registration}</p>
              <p className="text-[0.8125rem] text-ink-3">{CLIENT_NAME[v.clientId]}</p>
            </div>
            <span className="num text-lg font-semibold">{last ? `${last.celsius.toFixed(1)} °C` : "—"}</span>
            <span className="flex w-32 justify-end">
              <Pill tone={TEMP_STATUS[status].tone}>{TEMP_STATUS[status].label}</Pill>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function FuelSummary({ view }: { view: FleetView }) {
  const trend = useMemo(() => dailySeries(view, 14), [view]);
  const stats = [...view.fuelStats30.values()];
  const litres = stats.reduce((s, x) => s + x.litres, 0);
  const measured = stats.filter((x) => x.kmpl !== null);
  const kmpl = measured.length ? measured.reduce((s, x) => s + (x.kmpl ?? 0), 0) / measured.length : null;
  const figures = [
    { label: "Diesel, 30 days (L)", value: nf(litres) },
    { label: "Average km per litre", value: kmpl === null ? "—" : nf(kmpl, 2) },
    { label: "Entries to check", value: nf(view.fuelAnomalies.length) },
  ];
  return (
    <Panel
      title="Fuel"
      description="Diesel entered per day, last 14 days."
      actions={
        <span className="flex gap-4">
          <Link href="/milk/fuel" className={openLink}>
            Open fuel
          </Link>
          <Link href="/milk/report" className={openLink}>
            Daily report
          </Link>
        </span>
      }
    >
      <dl className="mb-4 grid grid-cols-3 gap-2">
        {figures.map((f) => (
          <div key={f.label} className="flex flex-col justify-between gap-1.5 rounded-xl bg-surface-inset px-3 py-3">
            <dt className="text-[0.8125rem] leading-snug text-ink-3">{f.label}</dt>
            <dd className="num text-xl leading-none font-semibold">{f.value}</dd>
          </div>
        ))}
      </dl>
      <TrendLineChart rows={trend} series={[{ key: "litres", label: "Litres", slot: 2 }]} summary="Diesel litres per day over the last 14 days" height={220} format={(n) => nf(n)} />
    </Panel>
  );
}

/** The headline figures and the live map move together on the demo clock. */
function Live({ view }: { view: FleetView }) {
  const atMs = useSampleClock(view.nowMs);
  const pos = useMemo(() => positions(view, atMs), [view, atMs]);
  const c = fleetCounts(view, pos);
  const router = useRouter();
  const go = (page: string) => () => router.push(`/milk/${page}`);
  return (
    <>
      {/* Each strip has its own bottom margin; take back the grid gap under the second. */}
      <div className="-mb-4">
        <SummaryStrip
          items={[
            { label: "Vehicles", onClick: go("fleet"), value: c.registered, icon: Truck, tone: "brand" },
            { label: "Moving now", onClick: go("tracking"), value: c.inTransit, icon: Route, tone: "good" },
            { label: "Idle or stopped", onClick: go("tracking"), value: c.idle, icon: Clock, tone: "warn" },
            { label: "Delayed trips", onClick: go("trips"), value: c.delayed, icon: AlertTriangle, tone: c.delayed ? "bad" : "neutral" },
          ]}
        />
        <SummaryStrip
          items={[
            { label: "Temperature alerts", onClick: go("alerts"), value: c.tempAlerts, icon: Snowflake, tone: c.tempAlerts ? "bad" : "good" },
            { label: "Maintenance alerts", onClick: go("maintenance"), value: c.maintAlerts, icon: Wrench, tone: c.maintAlerts ? "warn" : "good" },
            { label: "Km today", onClick: go("trips"), value: nf(c.kmToday), icon: Gauge, tone: "info" },
            { label: "Diesel today (L)", onClick: go("fuel"), value: nf(c.fuelLitresToday), icon: Fuel, tone: "info" },
          ]}
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <LiveMap view={view} pos={pos} />
        <Attention view={view} />
      </div>
    </>
  );
}

/** Clients and the 14-day trends. Separate so the demo clock does not redraw them. */
function History({ view }: { view: FleetView }) {
  const trend = useMemo(() => dailySeries(view, 14), [view]);
  const today = view.windows.today;
  const pos = positions(view, view.nowMs);
  const clients = (Object.keys(CLIENT_NAME) as ClientId[]).map((id) => {
    const vehicles = view.vehicles.filter((v) => v.clientId === id);
    const ids = new Set(vehicles.map((v) => v.id));
    return {
      id,
      vehicles: vehicles.length,
      moving: pos.filter((p) => ids.has(p.vehicleId) && p.state === "moving").length,
      delayed: view.trips.filter((t) => t.clientId === id && t.status === "delayed").length,
      km: Math.round(view.trips.filter((t) => t.clientId === id).reduce((s, t) => s + kmInWindow(t, today.fromMs, today.toMs), 0)),
      tempAlerts: view.alerts.filter((a) => a.type === "temperature" && a.severity !== "info" && ids.has(a.vehicleId)).length,
      sensor: vehicles.some((v) => v.hasTemperatureSensor),
      kind: vehicles[0]?.category === "tanker" ? "Milk tankers" : "A/C containers",
    };
  });

  return (
    <>
      <Panel title="Clients" description="The three milk clients at the start of the demo day.">
        <DataTable
          head={
            <>
              <th className="px-4 py-2.5 font-medium">Client</th>
              <th className="px-4 py-2.5 font-medium">Fleet</th>
              <th className="px-4 py-2.5 text-right font-medium">Vehicles</th>
              <th className="px-4 py-2.5 text-right font-medium">Moving</th>
              <th className="px-4 py-2.5 text-right font-medium">Delayed</th>
              <th className="px-4 py-2.5 text-right font-medium">Km today</th>
              <th className="px-4 py-2.5 text-right font-medium">Temperature alerts</th>
            </>
          }
        >
          {clients.map((r) => (
            <tr key={r.id}>
              <td className="px-4 py-3 font-medium">{CLIENT_NAME[r.id]}</td>
              <td className="px-4 py-3 text-ink-3">{r.kind}</td>
              <td className="num px-4 py-3 text-right">{r.vehicles}</td>
              <td className="num px-4 py-3 text-right">{r.moving}</td>
              <td className="num px-4 py-3 text-right">{r.delayed}</td>
              <td className="num px-4 py-3 text-right">{nf(r.km)}</td>
              <td className="num px-4 py-3 text-right">{r.sensor ? r.tempAlerts : <span className="text-ink-3">No sensor</span>}</td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Km driven, last 14 days" description="All milk vehicles, by day.">
          <TrendLineChart rows={trend} series={[{ key: "km", label: "Km", slot: 1 }]} summary="Km driven per day over the last 14 days" height={240} format={(n) => nf(n)} />
        </Panel>
        <Panel title="Trips arrived, last 14 days" description="On time and late (30 minutes or more).">
          <StackedBarChart
            rows={trend.map((d) => ({ label: d.label, onTime: d.trips - d.delayed, late: d.delayed }))}
            series={[
              { key: "onTime", label: "On time", slot: 1 },
              { key: "late", label: "Late", slot: 4, color: "var(--status-critical)" },
            ]}
            summary="Trips arrived per day, on time and late, over the last 14 days"
            valueLabel="trips"
            height={240}
          />
        </Panel>
      </div>
    </>
  );
}

/** The Command Center, a Milk login's home: live figures and map, alerts, cold chain, fuel and trends. */
export function MilkOverview({ view }: { view: FleetView }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Live view={view} />
      <div className="grid gap-4 xl:grid-cols-2">
        <ColdChain view={view} />
        <FuelSummary view={view} />
      </div>
      <History view={view} />
    </div>
  );
}
