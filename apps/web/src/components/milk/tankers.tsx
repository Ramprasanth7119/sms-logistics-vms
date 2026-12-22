"use client";

import { Container, Droplets, Gauge, Hourglass, MapPin } from "lucide-react";
import { useMemo, useState } from "react";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import type { FleetView } from "@/lib/milk/engine";
import { corridorStats, odometerCheck, tankerMileage, tripPoints, type OdoCheck } from "@/lib/milk/tankers";
import { hhmm, dayMonth, nf, Pill } from "./milk-ui";

const ODO: Record<OdoCheck["status"], { label: string; tone: string }> = {
  ok: { label: "Matches GPS", tone: "tone-good" },
  check: { label: "Check the readings", tone: "tone-warning" },
  open: { label: "Trip still running", tone: "tone-info" },
  missing: { label: "Reading missing", tone: "tone-neutral" },
};

type Corridor = "all" | "Tirupati" | "Bangalore–Krishnagiri";

/** Shreeja milk tankers: loading points and times, milk collected, odometer against GPS, mileage with reasons, and the two corridors (AIF-TNK). */
export function MilkTankers({ view }: { view: FleetView }) {
  const [corridor, setCorridor] = useState<Corridor>("all");
  const w = view.windows.last30;
  const mileage = useMemo(() => tankerMileage(view), [view]);
  const corridors = useMemo(() => corridorStats(view, w), [view, w]);

  const trips = useMemo(
    () =>
      view.trips
        .filter((t) => {
          const v = view.vehicleById.get(t.vehicleId);
          const r = view.ds.routes.find((x) => x.id === t.routeId);
          return v?.category === "tanker" && t.actualDeparture && r && (corridor === "all" || r.corridor === corridor);
        })
        .sort((a, b) => b.plannedDeparture.localeCompare(a.plannedDeparture))
        .slice(0, 12),
    [view, corridor],
  );

  const done = view.trips.filter((t) => view.vehicleById.get(t.vehicleId)?.category === "tanker" && t.actualReturn && Date.parse(t.actualReturn) >= w.fromMs);
  const waits = done.map((t) => t.loadingWaitMinutes);
  const avgWait = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : 0;
  const odoFlags = done.filter((t) => odometerCheck(t, view.settings.odoMismatchPct).status === "check").length;
  const lowCount = mileage.filter((m) => m.low).length;
  const litres = done.reduce((s, t) => s + (t.litresLoaded ?? 0), 0);

  return (
    <div className="grid gap-4">
      <SummaryStrip
        items={[
          { label: "Milk tankers", value: mileage.length, icon: Container, tone: "brand" },
          { label: "Trips, last 30 days", value: done.length, icon: MapPin, tone: "info" },
          { label: "Milk carried (L)", value: nf(litres), icon: Droplets, tone: "info" },
          { label: "Average loading wait", value: `${avgWait} min`, icon: Hourglass, tone: "info" },
          { label: "Low-mileage tankers", value: lowCount, icon: Gauge, tone: lowCount ? "warn" : "good" },
          { label: "Odometer to check", value: odoFlags, icon: Gauge, tone: odoFlags ? "warn" : "good" },
        ]}
      />

      <Panel title="Tirupati and Bangalore–Krishnagiri" description="The two corridors side by side, last 30 days.">
        <div className="grid gap-3 md:grid-cols-2">
          {corridors.map((c) => (
            <div key={c.corridor} className="rounded-xl bg-surface-inset px-4 py-3.5">
              <p className="text-sm font-semibold">{c.corridor}</p>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[0.8125rem]">
                {[
                  ["Tankers", c.vehicles],
                  ["Trips", c.trips],
                  ["Km", nf(c.km)],
                  ["Km per litre", c.kmpl === null ? "—" : `${c.kmpl} (target ${c.target})`],
                  ["On time", `${c.onTimePct}%`],
                  ["Loading wait", `${c.loadingWait} min`],
                  ["Unloading wait", `${c.unloadingWait} min`],
                  ["Average milk", `${nf(c.avgLitres)} L`],
                  ["Halts per 10 trips", c.haltsPer10Trips],
                  ["Bad road or uphill", `${c.hardRoadPct}% (sample)`],
                ].map(([k, v]) => (
                  <div key={String(k)} className="flex items-baseline justify-between gap-2">
                    <dt className="text-ink-3">{k}</dt>
                    <dd className="num font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Mileage against target" description="Vehicle-wise and route-wise targets. Reasons marked Confirmed come from records; the rest are likely causes." bodyClassName="p-0">
        <DataTable
          head={
            <>
              <th className="px-4 py-2.5 font-medium">Tanker</th>
              <th className="px-4 py-2.5 font-medium">Route</th>
              <th className="px-4 py-2.5 text-right font-medium">Km/L</th>
              <th className="px-4 py-2.5 text-right font-medium">Vehicle target</th>
              <th className="px-4 py-2.5 text-right font-medium">Route target</th>
              <th className="px-4 py-2.5 text-right font-medium">Achieved</th>
              <th className="px-4 py-2.5 text-right font-medium">Loaded km</th>
              <th className="px-4 py-2.5 font-medium">Reasons</th>
            </>
          }
        >
          {mileage.map((m) => (
            <tr key={m.vehicle.id} className="align-top">
              <td className="px-4 py-3 font-medium whitespace-nowrap">{m.vehicle.registration}</td>
              <td className="px-4 py-3 whitespace-nowrap">
                {m.route?.name ?? "—"}
                <span className="block text-xs text-ink-3">{m.route?.corridor}</span>
              </td>
              <td className="num px-4 py-3 text-right font-semibold">{m.kmpl === null ? "—" : m.kmpl.toFixed(2)}</td>
              <td className="num px-4 py-3 text-right text-ink-3">{m.vehicleTarget.toFixed(1)}</td>
              <td className="num px-4 py-3 text-right text-ink-3">{m.routeTarget?.toFixed(1) ?? "—"}</td>
              <td className="px-4 py-3 text-right">{m.pct === null ? <span className="text-ink-3">Needs two full tanks</span> : <Pill tone={m.low ? "tone-warning" : "tone-good"}>{m.pct}%</Pill>}</td>
              <td className="num px-4 py-3 text-right">{m.loadedPct}%</td>
              <td className="min-w-64 px-4 py-3">
                {m.reasons.length === 0 ? (
                  <span className="text-ink-3">{m.low ? "None found" : "Not low"}</span>
                ) : (
                  <ul className="grid gap-1 text-[0.8125rem]">
                    {m.reasons.map((r) => (
                      <li key={r.text} className="flex gap-1.5">
                        <Pill tone={r.confirmed ? "tone-good" : "tone-neutral"} className="shrink-0">
                          {r.confirmed ? "Confirmed" : "Suspected"}
                        </Pill>
                        <span>{r.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      <Panel
        title="Recent tanker trips"
        description="Time and milk at each loading point, then the unloading place. Odometer is the driver's reading against GPS km."
        actions={
          <div className="overflow-x-auto">
            <FilterChips
              label="Corridor"
              scrollOnPhone
              value={corridor}
              onChange={setCorridor}
              options={[
                { value: "all", label: "Both" },
                { value: "Tirupati", label: "Tirupati" },
                { value: "Bangalore–Krishnagiri", label: "Bangalore–Krishnagiri" },
              ]}
            />
          </div>
        }
        bodyClassName="p-0"
      >
        {trips.length === 0 ? (
          <EmptyState icon={Container} title="No trips" text="No tanker trip in this corridor yet." />
        ) : (
          <ul className="divide-y divide-border">
            {trips.map((t) => {
              const route = view.ds.routes.find((r) => r.id === t.routeId)!;
              const odo = odometerCheck(t, view.settings.odoMismatchPct);
              const points = tripPoints(t, route);
              return (
                <li key={t.id} className="px-5 py-4 sm:px-6">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-semibold">{view.vehicleById.get(t.vehicleId)?.registration}</span>
                    <span className="text-sm">{route.name}</span>
                    <span className="text-[0.8125rem] text-ink-3">
                      {route.corridor} · {dayMonth(t.plannedDeparture)} · {t.id}
                    </span>
                    {t.litresLoaded !== undefined && <span className="num ml-auto text-sm font-medium">{nf(t.litresLoaded)} L</span>}
                  </div>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-[0.8125rem]">
                      <thead className="text-left text-xs text-ink-3">
                        <tr>
                          <th className="py-1 pr-4 font-medium">Place</th>
                          <th className="py-1 pr-4 font-medium">Role</th>
                          <th className="py-1 pr-4 font-medium">Arrived</th>
                          <th className="py-1 pr-4 font-medium">Left</th>
                          <th className="py-1 pr-4 text-right font-medium">Waited</th>
                          <th className="py-1 text-right font-medium">Milk (L)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {points.map((p) => (
                          <tr key={p.id + p.role}>
                            <td className="py-1.5 pr-4 font-medium">{p.name}</td>
                            <td className="py-1.5 pr-4 text-ink-3">{p.role}</td>
                            <td className="num py-1.5 pr-4">{p.arrivedAt ? hhmm(p.arrivedAt) : "—"}</td>
                            <td className="num py-1.5 pr-4">{p.leftAt ? hhmm(p.leftAt) : "—"}</td>
                            <td className="num py-1.5 pr-4 text-right">{p.waitMin === undefined ? "—" : `${p.waitMin} min`}</td>
                            <td className="num py-1.5 text-right">{p.litres === undefined ? "—" : nf(p.litres)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-2">
                    <Pill tone={ODO[odo.status].tone}>{ODO[odo.status].label}</Pill>
                    {odo.odoKm !== undefined ? (
                      <span>
                        Odometer {nf(odo.odoKm)} km, GPS {nf(Math.round(odo.gpsKm))} km{odo.diffPct !== undefined ? ` (${odo.diffPct > 0 ? "+" : ""}${odo.diffPct}%)` : ""}
                      </span>
                    ) : (
                      <span>GPS {nf(Math.round(odo.gpsKm))} km</span>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
