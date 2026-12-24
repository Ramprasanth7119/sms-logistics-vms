"use client";

import { AlertOctagon, CalendarX, FileClock, Gauge, IndianRupee, Wrench } from "lucide-react";
import { useMemo, useState } from "react";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import type { FleetView } from "@/lib/milk/engine";
import { DAY_MS } from "@/lib/milk/generate";
import { documentItems, licenceItems, maintenanceSummary, serviceDue, type DocStatus } from "@/lib/milk/maintenance";
import { DOC_STATE } from "./fleet";
import { More } from "./milk-detail";
import { inr, isoDay, nf, Pill, TD, TDR, TH, THR } from "./milk-ui";

const SERVICE = { overdue: { label: "Overdue", tone: "tone-critical" }, due: { label: "Due soon", tone: "tone-warning" }, ok: { label: "OK", tone: "tone-good" } };
type Tab = "documents" | "service" | "history" | "breakdowns";
const PAGE = 20;

/** Documents and licences, service intervals, work done and repeat breakdowns. Read only. */
export function MilkMaintenance({ view }: { view: FleetView }) {
  const [tab, setTab] = useState<Tab>("documents");
  const [doc, setDoc] = useState<DocStatus | "all">("all");
  const [shown, setShown] = useState(PAGE);
  const reg = (id: string) => view.vehicleById.get(id)?.registration ?? id;
  const warn = view.settings.docWarnDays;

  const docs = useMemo(() => documentItems(view.vehicles, view.nowMs, warn), [view, warn]);
  const licences = useMemo(() => licenceItems(view.ds.drivers, view.nowMs, warn), [view, warn]);
  const services = useMemo(() => view.vehicles.map((v) => ({ v, s: serviceDue(v) })).sort((a, b) => a.s.kmLeft - b.s.kmLeft), [view]);
  const records = useMemo(() => view.ds.maintenance.filter((m) => view.vehicleById.has(m.vehicleId)).sort((a, b) => b.on.localeCompare(a.on)), [view]);
  const since = (days: number) => new Date(view.nowMs - days * DAY_MS).toISOString().slice(0, 10);
  const breakdowns = maintenanceSummary(view.vehicles, view.ds.maintenance, since(120))
    .filter((m) => m.breakdowns > 0)
    .sort((a, b) => b.breakdowns - a.breakdowns || b.totalCost - a.totalCost);

  const expired = docs.filter((d) => d.status === "expired").length;
  const due = docs.filter((d) => d.status === "due").length;
  const overdue = services.filter((x) => x.s.status === "overdue").length;
  const soon = services.filter((x) => x.s.status === "due").length;
  const spend = records.filter((r) => r.on >= since(90)).reduce((s, r) => s + r.cost, 0);
  const docRows = docs.filter((d) => doc === "all" || d.status === doc);

  const months = Array.from({ length: 6 }, (_, i) => {
    const now = new Date(view.nowMs + 5.5 * 3_600_000);
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (5 - i), 1));
    const mine = records.filter((r) => r.on.startsWith(d.toISOString().slice(0, 7)));
    const sum = (kinds: string[]) => mine.filter((r) => kinds.includes(r.kind)).reduce((s, r) => s + r.cost, 0);
    return {
      label: d.toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" }),
      service: sum(["Engine oil", "General service"]),
      parts: sum(["Tyre", "Battery"]),
      reefer: sum(["A/C & reefer"]),
      breakdown: sum(["Breakdown"]),
    };
  });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <SummaryStrip
        items={[
          { label: "Expired documents", value: expired, icon: CalendarX, tone: expired ? "bad" : "good", onClick: () => { setTab("documents"); setDoc("expired"); } },
          { label: `Due in ${warn} days`, value: due, icon: FileClock, tone: due ? "warn" : "good", onClick: () => { setTab("documents"); setDoc("due"); } },
          { label: "Service overdue", value: overdue, icon: Gauge, tone: overdue ? "bad" : "good", onClick: () => setTab("service") },
          { label: "Service due soon", value: soon, icon: Wrench, tone: soon ? "warn" : "good", onClick: () => setTab("service") },
          { label: "Breakdowns, 120 days", value: breakdowns.reduce((s, m) => s + m.breakdowns, 0), icon: AlertOctagon, tone: breakdowns.length ? "warn" : "good", onClick: () => setTab("breakdowns") },
          { label: "Spend, 90 days", value: inr(spend), icon: IndianRupee, tone: "info", onClick: () => setTab("history") },
        ]}
      />
      <div className="overflow-x-auto">
        <FilterChips
          label="Section"
          scrollOnPhone
          value={tab}
          onChange={(t) => {
            setTab(t);
            setShown(PAGE);
          }}
          options={[
            { value: "documents", label: "Documents", count: expired + due },
            { value: "service", label: "Service", count: overdue + soon },
            { value: "history", label: "History", count: records.length },
            { value: "breakdowns", label: "Breakdowns", count: breakdowns.length },
          ]}
        />
      </div>

      {tab === "documents" && (
        <>
          <Panel title="Vehicle documents" description="FC, insurance, permit, PUC and road tax. Earliest expiry first." bodyClassName="p-0">
            <div className="overflow-x-auto px-5 pb-3 sm:px-6">
              <FilterChips
                label="Document state"
                scrollOnPhone
                value={doc}
                onChange={(d) => {
                  setDoc(d);
                  setShown(PAGE);
                }}
                options={[
                  { value: "all", label: "All" },
                  { value: "expired", label: "Expired", count: expired },
                  { value: "due", label: "Due soon", count: due },
                  { value: "valid", label: "Valid" },
                ]}
              />
            </div>
            <DataTable
              head={
                <>
                  <th className={TH}>Vehicle</th>
                  <th className={TH}>Document</th>
                  <th className={TH}>Number</th>
                  <th className={THR}>Valid till</th>
                  <th className={THR}>Days left</th>
                  <th className={TH}>State</th>
                </>
              }
            >
              {docRows.slice(0, shown).map((d) => (
                <tr key={`${d.vehicleId}-${d.kind}`}>
                  <td className={`${TD} font-medium`}>{reg(d.vehicleId)}</td>
                  <td className={TD}>{d.kind}</td>
                  <td className={`num ${TD} text-ink-3`}>{d.number}</td>
                  <td className={TDR}>{isoDay(d.expiresOn)}</td>
                  <td className={TDR}>{d.daysLeft < 0 ? `${-d.daysLeft} over` : d.daysLeft}</td>
                  <td className={TD}>
                    <Pill tone={DOC_STATE[d.status].tone}>{DOC_STATE[d.status].label}</Pill>
                  </td>
                </tr>
              ))}
            </DataTable>
            <More shown={shown} total={docRows.length} onMore={() => setShown(shown + PAGE)} />
          </Panel>
          <Panel title="Driver licences" description={`Expired or expiring within ${warn} days.`}>
            {licences.length === 0 ? (
              <p className="text-sm text-ink-3">All driver licences are valid beyond {warn} days.</p>
            ) : (
              <ul className="divide-y divide-border">
                {licences.map((l) => (
                  <li key={l.driver.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
                    <span>
                      <b className="font-medium">{l.driver.name}</b> <span className="text-ink-3">{reg(l.driver.vehicleId)}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="num text-ink-3">{isoDay(l.driver.licenceExpiresOn)}</span>
                      <Pill tone={DOC_STATE[l.status].tone}>{l.status === "expired" ? "Expired" : `${l.daysLeft} days left`}</Pill>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}

      {tab === "service" && (
        <Panel title="Service schedule" description="Least km left first. Due soon means within 1,500 km." bodyClassName="p-0">
          <DataTable
            head={
              <>
                <th className={TH}>Vehicle</th>
                <th className={THR}>Odometer (km)</th>
                <th className={THR}>Next service at</th>
                <th className={THR}>Km left</th>
                <th className={THR}>Last service</th>
                <th className={TH}>State</th>
              </>
            }
          >
            {services.map(({ v, s }) => (
              <tr key={v.id}>
                <td className={`${TD} font-medium`}>{v.registration}</td>
                <td className={TDR}>{nf(v.odometerKm)}</td>
                <td className={TDR}>{nf(v.nextServiceKm)}</td>
                <td className={TDR}>{s.kmLeft <= 0 ? `${nf(-s.kmLeft)} over` : nf(s.kmLeft)}</td>
                <td className={TDR}>{isoDay(v.lastServiceOn)}</td>
                <td className={TD}>
                  <Pill tone={SERVICE[s.status].tone}>{SERVICE[s.status].label}</Pill>
                </td>
              </tr>
            ))}
          </DataTable>
        </Panel>
      )}

      {tab === "history" && (
        <>
          <Panel title="Spend by month" description="Last 6 months, by type of work.">
            <StackedBarChart
              rows={months}
              series={[
                { key: "service", label: "Service and oil", slot: 1 },
                { key: "parts", label: "Tyres and battery", slot: 2 },
                { key: "reefer", label: "A/C and reefer", slot: 3 },
                { key: "breakdown", label: "Breakdown", slot: 4, color: "var(--status-critical)" },
              ]}
              summary="Maintenance spend per month by type of work"
              valueLabel="rupees"
              height={260}
              format={inr}
            />
          </Panel>
          <Panel title="Work done" bodyClassName="p-0">
            <DataTable
              head={
                <>
                  <th className={TH}>Date</th>
                  <th className={TH}>Vehicle</th>
                  <th className={TH}>Work</th>
                  <th className={THR}>Odometer (km)</th>
                  <th className={THR}>Cost</th>
                  <th className={TH}>Workshop</th>
                  <th className={TH}>Note</th>
                </>
              }
            >
              {records.slice(0, shown).map((r) => (
                <tr key={r.id}>
                  <td className={`num ${TD}`}>{isoDay(r.on)}</td>
                  <td className={`${TD} font-medium`}>{reg(r.vehicleId)}</td>
                  <td className={TD}>{r.kind}</td>
                  <td className={TDR}>{nf(r.odometerKm)}</td>
                  <td className={TDR}>{inr(r.cost)}</td>
                  <td className={TD}>{r.workshop}</td>
                  <td className="min-w-48 px-4 py-3 text-ink-3">{r.note}</td>
                </tr>
              ))}
            </DataTable>
            <More shown={shown} total={records.length} onMore={() => setShown(shown + PAGE)} />
          </Panel>
        </>
      )}

      {tab === "breakdowns" && (
        <Panel title="Repeat breakdowns" description="Vehicles with a breakdown in 120 days; two or more means a repeat fault." bodyClassName="p-0">
          {breakdowns.length === 0 ? (
            <EmptyState icon={Wrench} title="No breakdowns" text="No vehicle broke down in the last 120 days." />
          ) : (
            <DataTable
              head={
                <>
                  <th className={TH}>Vehicle</th>
                  <th className={THR}>Breakdowns</th>
                  <th className={THR}>Jobs</th>
                  <th className={THR}>Spend</th>
                  <th className={TH} />
                </>
              }
            >
              {breakdowns.map((m) => (
                <tr key={m.vehicleId}>
                  <td className={`${TD} font-medium`}>{reg(m.vehicleId)}</td>
                  <td className={TDR}>{m.breakdowns}</td>
                  <td className={TDR}>{m.records}</td>
                  <td className={TDR}>{inr(m.totalCost)}</td>
                  <td className={TD}>{m.breakdowns >= 2 && <Pill tone="tone-critical">Repeat fault: inspect</Pill>}</td>
                </tr>
              ))}
            </DataTable>
          )}
        </Panel>
      )}
    </div>
  );
}
