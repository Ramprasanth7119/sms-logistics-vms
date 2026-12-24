"use client";

import { useMemo } from "react";
import { DataTable, Panel } from "@/components/common/page";
import type { FleetView } from "@/lib/milk/engine";
import { SCENARIOS } from "@/lib/milk/scenarios";
import { DEFAULT_RATES } from "@/lib/milk/settings";
import { suggestZones } from "@/lib/milk/zones";
import { Facts } from "./milk-detail";
import { CLIENT_NAME, nf, TD, TDR, TH, THR } from "./milk-ui";

/** The thresholds, route times, mileage targets and suggested places the demo uses. Read only; rates are the admin's. */
export function MilkRules({ view, money }: { view: FleetView; money: boolean }) {
  const s = view.settings;
  const places = useMemo(() => suggestZones(view.ds.trips, view.ds.geofences, [], view.nowMs), [view]);
  const scenario = SCENARIOS.find((x) => x.id === s.scenario);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Business rules" description="Fixed for the demo; they become settings with the real feeds.">
          <Facts
            title="Thresholds"
            rows={[
              ["Temperature limit", `${s.tempThresholdC} °C`],
              ["Sustained for, to count as an incident", `${s.tempSustainMin} min`],
              ["Temperature judged on empty legs", s.monitorEmptyLegs ? "Yes" : "No"],
              ["Arrival counted as delayed after", `${s.delayThresholdMin} min`],
              ["Unexplained halt longer than", `${s.stoppageThresholdMin} min`],
              ["Low mileage below", `${s.lowMileagePct}% of target`],
              ["Document warning", `${s.docWarnDays} days before expiry`],
              ["Odometer against GPS mismatch", `${s.odoMismatchPct}%`],
              ["Demo day", scenario?.name ?? s.scenario],
            ]}
          />
        </Panel>
        {money && (
          <Panel title="Assumed rates and billing match" description="Admin only. No billing data has been supplied yet.">
            <Facts
              title="Used by Profitability and Reconciliation"
              rows={[
                ["Freight rate, A/C container", `₹${DEFAULT_RATES.assumedRateAcPerKm} per loaded km`],
                ["Freight rate, milk tanker", `₹${DEFAULT_RATES.assumedRateTankerPerKm} per loaded km`],
                ["Driver cost", `₹${nf(DEFAULT_RATES.assumedDriverCostPerDay)} per trip-day`],
                ["Toll", `₹${DEFAULT_RATES.assumedTollPerKm} per km`],
                ["Km tolerance", `±${DEFAULT_RATES.reconTolerancePct}% or ±${DEFAULT_RATES.reconToleranceKm} km, the larger`],
                ["Statement date window", `±${DEFAULT_RATES.reconDateWindowDays} day`],
              ]}
            />
          </Panel>
        )}
      </div>

      <Panel title="Standard time of each route" description="Delays are counted against this time." bodyClassName="p-0">
        <DataTable
          head={
            <>
              <th className={TH}>Route</th>
              <th className={TH}>Client</th>
              <th className={THR}>Distance (km)</th>
              <th className={THR}>Standard (h)</th>
              <th className={THR}>Target km/L</th>
            </>
          }
        >
          {view.ds.routes.map((r) => (
            <tr key={r.id}>
              <td className={`${TD} font-medium`}>{r.name}</td>
              <td className={TD}>{CLIENT_NAME[r.clientId]}</td>
              <td className={TDR}>{nf(r.distanceKm)}</td>
              <td className={TDR}>{r.standardHours}</td>
              <td className={TDR}>{r.targetKmpl}</td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      <Panel title="Mileage target of each vehicle" description="Low-mileage alerts compare the actual mileage with this target." bodyClassName="p-0">
        <DataTable
          head={
            <>
              <th className={TH}>Vehicle</th>
              <th className={TH}>Client</th>
              <th className={THR}>Target km/L</th>
              <th className={THR}>Now km/L</th>
            </>
          }
        >
          {view.vehicles.map((v) => (
            <tr key={v.id}>
              <td className={`${TD} font-medium`}>{v.registration}</td>
              <td className={TD}>{CLIENT_NAME[v.clientId]}</td>
              <td className={TDR}>{v.targetKmpl}</td>
              <td className={TDR}>{view.fuelStats30.get(v.id)?.kmpl ?? "—"}</td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      <Panel title="Suggested places" description="Repeated stops in the last 30 days that may be loading points or rest stops. A person approves a place before it is used (not in the demo)." bodyClassName="p-0">
        <DataTable
          head={
            <>
              <th className={TH}>Near</th>
              <th className={TH}>Route</th>
              <th className={THR}>Stops</th>
              <th className={THR}>Vehicles</th>
              <th className={THR}>Average halt (min)</th>
            </>
          }
        >
          {places.map((p) => (
            <tr key={p.id}>
              <td className={`num ${TD}`}>
                {p.lat}, {p.lng}
              </td>
              <td className={TD}>{p.routeNames[0]}</td>
              <td className={TDR}>{p.halts}</td>
              <td className={TDR}>{p.vehicles}</td>
              <td className={TDR}>{p.avgMinutes}</td>
            </tr>
          ))}
        </DataTable>
      </Panel>
    </div>
  );
}
