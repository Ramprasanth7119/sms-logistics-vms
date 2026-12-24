"use client";

import { FileUp, IndianRupee, Percent, Route as RouteIcon, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import type { FleetView } from "@/lib/milk/engine";
import { checkFreightSheet, type FreightEntry, sampleFreightSheet } from "@/lib/milk/freight-import";
import { DAY_MS } from "@/lib/milk/generate";
import { type ProfitLine, routeProfit, sumLines, vehicleProfit } from "@/lib/milk/profit";
import { DEFAULT_RATES } from "@/lib/milk/settings";
import type { Vehicle } from "@/lib/milk/types";
import { downloadXlsx, readXlsx } from "@/lib/milk/xlsx";
import { CLIENT_NAME, inr, nf, Pill, TD, TDR, TH, THR } from "./milk-ui";

const HIGH_EMPTY = 45;

function ProfitTable({ first, lines }: { first: string; lines: ProfitLine[] }) {
  return (
    <DataTable
      head={
        <>
          <th className={TH}>{first}</th>
          <th className={THR}>Trips</th>
          <th className={THR}>Loaded km</th>
          <th className={THR}>Empty</th>
          <th className={THR}>Income</th>
          <th className={THR}>Diesel</th>
          <th className={THR}>Driver*</th>
          <th className={THR}>Toll*</th>
          <th className={THR}>Maintenance</th>
          <th className={THR}>Total cost</th>
          <th className={THR}>Margin</th>
          <th className={THR}>Margin %</th>
          <th className={THR}>Cost per km</th>
        </>
      }
    >
      {lines.map((l) => (
        <tr key={l.id}>
          <td className={`${TD} font-medium`}>{l.label}</td>
          <td className={TDR}>{l.trips}</td>
          <td className={TDR}>{nf(l.loadedKm)}</td>
          <td className={TDR}>{l.emptyPct > HIGH_EMPTY ? <Pill tone="tone-warning">{l.emptyPct}%</Pill> : `${l.emptyPct}%`}</td>
          <td className={TDR}>
            {inr(l.revenue)}
            {l.freightTrips > 0 && (
              <span className="block text-xs text-ink-3">
                {l.freightTrips}/{l.trips} from Excel
              </span>
            )}
          </td>
          <td className={TDR}>{inr(l.fuelCost)}</td>
          <td className={TDR}>{inr(l.driverCost)}</td>
          <td className={TDR}>{inr(l.tollCost)}</td>
          <td className={TDR}>{inr(l.maintenanceCost)}</td>
          <td className={TDR}>{inr(l.totalCost)}</td>
          <td className={TDR}>
            <Pill tone={l.margin < 0 ? "tone-critical" : "tone-good"}>{inr(l.margin)}</Pill>
          </td>
          <td className={TDR}>{l.marginPct}%</td>
          <td className={TDR}>₹{l.costPerKm.toFixed(2)}</td>
        </tr>
      ))}
    </DataTable>
  );
}

/** Cost and margin by vehicle, route and client (admin only). Income is from an uploaded freight Excel, or an assumed rate. */
export function MilkProfitability({ view }: { view: FleetView }) {
  const [days, setDays] = useState<"30" | "7">("30");
  const [freight, setFreight] = useState<Record<string, FreightEntry>>({});
  const [message, setMessage] = useState<string[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const rates = DEFAULT_RATES;

  const { vehicles, routes, clients, total } = useMemo(() => {
    const w = { fromMs: view.nowMs - Number(days) * DAY_MS, toMs: view.nowMs };
    const lines = new Map(view.vehicles.map((v) => [v.id, vehicleProfit(v, view.trips, view.ds.fuel, view.ds.maintenance, w, rates, freight)]));
    // Each vehicle is counted on its most frequent route.
    const byRoute = new Map<string, Vehicle[]>();
    for (const v of view.vehicles) {
      const counts = new Map<string, number>();
      for (const t of view.ds.trips) if (t.vehicleId === v.id) counts.set(t.routeId, (counts.get(t.routeId) ?? 0) + 1);
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (top) byRoute.set(top, [...(byRoute.get(top) ?? []), v]);
    }
    const byMargin = (a: ProfitLine, b: ProfitLine) => a.margin - b.margin;
    return {
      vehicles: [...lines.values()].sort(byMargin),
      routes: routeProfit(view.ds.routes, lines, byRoute).filter((l) => l.trips > 0).sort(byMargin),
      clients: view.ds.clients.map((c) => sumLines(c.id, CLIENT_NAME[c.id]!, view.vehicles.filter((v) => v.clientId === c.id).map((v) => lines.get(v.id)!))),
      total: sumLines("all", "Fleet", [...lines.values()]),
    };
  }, [view, days, freight, rates]);

  const upload = async (f: File | undefined) => {
    if (!f) return;
    const read = await readXlsx(f);
    if (file.current) file.current.value = "";
    if ("fatal" in read) return setMessage([read.fatal]);
    const result = checkFreightSheet(read.rows, { vehicles: view.vehicles, trips: view.trips, existing: freight });
    if (result.fatal) return setMessage([result.fatal]);
    const added = result.rows.flatMap((r) => (r.value ? [r.value] : []));
    setFreight((old) => ({ ...old, ...Object.fromEntries(added.map((e) => [e.tripId, e])) }));
    setMessage([`${added.length} freight lines matched to trips.`, ...result.rows.filter((r) => r.status === "skip").map((r) => `Row ${r.row} (${r.vehicle}) skipped: ${r.notes.join(" ")}`)]);
  };
  const template = () => void downloadXlsx("milk-demo-freight-sheet", sampleFreightSheet(view.vehicles, view.trips, rates, { problems: false }), "Freight");
  const losses = vehicles.filter((l) => l.margin < 0).length;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <FilterChips
          label="Days"
          value={days}
          onChange={setDays}
          options={[
            { value: "30", label: "Last 30 days" },
            { value: "7", label: "Last 7 days" },
          ]}
        />
        <span className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={template}>
            Sample freight Excel
          </Button>
          <input ref={file} type="file" accept=".xlsx" className="hidden" aria-label="Freight Excel file" onChange={(e) => void upload(e.target.files?.[0])} />
          <Button size="sm" variant="outline" onClick={() => file.current?.click()}>
            <FileUp aria-hidden /> Use freight Excel
          </Button>
          {Object.keys(freight).length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => { setFreight({}); setMessage([]); }}>
              Remove freight data
            </Button>
          )}
        </span>
      </div>
      {message.length > 0 && (
        <ul role="status" className="rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem]">
          {message.slice(0, 6).map((m) => (
            <li key={m}>{m}</li>
          ))}
          {message.length > 6 && <li className="text-ink-3">{message.length - 6} more rows skipped.</li>}
        </ul>
      )}
      <p className="rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem] text-ink-2">
        <b className="font-semibold">Assumed figures.</b> {total.freightTrips > 0 ? `${total.freightTrips} of ${total.trips} trips use the freight from your Excel; the rest use` : "No freight Excel is loaded, so income uses"} ₹{rates.assumedRateAcPerKm} per loaded km for A/C containers and ₹{rates.assumedRateTankerPerKm} for tankers. Driver cost ₹{nf(rates.assumedDriverCostPerDay)} per trip-day and toll ₹{rates.assumedTollPerKm} per km are assumed (marked *). The Excel is read in your browser and is not uploaded or saved.
      </p>
      <SummaryStrip
        items={[
          { label: "Income", value: inr(total.revenue), icon: IndianRupee, tone: "brand" },
          { label: "Operating cost", value: inr(total.totalCost), icon: Wallet, tone: "info" },
          { label: "Margin", value: inr(total.margin), icon: total.margin < 0 ? TrendingDown : TrendingUp, tone: total.margin < 0 ? "bad" : "good" },
          { label: "Margin %", value: `${total.marginPct}%`, icon: Percent, tone: total.marginPct < 10 ? "warn" : "good" },
          { label: "Empty running", value: `${total.emptyPct}%`, icon: RouteIcon, tone: total.emptyPct > HIGH_EMPTY ? "warn" : "info" },
          { label: "Vehicles at a loss", value: losses, icon: TrendingDown, tone: losses ? "bad" : "good" },
        ]}
      />
      <Panel title="Cost by client" description={`Last ${days} days. Driver and toll are assumed.`}>
        <StackedBarChart
          rows={clients.map((c) => ({ label: c.label, fuel: c.fuelCost, driver: c.driverCost, toll: c.tollCost, maintenance: c.maintenanceCost }))}
          series={[
            { key: "fuel", label: "Diesel", slot: 1 },
            { key: "driver", label: "Driver*", slot: 2 },
            { key: "toll", label: "Toll*", slot: 3 },
            { key: "maintenance", label: "Maintenance", slot: 4 },
          ]}
          summary="Operating cost per client by kind of cost"
          valueLabel="rupees"
          height={260}
          format={inr}
        />
      </Panel>
      <Panel title="By client" bodyClassName="p-0">
        <ProfitTable first="Client" lines={clients} />
      </Panel>
      <Panel title="By route" description="Each vehicle is counted on its most frequent route. Lowest margin first." bodyClassName="p-0">
        <ProfitTable first="Route" lines={routes} />
      </Panel>
      <Panel title="By vehicle" description="Lowest margin first. Tankers come back empty, so a per-loaded-km rate can show them at a loss." bodyClassName="p-0">
        <ProfitTable first="Vehicle" lines={vehicles} />
      </Panel>
    </div>
  );
}
