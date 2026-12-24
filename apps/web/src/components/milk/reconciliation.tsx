"use client";

import { CheckCircle2, FileSpreadsheet, FileUp, Flag, Scale, TriangleAlert } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { type ReconAction, useReconReviews } from "@/lib/milk/decisions";
import type { FleetView } from "@/lib/milk/engine";
import { demoStatement, parseStatement, reconcile, type ReconLine, type ReconOutcome, reconSummary, STATEMENT_HEADERS } from "@/lib/milk/reconciliation";
import { DEFAULT_RATES } from "@/lib/milk/settings";
import type { BillingStatementRow } from "@/lib/milk/types";
import { downloadXlsx, readXlsx } from "@/lib/milk/xlsx";
import { More } from "./milk-detail";
import { isoDay, nf, Pill, TD, TDR, TH, THR } from "./milk-ui";

const OUTCOME: Record<ReconOutcome, { label: string; tone: string }> = {
  matched: { label: "Matched", tone: "tone-good" },
  over_billed: { label: "Over-billed", tone: "tone-critical" },
  under_billed: { label: "Under-billed", tone: "tone-warning" },
  duplicate_billing: { label: "Billed twice", tone: "tone-critical" },
  missing_in_statement: { label: "Not billed", tone: "tone-warning" },
  no_gps_trip: { label: "No GPS trip", tone: "tone-info" },
};
const ACTION: Record<ReconAction, string> = { accept: "Accept difference", raise: "Raise with Shreeja", error: "Mark as error" };
type Filter = "issues" | "all" | ReconOutcome;
const PAGE = 25;

interface Statement {
  name: string;
  rows: BillingStatementRow[];
  errors: string[];
}

const rowsOf = (rows: BillingStatementRow[]) => [STATEMENT_HEADERS, ...rows.map((r) => [r.rowNo, r.vehicleRegistration, r.tripDate, r.route, r.statementKm, r.reference])];

/** Shreeja's km statement against GPS trips and odometer (admin only). Differences are flagged for review; no record changes. */
export function MilkReconciliation({ view }: { view: FleetView }) {
  const [statement, setStatement] = useState<Statement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("issues");
  const [shown, setShown] = useState(PAGE);
  const [reviews, review] = useReconReviews();
  const file = useRef<HTMLInputElement>(null);
  const rules = DEFAULT_RATES;

  const tankers = useMemo(() => view.vehicles.filter((v) => v.clientId === "shreeja"), [view]);
  const trips = useMemo(() => view.trips.filter((t) => t.clientId === "shreeja" && t.actualReturn && Date.parse(t.actualReturn) >= view.windows.last30.fromMs), [view]);
  const demo = useMemo(() => demoStatement(trips, tankers), [trips, tankers]);
  const lines = useMemo(
    () => (statement ? reconcile(statement.rows, trips, tankers, { tolerancePct: rules.reconTolerancePct, toleranceKm: rules.reconToleranceKm, dateWindowDays: rules.reconDateWindowDays }) : []),
    [statement, trips, tankers, rules],
  );
  const sum = reconSummary(lines);
  const issues = lines.filter((l) => l.outcome !== "matched");
  const list = filter === "all" ? lines : filter === "issues" ? issues : lines.filter((l) => l.outcome === filter);
  const keyOf = (l: ReconLine) => `${statement?.name}:${l.date}:${l.vehicleRegistration}:${l.key}`;

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    const read = await readXlsx(f);
    if (file.current) file.current.value = "";
    if ("fatal" in read) return setError(read.fatal);
    const parsed = parseStatement(read.rows);
    if (parsed.fatal) return setError(parsed.fatal);
    setStatement({ name: f.name, rows: parsed.rows, errors: parsed.errors });
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Panel
        title="Billing statement"
        description={`${trips.length} completed GPS trips of ${tankers.length} Shreeja tankers in the last 30 days. Matched within ±${rules.reconTolerancePct}% or ±${rules.reconToleranceKm} km, date ±${rules.reconDateWindowDays} day.`}
      >
        <div className="flex flex-wrap gap-2">
          <input ref={file} type="file" accept=".xlsx" className="hidden" aria-label="Statement Excel file" onChange={(e) => void upload(e.target.files?.[0])} />
          <Button size="sm" onClick={() => file.current?.click()}>
            <FileUp aria-hidden /> Choose statement (.xlsx)
          </Button>
          <Button size="sm" variant="outline" onClick={() => { setError(null); setStatement({ name: "Demo statement", rows: demo, errors: [] }); }}>
            Use demo statement
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void downloadXlsx("milk-demo-statement", rowsOf(demo), "Statement")}>
            <FileSpreadsheet aria-hidden /> Download demo statement
          </Button>
        </div>
        <p className="mt-3 text-[0.8125rem] text-ink-3">The sheet needs Vehicle No, Trip Date and Statement KM. It is read in your browser and is not uploaded or saved.</p>
        {error && (
          <p role="alert" className="tone-critical mt-3 rounded-xl px-4 py-3 text-sm">
            {error}
          </p>
        )}
        {statement && statement.errors.length > 0 && <p className="tone-warning mt-3 rounded-xl px-4 py-3 text-[0.8125rem]">{statement.errors.length} rows skipped. {statement.errors.slice(0, 3).join(" ")}</p>}
      </Panel>

      {!statement ? (
        <Panel>
          <EmptyState icon={Scale} title="No statement yet" text="Choose Shreeja's statement, or use the demo statement to see how differences are flagged." />
        </Panel>
      ) : (
        <>
          <SummaryStrip
            items={[
              { label: "Matched", value: sum.matched, icon: CheckCircle2, tone: "good" },
              { label: `Over-billed (+${nf(sum.overKm)} km)`, value: sum.over, icon: TriangleAlert, tone: sum.over ? "bad" : "good" },
              { label: `Under-billed (−${nf(sum.underKm)} km)`, value: sum.under, icon: TriangleAlert, tone: sum.under ? "warn" : "good" },
              { label: "Billed twice", value: sum.duplicate, icon: Flag, tone: sum.duplicate ? "bad" : "good" },
              { label: `Not billed (${nf(sum.missingKm)} km)`, value: sum.missing, icon: Flag, tone: sum.missing ? "warn" : "good" },
              { label: "No GPS trip", value: sum.noGps, icon: Flag, tone: sum.noGps ? "info" : "good" },
            ]}
          />
          <Panel title="Results" description={`${statement.name}: ${statement.rows.length} rows. ${issues.filter((l) => reviews[keyOf(l)]).length} of ${issues.length} differences reviewed.`} bodyClassName="p-0">
            <div className="overflow-x-auto px-5 pb-3 sm:px-6">
              <FilterChips
                label="Outcome"
                scrollOnPhone
                value={filter}
                onChange={(f) => {
                  setFilter(f);
                  setShown(PAGE);
                }}
                options={[
                  { value: "issues", label: "Needs review", count: issues.length },
                  { value: "all", label: "All", count: lines.length },
                  ...(Object.keys(OUTCOME) as ReconOutcome[]).map((o) => ({ value: o, label: OUTCOME[o].label, count: lines.filter((l) => l.outcome === o).length })),
                ]}
              />
            </div>
            <DataTable
              head={
                <>
                  <th className={TH}>Date</th>
                  <th className={TH}>Vehicle</th>
                  <th className={TH}>Route</th>
                  <th className={THR}>GPS km</th>
                  <th className={THR}>Odometer km</th>
                  <th className={THR}>Statement km</th>
                  <th className={THR}>Difference</th>
                  <th className={TH}>Outcome</th>
                  <th className={TH}>Review</th>
                </>
              }
            >
              {list.slice(0, shown).map((l) => (
                <tr key={l.key}>
                  <td className={`num ${TD}`}>{isoDay(l.date)}</td>
                  <td className={`${TD} font-medium`}>{l.vehicleRegistration}</td>
                  <td className={TD}>
                    {l.route || "—"}
                    <span className="block text-xs text-ink-3">{l.tripId}</span>
                  </td>
                  <td className={TDR}>{l.gpsKm === undefined ? "—" : nf(l.gpsKm)}</td>
                  <td className={TDR}>{l.odometerKm === undefined ? "—" : nf(l.odometerKm)}</td>
                  <td className={TDR}>{l.statementKm === undefined ? "—" : nf(l.statementKm)}</td>
                  <td className={TDR}>{l.diffKm === undefined ? "—" : `${l.diffKm > 0 ? "+" : ""}${nf(l.diffKm)} km (${l.diffPct}%)`}</td>
                  <td className={TD}>
                    <Pill tone={OUTCOME[l.outcome].tone}>{OUTCOME[l.outcome].label}</Pill>
                    <span className="block max-w-56 text-xs whitespace-normal text-ink-3">{l.note}</span>
                  </td>
                  <td className={TD}>
                    {l.outcome === "matched" ? (
                      <span className="text-ink-3">—</span>
                    ) : reviews[keyOf(l)] ? (
                      <span className="flex items-center gap-2">
                        <Pill tone="tone-neutral">{ACTION[reviews[keyOf(l)]!]}</Pill>
                        <Button size="xs" variant="ghost" onClick={() => review(keyOf(l), null)}>
                          Undo
                        </Button>
                      </span>
                    ) : (
                      <span className="flex gap-1.5">
                        {(Object.keys(ACTION) as ReconAction[]).map((a) => (
                          <Button key={a} size="xs" variant="outline" onClick={() => review(keyOf(l), a)}>
                            {ACTION[a]}
                          </Button>
                        ))}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </DataTable>
            <More shown={shown} total={list.length} onMore={() => setShown(shown + PAGE)} />
          </Panel>
        </>
      )}
    </div>
  );
}
