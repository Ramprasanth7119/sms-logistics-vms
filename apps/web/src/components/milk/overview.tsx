"use client";

import { AlertTriangle, Clock, Fuel, Gauge, Route, Snowflake, Truck, Wrench } from "lucide-react";
import Link from "next/link";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { TrendLineChart } from "@/components/charts/line-chart";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { dailySeries, fleetCounts, type FleetView, kmInWindow, positions } from "@/lib/milk/engine";
import type { ClientId } from "@/lib/milk/types";
import { CLIENT_NAME, dayTime, nf, Pill, SeverityPill } from "./milk-ui";

const ALERT_LINK: Record<string, string> = {
  temperature: "/milk/cold-chain",
  low_mileage: "/milk/fuel",
  fuel_anomaly: "/milk/fuel",
  delay: "/milk/tracking",
  stoppage: "/milk/tracking",
  deviation: "/milk/tracking",
  gps_offline: "/milk/tracking",
};

/** Command centre: today at a glance, the three clients, 14-day trends and what needs a look. */
export function MilkOverview({ view }: { view: FleetView }) {
  const pos = positions(view, view.nowMs);
  const c = fleetCounts(view, pos);
  const trend = dailySeries(view, 14);
  const today = view.windows.today;

  const clients = (Object.keys(CLIENT_NAME) as ClientId[]).map((id) => {
    const vehicles = view.vehicles.filter((v) => v.clientId === id);
    const ids = new Set(vehicles.map((v) => v.id));
    const mine = pos.filter((p) => ids.has(p.vehicleId));
    return {
      id,
      vehicles: vehicles.length,
      moving: mine.filter((p) => p.state === "moving").length,
      delayed: view.trips.filter((t) => t.clientId === id && t.status === "delayed").length,
      km: Math.round(view.trips.filter((t) => t.clientId === id).reduce((s, t) => s + kmInWindow(t, today.fromMs, today.toMs), 0)),
      tempAlerts: view.alerts.filter((a) => a.type === "temperature" && a.severity !== "info" && ids.has(a.vehicleId)).length,
      kind: vehicles[0]?.category === "tanker" ? "Milk tankers" : "A/C containers",
    };
  });

  const attention = view.alerts.filter((a) => a.severity !== "info").slice(0, 8);

  return (
    <div className="grid gap-4">
      <SummaryStrip
        items={[
          { label: "Vehicles", value: c.registered, icon: Truck, tone: "brand" },
          { label: "Moving now", value: c.inTransit, icon: Route, tone: "good" },
          { label: "Idle or stopped", value: c.idle, icon: Clock, tone: "warn" },
          { label: "Delayed trips", value: c.delayed, icon: AlertTriangle, tone: c.delayed ? "bad" : "neutral" },
          { label: "Temperature alerts", value: c.tempAlerts, icon: Snowflake, tone: c.tempAlerts ? "bad" : "good" },
          { label: "Maintenance alerts", value: c.maintAlerts, icon: Wrench, tone: c.maintAlerts ? "warn" : "good" },
        ]}
      />
      <SummaryStrip
        items={[
          { label: "Km today", value: nf(c.kmToday), icon: Route, tone: "info" },
          { label: "Diesel today (L)", value: nf(c.fuelLitresToday), icon: Fuel, tone: "info" },
          { label: "On time, last 30 days", value: `${c.onTimePct}%`, icon: Gauge, tone: "info" },
          { label: "Loaded share of km", value: `${c.loadedSharePct}%`, icon: Truck, tone: "info" },
        ]}
      />

      <Panel title="Clients" description="The three milk clients, as at the sample clock.">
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
              <td className="num px-4 py-3 text-right">{r.id === "shreeja" ? <span className="text-ink-3">No sensor</span> : r.tempAlerts}</td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Km driven, last 14 days" description="All milk vehicles, by day.">
          <TrendLineChart
            rows={trend}
            series={[{ key: "km", label: "Km", slot: 1 }]}
            summary="Km driven per day over the last 14 days"
            height={240}
            format={(n) => nf(n)}
          />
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
        <Panel title="Diesel, last 14 days" description="Litres entered per day.">
          <TrendLineChart rows={trend} series={[{ key: "litres", label: "Litres", slot: 2 }]} summary="Diesel litres per day over the last 14 days" height={240} format={(n) => nf(n)} />
        </Panel>

        <Panel title="Needs a look" description="Critical and warning items from the last day." bodyClassName="p-0">
          {attention.length === 0 ? (
            <EmptyState icon={Gauge} title="Nothing needs a look" text="No critical or warning alerts right now." />
          ) : (
            <ul className="divide-y divide-border">
              {attention.map((a) => (
                <li key={a.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-5 py-3 sm:px-6">
                  <SeverityPill severity={a.severity} />
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="text-sm font-medium">
                      {view.vehicleById.get(a.vehicleId)?.registration}: {a.title}
                    </p>
                    <p className="text-[0.8125rem] text-ink-3">{dayTime(a.at)}</p>
                  </div>
                  {ALERT_LINK[a.type] && (
                    <Link href={ALERT_LINK[a.type]!} className="text-[0.8125rem] font-medium underline underline-offset-2">
                      Open
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <p className="text-[0.8125rem] text-ink-3">
        <Pill tone="tone-neutral">Sample</Pill> Temperature is simulated for the A/C containers only; the Shreeja tankers have no reefer sensor.
      </p>
    </div>
  );
}
