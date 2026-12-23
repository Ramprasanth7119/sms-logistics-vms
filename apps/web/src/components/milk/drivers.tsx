"use client";

import { AlertTriangle, CheckCircle2, Eye, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { NativeSelect } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, Panel } from "@/components/common/page";
import { FilterChips, Segmented } from "@/components/common/status";
import { attendanceMarks, weeklyDriverScores, weeklyTrend } from "@/lib/milk/driver-periods";
import type { DriverScore } from "@/lib/milk/drivers";
import type { FleetView } from "@/lib/milk/engine";
import { DAY_MS } from "@/lib/milk/generate";
import { tripPoints } from "@/lib/milk/tankers";
import { temperatureSeries, tripPhase, tripsOf } from "@/lib/milk/telemetry";
import { Facts, MilkDetail, RowButton } from "./milk-detail";
import { dayTime, hhmm, isoDay, Pill, TD, TDR, TEMP_STATUS, TH, THR } from "./milk-ui";

const BAND: Record<DriverScore["band"], { label: string; tone: string }> = {
  good: { label: "Good", tone: "tone-good" },
  watch: { label: "Watch", tone: "tone-warning" },
  attention: { label: "Needs attention", tone: "tone-critical" },
};
const MARK = { P: { label: "Present", tone: "tone-good" }, A: { label: "Absent", tone: "tone-critical" }, L: { label: "Leave", tone: "tone-info" } } as const;
const PHASE = { at_origin: "At the plant", loading: "Loading at the plant", outward: "On the way with load", unloading: "Unloading", return: "Coming back", idle: "No trip now" } as const;

type Tab = "scores" | "attendance" | "phone";
type Period = "7" | "30";

/** Driver scorecard (weekly or monthly), attendance of the last 30 days, and what a driver sees. */
export function MilkDrivers({ view }: { view: FleetView }) {
  const [tab, setTab] = useState<Tab>("scores");
  const [period, setPeriod] = useState<Period>("30");
  const [band, setBand] = useState<"all" | DriverScore["band"]>("all");
  const [openId, setOpenId] = useState<string | null>(null);

  const driverBy = useMemo(() => new Map(view.ds.drivers.map((d) => [d.id, d])), [view]);
  const scores = useMemo(() => (period === "7" ? weeklyDriverScores(view) : view.driverScores), [period, view]);
  const trend = useMemo(() => weeklyTrend(view), [view]);
  const reg = (driverId: string) => view.vehicleById.get(driverBy.get(driverId)!.vehicleId)?.registration ?? "—";
  const inBand = (b: DriverScore["band"]) => scores.filter((s) => s.trips > 0 && s.band === b).length;
  const rows = scores.filter((s) => band === "all" || (s.trips > 0 && s.band === band)).sort((a, b) => (a.trips ? a.score : 999) - (b.trips ? b.score : 999));
  const open = openId ? scores.find((s) => s.driverId === openId) : undefined;
  const d = open && driverBy.get(open.driverId)!;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <SummaryStrip
        items={[
          { label: "Drivers", value: scores.length, icon: Users, tone: "brand" },
          { label: "Good", value: inBand("good"), icon: CheckCircle2, tone: "good" },
          { label: "Watch", value: inBand("watch"), icon: Eye, tone: inBand("watch") ? "warn" : "good" },
          { label: "Need attention", value: inBand("attention"), icon: AlertTriangle, tone: inBand("attention") ? "bad" : "good" },
        ]}
      />
      <div className="overflow-x-auto">
        <FilterChips
          label="View"
          scrollOnPhone
          value={tab}
          onChange={setTab}
          options={[
            { value: "scores", label: "Scorecard" },
            { value: "attendance", label: "Attendance" },
            { value: "phone", label: "What a driver sees" },
          ]}
        />
      </div>

      {tab === "scores" && (
        <Panel
          title="Driver scorecard"
          description="On time, speeding, braking, halts, mileage and attendance. Driving events are demo figures. Lowest score first."
          actions={
            <Segmented
              label="Period"
              size="sm"
              value={period}
              onChange={setPeriod}
              options={[
                { value: "7", label: "Weekly" },
                { value: "30", label: "Monthly" },
              ]}
            />
          }
          bodyClassName="p-0"
        >
          <div className="overflow-x-auto px-5 pb-3 sm:px-6">
            <FilterChips
              label="Score band"
              scrollOnPhone
              value={band}
              onChange={setBand}
              options={[{ value: "all", label: "All" }, ...(["attention", "watch", "good"] as const).map((b) => ({ value: b, label: BAND[b].label, count: inBand(b) }))]}
            />
          </div>
          <DataTable
            head={
              <>
                <th className={TH}>Driver</th>
                <th className={TH}>Vehicle</th>
                <th className={THR}>Trips</th>
                <th className={THR}>On time</th>
                <th className={THR}>Overspeed</th>
                <th className={THR}>Harsh brake</th>
                <th className={THR}>Idling (h)</th>
                <th className={THR}>Mileage</th>
                <th className={THR}>Present</th>
                <th className={TH}>Score</th>
              </>
            }
          >
            {rows.map((s) => (
              <tr key={s.driverId}>
                <td className={TD}>
                  <RowButton onClick={() => setOpenId(s.driverId)}>{driverBy.get(s.driverId)!.name}</RowButton>
                </td>
                <td className={TD}>{reg(s.driverId)}</td>
                <td className={TDR}>{s.trips}</td>
                <td className={TDR}>{s.trips ? `${s.onTimePct}%` : "—"}</td>
                <td className={TDR}>{s.overspeed}</td>
                <td className={TDR}>{s.harshBraking}</td>
                <td className={TDR}>{s.idlingHours.toFixed(1)}</td>
                <td className={TDR}>{s.mileagePct === null ? "—" : `${s.mileagePct}%`}</td>
                <td className={TDR}>
                  {s.attendanceDays}/{period}
                </td>
                <td className={TD}>
                  {s.trips ? (
                    <span className="flex items-center gap-2">
                      <b className="num font-semibold">{s.score}</b>
                      <Pill tone={BAND[s.band].tone}>{BAND[s.band].label}</Pill>
                    </span>
                  ) : (
                    <span className="text-ink-3">No trips this week</span>
                  )}
                </td>
              </tr>
            ))}
          </DataTable>
        </Panel>
      )}

      {tab === "attendance" && <Attendance view={view} />}
      {tab === "phone" && <DriverPhone view={view} />}

      <MilkDetail open={!!open} onClose={() => setOpenId(null)} title={d?.name} description={d && `${reg(d.id)} · Demo data`}>
        {open && d && (
          <>
            <Facts
              title={period === "7" ? "Last 7 days" : "Last 30 days"}
              rows={[
                ["Score", open.trips ? `${open.score}/100 (${BAND[open.band].label})` : "No trips"],
                ["Trips", open.trips],
                ["On time", `${open.onTimePct}%`],
                ["Delays not counted against the driver", open.excusedDelays],
                ["Overspeeding", open.overspeed],
                ["Harsh braking", open.harshBraking],
                ["Harsh acceleration", open.harshAcceleration],
                ["Idling", `${open.idlingHours} h`],
                ["Unexplained halts", open.unexplainedStops],
                ["Route deviations", open.deviations],
              ]}
            />
            <Facts title="Score of the last 4 weeks" rows={(trend.get(d.id) ?? []).map((w) => [`Week to ${dayTime(new Date(w.toMs).toISOString()).split(",")[0]}`, w.score ?? "No trips"])} />
            <Facts
              title="Details"
              rows={[
                ["Phone", d.phoneMasked],
                ["Joined", isoDay(d.joinedOn)],
                ["Licence valid till", isoDay(d.licenceExpiresOn)],
              ]}
            />
          </>
        )}
      </MilkDetail>
    </div>
  );
}

function Attendance({ view }: { view: FleetView }) {
  const days = Array.from({ length: 14 }, (_, i) => view.today0 - (13 - i) * DAY_MS);
  const label = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });
  return (
    <Panel title="Attendance" description="Last 14 days, with the total of the last 30. P present, A absent, L leave." bodyClassName="p-0">
      <DataTable
        head={
          <>
            <th className={TH}>Driver</th>
            {days.map((ms) => (
              <th key={ms} className="px-1.5 py-2.5 text-center font-medium whitespace-nowrap">
                {label(ms)}
              </th>
            ))}
            <th className={THR}>Present (30)</th>
          </>
        }
      >
        {view.ds.drivers.map((d) => {
          const marks = attendanceMarks(d);
          return (
            <tr key={d.id}>
              <td className={`${TD} font-medium`}>{d.name}</td>
              {marks.slice(-14).map((m, i) => (
                <td key={days[i]} className="px-1.5 py-3 text-center">
                  <Pill tone={MARK[m].tone} className="px-2">
                    <span aria-label={MARK[m].label}>{m}</span>
                  </Pill>
                </td>
              ))}
              <td className={TDR}>{marks.filter((m) => m === "P").length}</td>
            </tr>
          );
        })}
      </DataTable>
    </Panel>
  );
}

/** The driver's own page on a phone: trip, loading points, box temperature and last 30 days. */
function DriverPhone({ view }: { view: FleetView }) {
  const [vehicleId, setVehicleId] = useState(view.vehicles[0]!.id);
  const v = view.vehicleById.get(vehicleId)!;
  const d = view.ds.drivers.find((x) => x.id === v.driverId)!;
  const ph = tripPhase(tripsOf(view.ds, v.id), v.id, view.nowMs);
  const trip = ph.trip ? view.trips.find((t) => t.id === ph.trip!.id) : undefined;
  const route = trip && view.ds.routes.find((r) => r.id === trip.routeId);
  const temp = v.hasTemperatureSensor ? temperatureSeries(view.ds, v, view.nowMs - 20 * 60_000, view.nowMs).at(-1) : undefined;
  const status = view.tempStatus.get(v.id) ?? "no_sensor";
  const score = view.driverScores.find((s) => s.driverId === d.id);

  return (
    <div className="mx-auto grid w-full max-w-xl gap-4">
      <NativeSelect value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} aria-label="Show as the driver of">
        {view.vehicles.map((x) => (
          <option key={x.id} value={x.id}>
            {x.registration} · {view.ds.drivers.find((y) => y.id === x.driverId)?.name}
          </option>
        ))}
      </NativeSelect>
      <Panel title={`Hello, ${d.name}`} description={route ? route.name : "No trip is given to you now."}>
        {trip && route ? (
          <>
            <p className="text-sm font-medium">{PHASE[ph.phase]}</p>
            <p className="num text-[0.8125rem] text-ink-3">
              Planned to leave {hhmm(trip.plannedDeparture)}, to reach {hhmm(trip.plannedArrival)}
              {trip.actualDeparture ? `. Left ${hhmm(trip.actualDeparture)}.` : "."}
            </p>
            <ol className="mt-3 divide-y divide-border rounded-xl bg-surface-inset px-4">
              {tripPoints(trip, route).map((p) => (
                <li key={p.id + p.role} className="flex justify-between gap-3 py-2 text-[0.8125rem]">
                  <span>
                    <b className="font-medium">{p.name}</b> <span className="text-ink-3">{p.role}</span>
                  </span>
                  <span className="num text-ink-3">{p.arrivedAt ? `Reached ${hhmm(p.arrivedAt)}` : "Not yet"}</span>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </Panel>
      {v.hasTemperatureSensor && (
        <Panel title="Box temperature" description="Demo sensor">
          <p className="flex items-center justify-between gap-3">
            <span className="num text-3xl font-semibold">{temp ? `${temp.celsius.toFixed(1)} °C` : "—"}</span>
            <Pill tone={TEMP_STATUS[status].tone}>{TEMP_STATUS[status].label}</Pill>
          </p>
          <p className="mt-2 text-[0.8125rem] text-ink-3">{status === "incident" || status === "excursion" ? "Too warm. Switch on the A/C now and call the office." : `Keep it below ${view.settings.tempThresholdC} °C when loaded.`}</p>
        </Panel>
      )}
      <Facts
        title="Your last 30 days"
        rows={[
          ["Score", score?.trips ? `${score.score}/100` : "—"],
          ["On time", score?.trips ? `${score.onTimePct}%` : "—"],
          ["Days present", attendanceMarks(d).filter((m) => m === "P").length],
        ]}
      />
    </div>
  );
}
