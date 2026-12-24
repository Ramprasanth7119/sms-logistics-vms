"use client";

import { AlertTriangle, CheckCircle2, Fuel, Gauge, IndianRupee, Route as RouteIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import type { FleetView } from "@/lib/milk/engine";
import type { FuelAnomalyKind } from "@/lib/milk/fuel";
import type { ClientId } from "@/lib/milk/types";
import { CLIENT_NAME, dayTime, nf, Pill } from "./milk-ui";

const CHECK: Record<FuelAnomalyKind, { label: string; tone: string }> = {
  duplicate: { label: "Possible duplicate", tone: "tone-info" },
  over_capacity: { label: "More than the tank", tone: "tone-warning" },
  odometer_backwards: { label: "Odometer went backwards", tone: "tone-warning" },
  low_mileage: { label: "Low mileage", tone: "tone-warning" },
  odo_gps_mismatch: { label: "Odometer and GPS differ", tone: "tone-warning" },
};

type Scope = "all" | ClientId;

/** Diesel and mileage: loaded and empty km, full-to-full km/L against target, cost per km, and the entry checks (AIF-FUE-04, 05, 06). */
export function MilkFuel({ view }: { view: FleetView }) {
  const [scope, setScope] = useState<Scope>("all");
  const vehicles = useMemo(() => view.vehicles.filter((v) => scope === "all" || v.clientId === scope), [view, scope]);
  const ids = useMemo(() => new Set(vehicles.map((v) => v.id)), [vehicles]);

  const stats = vehicles.map((v) => ({ v, st: view.fuelStats30.get(v.id)! }));
  const litres = stats.reduce((s, x) => s + x.st.litres, 0);
  const cost = stats.reduce((s, x) => s + x.st.cost, 0);
  const km = stats.reduce((s, x) => s + x.st.gpsKm, 0);
  const withKmpl = stats.filter((x) => x.st.kmpl !== null);
  const avgKmpl = withKmpl.length ? withKmpl.reduce((s, x) => s + (x.st.kmpl ?? 0), 0) / withKmpl.length : null;
  const checks = view.fuelAnomalies.filter((a) => ids.has(a.vehicleId));
  const entryChecks = new Map(checks.filter((a) => a.entryId).map((a) => [a.entryId!, a]));

  const byClient = (["hatsun", "elanadu", "shreeja"] as ClientId[]).map((id) => {
    const mine = view.vehicles.filter((v) => v.clientId === id).map((v) => view.fuelStats30.get(v.id)!);
    return { label: CLIENT_NAME[id]!, loaded: Math.round(mine.reduce((s, x) => s + x.loadedKm, 0)), empty: Math.round(mine.reduce((s, x) => s + x.emptyKm, 0)) };
  });

  const recent = view.ds.fuel
    .filter((f) => ids.has(f.vehicleId) && Date.parse(f.at) >= view.today0 - 7 * 86_400_000)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 40);
  const driverName = (id: string) => view.ds.drivers.find((d) => d.id === id)?.name ?? id;

  return (
    <div className="grid gap-4">
      <div className="overflow-x-auto">
        <FilterChips
          label="Client"
          scrollOnPhone
          value={scope}
          onChange={setScope}
          options={[
            { value: "all", label: "All milk vehicles" },
            { value: "hatsun", label: "Hatsun" },
            { value: "elanadu", label: "Elanadu" },
            { value: "shreeja", label: "Shreeja tankers" },
          ]}
        />
      </div>
      <SummaryStrip
        items={[
          { label: "Diesel, last 30 days (L)", value: nf(litres), icon: Fuel, tone: "brand" },
          { label: "Diesel spend", value: `₹${nf(cost)}`, icon: IndianRupee, tone: "info" },
          { label: "Average km per litre", value: avgKmpl === null ? "—" : nf(avgKmpl, 2), icon: Gauge, tone: "info" },
          { label: "Cost per km", value: km > 0 ? `₹${nf(cost / km, 2)}` : "—", icon: RouteIcon, tone: "info" },
          { label: "Entry checks to review", value: checks.filter((c) => c.kind !== "low_mileage").length, icon: AlertTriangle, tone: checks.length ? "warn" : "good" },
        ]}
      />

      <Panel title="Mileage by vehicle" description="Last 30 days. Km per litre is full-to-full: GPS km between full tanks divided by the litres put in. Part refills carry forward until the next full tank." bodyClassName="p-0">
        <DataTable
          head={
            <>
              <th className="px-4 py-2.5 font-medium">Vehicle</th>
              <th className="px-4 py-2.5 font-medium">Client</th>
              <th className="px-4 py-2.5 text-right font-medium">Loaded km</th>
              <th className="px-4 py-2.5 text-right font-medium">Empty km</th>
              <th className="px-4 py-2.5 text-right font-medium">Litres</th>
              <th className="px-4 py-2.5 text-right font-medium">Km/L</th>
              <th className="px-4 py-2.5 text-right font-medium">Target</th>
              <th className="px-4 py-2.5 text-right font-medium">Achieved</th>
              <th className="px-4 py-2.5 text-right font-medium">₹ per km</th>
              <th className="px-4 py-2.5 text-right font-medium">Diesel spend</th>
            </>
          }
        >
          {[...stats]
            .sort((a, b) => (a.st.achievementPct ?? 999) - (b.st.achievementPct ?? 999))
            .map(({ v, st }) => {
              const low = st.achievementPct !== null && st.achievementPct < view.settings.lowMileagePct;
              return (
                <tr key={v.id}>
                  <td className="px-4 py-3 font-medium whitespace-nowrap">{v.registration}</td>
                  <td className="px-4 py-3 text-ink-3">{CLIENT_NAME[v.clientId]}</td>
                  <td className="num px-4 py-3 text-right">{nf(st.loadedKm)}</td>
                  <td className="num px-4 py-3 text-right">{nf(st.emptyKm)}</td>
                  <td className="num px-4 py-3 text-right">{nf(st.litres)}</td>
                  <td className="num px-4 py-3 text-right font-semibold">{st.kmpl === null ? "—" : st.kmpl.toFixed(2)}</td>
                  <td className="num px-4 py-3 text-right text-ink-3">{v.targetKmpl.toFixed(1)}</td>
                  <td className="px-4 py-3 text-right">{st.achievementPct === null ? <span className="text-ink-3">Needs two full tanks</span> : <Pill tone={low ? "tone-warning" : "tone-good"}>{st.achievementPct}%</Pill>}</td>
                  <td className="num px-4 py-3 text-right">{st.costPerKm === null ? "—" : st.costPerKm.toFixed(2)}</td>
                  <td className="num px-4 py-3 text-right">₹{nf(st.cost)}</td>
                </tr>
              );
            })}
        </DataTable>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Loaded and empty km" description="By client, last 30 days. Loaded or empty comes from the trip records, not from GPS alone.">
          <StackedBarChart
            rows={byClient}
            series={[
              { key: "loaded", label: "Loaded km", slot: 1 },
              { key: "empty", label: "Empty km", slot: 2 },
            ]}
            summary="Loaded and empty km by client over the last 30 days"
            valueLabel="km"
            height={240}
            format={(n) => nf(n)}
          />
        </Panel>

        <Panel title="Entry checks" description="Diesel entries and readings that look wrong. The system only flags them; it never changes an entry." bodyClassName="p-0">
          {checks.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="No entries to check" text="No duplicate, oversized or backwards entries in this view." />
          ) : (
            <ul className="divide-y divide-border">
              {checks.map((a, i) => (
                <li key={`${a.kind}-${a.entryId ?? a.vehicleId}-${i}`} className="px-5 py-3 sm:px-6">
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={CHECK[a.kind].tone}>{CHECK[a.kind].label}</Pill>
                    <span className="text-sm font-medium">{view.vehicleById.get(a.vehicleId)?.registration}</span>
                    <span className="text-[0.8125rem] text-ink-3">{dayTime(a.at)}</span>
                  </div>
                  <p className="mt-1 text-[0.8125rem] text-ink-2">{a.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="Diesel entries, last 7 days" description="Entered by hand or from an Excel file (demo data). Flagged entries are marked." bodyClassName="p-0">
        {recent.length === 0 ? (
          <EmptyState icon={Fuel} title="No diesel entries" text="No entry in the last 7 days for this view." />
        ) : (
          <DataTable
            head={
              <>
                <th className="px-4 py-2.5 font-medium">When</th>
                <th className="px-4 py-2.5 font-medium">Vehicle</th>
                <th className="px-4 py-2.5 font-medium">Driver</th>
                <th className="px-4 py-2.5 text-right font-medium">Litres</th>
                <th className="px-4 py-2.5 text-right font-medium">Rate</th>
                <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                <th className="px-4 py-2.5 text-right font-medium">Odometer</th>
                <th className="px-4 py-2.5 font-medium">Place</th>
                <th className="px-4 py-2.5 font-medium">Source</th>
                <th className="px-4 py-2.5 font-medium">Check</th>
              </>
            }
          >
            {recent.map((f) => {
              const flag = entryChecks.get(f.id);
              return (
                <tr key={f.id}>
                  <td className="px-4 py-3 whitespace-nowrap">{dayTime(f.at)}</td>
                  <td className="px-4 py-3 font-medium whitespace-nowrap">{view.vehicleById.get(f.vehicleId)?.registration}</td>
                  <td className="px-4 py-3">{driverName(f.driverId)}</td>
                  <td className="num px-4 py-3 text-right">{nf(f.litres, 1)}</td>
                  <td className="num px-4 py-3 text-right">₹{f.rate.toFixed(2)}</td>
                  <td className="num px-4 py-3 text-right">₹{nf(f.amount)}</td>
                  <td className="num px-4 py-3 text-right">{nf(f.odometerKm)}</td>
                  <td className="px-4 py-3">{f.location}</td>
                  <td className="px-4 py-3 text-ink-3">{f.source === "excel" ? "Excel" : "Typed"}</td>
                  <td className="px-4 py-3">{flag ? <Pill tone={CHECK[flag.kind].tone}>{CHECK[flag.kind].label}</Pill> : <span className="text-ink-3">OK</span>}</td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </Panel>
    </div>
  );
}
