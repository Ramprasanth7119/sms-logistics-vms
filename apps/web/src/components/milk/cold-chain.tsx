"use client";

import { Check, CheckCircle2, Snowflake, Thermometer, Timer } from "lucide-react";
import { useMemo, useState } from "react";
import { TrendLineChart } from "@/components/charts/line-chart";
import { NativeSelect } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { useBreachResponses, useSeenAlerts } from "@/lib/milk/decisions";
import { breachKey } from "@/lib/milk/response";
import { type FleetView, type TempIncident } from "@/lib/milk/engine";
import { temperatureSeries } from "@/lib/milk/telemetry";
import type { TempStatus } from "@/lib/milk/temperature";
import { cn } from "@/lib/utils";
import { BreachResponse, ResponsePill } from "./breach-response";
import { CLIENT_NAME, dayTime, duration, hhmm, Pill, TEMP_STATUS, tempRank } from "./milk-ui";

type Filter = "all" | "incident" | "excursion" | "ok";
const incidentKey = (i: TempIncident) => `${i.vehicleId}|${i.start}`;

/** Cold chain: live reefer temperatures, the 5 °C / 25-minute rule and the incident list (AIF-TMP-01 to 05). */
export function MilkColdChain({ view }: { view: FleetView }) {
  const { tempThresholdC: limit, tempSustainMin: sustain } = view.settings;
  const [filter, setFilter] = useState<Filter>("all");
  const [showShort, setShowShort] = useState(false);
  const [seen, setSeen] = useSeenAlerts();
  const [responses] = useBreachResponses();

  const cold = useMemo(() => view.vehicles.filter((v) => v.hasTemperatureSensor), [view]);
  const [chartId, setChartId] = useState(() => cold.find((v) => view.tempStatus.get(v.id) === "incident")?.id ?? cold[0]?.id ?? "");

  const rows = useMemo(
    () =>
      cold.map((v) => {
        const last = temperatureSeries(view.ds, v, view.nowMs - 20 * 60_000, view.nowMs).at(-1);
        return { v, status: (view.tempStatus.get(v.id) ?? "no_sensor") as TempStatus, last };
      }),
    [view, cold],
  );
  const counts = {
    all: rows.length,
    incident: rows.filter((r) => r.status === "incident").length,
    excursion: rows.filter((r) => r.status === "excursion").length,
    ok: rows.filter((r) => r.status === "ok" || r.status === "reefer_off").length,
  };
  const shown = rows
    .filter((r) => (filter === "all" ? true : filter === "ok" ? r.status === "ok" || r.status === "reefer_off" : r.status === filter))
    .sort((a, b) => tempRank(a.status) - tempRank(b.status) || (b.last?.celsius ?? 0) - (a.last?.celsius ?? 0));

  const since = view.nowMs - 7 * 86_400_000;
  const incidents = view.tempIncidents.filter((i) => Date.parse(i.start) >= since && (showShort || i.isIncident || i.ongoing));
  const open = view.tempIncidents.filter((i) => (i.isIncident || i.ongoing) && Date.parse(i.start) >= since && !seen[incidentKey(i)]).length;

  const chartVehicle = view.vehicleById.get(chartId);
  const chartRows = useMemo(() => {
    if (!chartVehicle) return [];
    return temperatureSeries(view.ds, chartVehicle, view.nowMs - 12 * 3_600_000, view.nowMs)
      .filter((_, i) => i % 3 === 0)
      .map((r) => ({ label: hhmm(r.at), temp: r.celsius, limit }));
  }, [view, chartVehicle, limit]);

  return (
    <div className="grid gap-4">
      <SummaryStrip
        items={[
          { label: "A/C containers with a sensor", value: cold.length, icon: Snowflake, tone: "brand" },
          { label: "In incident now", value: counts.incident, icon: Thermometer, tone: counts.incident ? "bad" : "good" },
          { label: "Rising, not yet an incident", value: counts.excursion, icon: Timer, tone: counts.excursion ? "warn" : "good" },
          { label: "Incidents not yet seen (7 days)", value: open, icon: CheckCircle2, tone: open ? "warn" : "good" },
        ]}
      />
      <p className="text-[0.8125rem] text-ink-3">
        Rule: a reefer above {limit} °C is only an incident after {sustain} minutes, so a short rise is not a false alarm. Empty vehicles are not judged, because the reefer is usually off. The Shreeja tankers carry no reefer sensor.
      </p>

      <Panel
        title="Live temperatures"
        description="Latest reading of every A/C container."
        actions={
          <div className="overflow-x-auto">
            <FilterChips
              label="Status"
              scrollOnPhone
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All", count: counts.all },
                { value: "incident", label: "Incident", count: counts.incident },
                { value: "excursion", label: "Rising", count: counts.excursion },
                { value: "ok", label: "Within limit", count: counts.ok },
              ]}
            />
          </div>
        }
        bodyClassName="p-0"
      >
        {shown.length === 0 ? (
          <EmptyState icon={Snowflake} title="Nothing in this group" text="No container matches this status." />
        ) : (
          <DataTable
            head={
              <>
                <th className="px-4 py-2.5 font-medium">Vehicle</th>
                <th className="px-4 py-2.5 font-medium">Client</th>
                <th className="px-4 py-2.5 text-right font-medium">Temperature</th>
                <th className="px-4 py-2.5 font-medium">Load</th>
                <th className="px-4 py-2.5 font-medium">Reefer</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">
                  <span className="sr-only">History</span>
                </th>
              </>
            }
          >
            {shown.map(({ v, status, last }) => (
              <tr key={v.id} className={cn(chartId === v.id && "bg-surface-inset/60")}>
                <td className="px-4 py-3 font-medium whitespace-nowrap">{v.registration}</td>
                <td className="px-4 py-3 text-ink-3">{CLIENT_NAME[v.clientId]}</td>
                <td className={cn("num px-4 py-3 text-right font-semibold", last && last.celsius > limit && last.loaded && "text-status-critical")}>{last ? `${last.celsius} °C` : "—"}</td>
                <td className="px-4 py-3">{last ? (last.loaded ? "Loaded" : "Empty") : "—"}</td>
                <td className="px-4 py-3">{last ? (last.compressorOn ? "Compressor on" : "Compressor off") : "—"}</td>
                <td className="px-4 py-3">
                  <Pill tone={TEMP_STATUS[status].tone}>{TEMP_STATUS[status].label}</Pill>
                </td>
                <td className="px-4 py-3 text-right">
                  <Button size="xs" variant="outline" onClick={() => setChartId(v.id)} aria-pressed={chartId === v.id}>
                    History
                  </Button>
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </Panel>

      <Panel
        title="Temperature history, last 12 hours"
        description="Readings every 15 minutes from the reefer sensor (demo data)."
        actions={
          <NativeSelect aria-label="Container" className="h-9 w-auto min-w-44" value={chartId} onChange={(e) => setChartId(e.target.value)}>
            {cold.map((v) => (
              <option key={v.id} value={v.id}>
                {v.registration} · {CLIENT_NAME[v.clientId]}
              </option>
            ))}
          </NativeSelect>
        }
      >
        <TrendLineChart
          rows={chartRows}
          series={[
            { key: "temp", label: "Temperature", slot: 1 },
            { key: "limit", label: `Limit ${limit} °C`, slot: 4, color: "var(--status-critical)" },
          ]}
          summary={`Reefer temperature of ${chartVehicle?.registration ?? "the container"} over the last 12 hours against the ${limit} °C limit`}
          height={240}
          format={(n) => `${n} °C`}
        />
      </Panel>

      <Panel
        title="Temperature incidents, last 7 days"
        description="Highest temperature, time above the limit and whether the container was loaded. Mark each one as seen."
        actions={
          <label className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <input type="checkbox" className="size-4 accent-primary" checked={showShort} onChange={(e) => setShowShort(e.target.checked)} />
            Also show short rises (under {sustain} min)
          </label>
        }
        bodyClassName="p-0"
      >
        {incidents.length === 0 ? (
          <EmptyState icon={CheckCircle2} title="No incidents" text="No container stayed above the limit long enough." />
        ) : (
          <DataTable
            head={
              <>
                <th className="px-4 py-2.5 font-medium">Vehicle</th>
                <th className="px-4 py-2.5 font-medium">Started</th>
                <th className="px-4 py-2.5 text-right font-medium">Time above {limit} °C</th>
                <th className="px-4 py-2.5 text-right font-medium">Highest</th>
                <th className="px-4 py-2.5 font-medium">Load</th>
                <th className="px-4 py-2.5 font-medium">Result</th>
                <th className="px-4 py-2.5 font-medium">Seen</th>
                <th className="px-4 py-2.5 font-medium">Response</th>
              </>
            }
          >
            {incidents.map((i) => {
              const key = incidentKey(i);
              const at = seen[key];
              return (
                <tr key={key}>
                  <td className="px-4 py-3 font-medium whitespace-nowrap">{view.vehicleById.get(i.vehicleId)?.registration}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{dayTime(i.start)}</td>
                  <td className="num px-4 py-3 text-right">
                    {duration(i.minutesAbove)}
                    {i.ongoing ? " so far" : ""}
                  </td>
                  <td className="num px-4 py-3 text-right font-semibold">{i.maxC} °C</td>
                  <td className="px-4 py-3">{i.loaded ? "Loaded" : "Empty"}</td>
                  <td className="px-4 py-3">
                    {i.isIncident ? <Pill tone={i.loaded ? "tone-critical" : "tone-warning"}>Incident{i.ongoing ? ", still above" : ""}</Pill> : <Pill tone="tone-neutral">Short rise</Pill>}
                    {i.compressorOffSamples > 0 && <span className="ml-2 text-[0.8125rem] text-ink-3">compressor off</span>}
                  </td>
                  <td className="px-4 py-3">
                    {at ? (
                      <span className="inline-flex items-center gap-1 text-[0.8125rem] text-ink-3">
                        <Check className="size-4 text-status-good" aria-hidden /> Seen {hhmm(at)}
                      </span>
                    ) : (
                      <Button size="xs" variant="outline" onClick={() => setSeen(key, new Date().toISOString())}>
                        Mark as seen
                      </Button>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {i.isIncident ? (
                      <span className="inline-flex items-center gap-2">
                        <ResponsePill steps={responses[breachKey("temperature", i.vehicleId, i.start)]} />
                        <BreachResponse
                          breachKey={breachKey("temperature", i.vehicleId, i.start)}
                          title={`Cold-chain breach: ${view.vehicleById.get(i.vehicleId)?.registration ?? ""}`}
                          facts={[
                            ["Started", dayTime(i.start)],
                            ["Above the limit", `${duration(i.minutesAbove)}${i.ongoing ? " so far" : ""}`],
                            ["Highest", `${i.maxC} °C`],
                            ["Load", i.loaded ? "Loaded" : "Empty"],
                          ]}
                        />
                      </span>
                    ) : (
                      <span className="text-[0.8125rem] text-ink-3">Not needed</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </Panel>
    </div>
  );
}
