"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, Users } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { TextInput } from "@/components/common/field";
import { DataTable, EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { PillTabs, TabPanel } from "@/components/common/tabs";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { SLOW_QUERY } from "@/lib/api/query-client";
import { useTenantKey } from "@/lib/api/queries";
import { localToday } from "@/lib/dates";
import { DRIVER_SCORE, type DriverScoreQuery, type DriverScoreRow, type DriverScoreSheet, FACTOR_LABELS, periodRange, SCORE_FACTORS, shiftPeriod } from "@/lib/driver-score";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

type Period = DriverScoreQuery["period"];

const show = (v: number | null, suffix = "") => (v === null ? "—" : `${v.toLocaleString("en-IN")}${suffix}`);
const HEADINGS = ["Score", "Trips", "On time", "Distance", "Overspeed", "Harsh braking", "Idling", "Mileage", "Days worked"];

/** The weekly or monthly score sheet: one row per driver, each with the reasons behind its score. */
export function DriverScores({ tabs }: { tabs: React.ReactNode }) {
  const tenant = useTenantKey();
  const [period, setPeriod] = useState<Period>("month");
  const [date, setDate] = useState(localToday);
  const { from, to } = periodRange(period, date);
  const q = useQuery({
    queryKey: [tenant, "drivers", "scores", period, from],
    queryFn: ({ signal }) => api<DriverScoreSheet>("/driver-scores", { query: { period, date: from }, signal }),
    placeholderData: keepPreviousData,
    ...SLOW_QUERY,
  });
  const isLast = to >= localToday();

  return (
    <>
      <PageHeader
        title="Drivers"
        description={`Driver scores, ${formatDate(from)} to ${formatDate(to)}${q.isFetching && q.data ? " · updating…" : ""}`}
        actions={<ExportExcelButton path="/driver-scores/export" name="driver-scores" permission="report.read" query={{ period, date: from }} />}
      />
      {tabs}
      <TabPanel id="drivers-panel" value="scores">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <PillTabs
          label="Score period"
          panelId="driver-scores-panel"
          className="mb-0"
          tabs={[
            { key: "week", label: "Week" },
            { key: "month", label: "Month" },
          ]}
          value={period}
          onChange={setPeriod}
        />
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label={`Previous ${period}`} onClick={() => setDate(shiftPeriod(period, date, -1))}>
            <ChevronLeft aria-hidden />
          </Button>
          <TextInput
            key={period}
            type={period === "week" ? "date" : "month"}
            aria-label={period === "week" ? "Any day in the week" : "Month"}
            className="w-44"
            value={period === "week" ? date : date.slice(0, 7)}
            onChange={(e) => e.target.value && setDate(period === "week" ? e.target.value : `${e.target.value}-01`)}
          />
          <Button variant="outline" size="icon" aria-label={`Next ${period}`} disabled={isLast} onClick={() => setDate(shiftPeriod(period, date, 1))}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
      </div>

      <TabPanel id="driver-scores-panel" value={period}>
        {q.isError && !q.data ? (
          <QueryError query={q} what="Driver scores" />
        ) : !q.data ? (
          <Skeleton className="h-96" />
        ) : (
          <Panel bodyClassName="p-0">
            {q.data.rows.length ? <ScoreTable rows={q.data.rows} /> : <EmptyState icon={Users} title="No drivers to score" text="Add drivers and complete their trips to see scores." />}
          </Panel>
        )}
      </TabPanel>
      <p className="mt-3 text-xs text-muted-foreground">
        Score out of 100: {SCORE_FACTORS.map((f) => `${FACTOR_LABELS[f].toLowerCase()} ${DRIVER_SCORE.weights[f]}`).join(", ")}. Overspeed, harsh braking and idling are compared per 100 km. A figure with no data shows “—”
        and is left out of the score.
      </p>
      </TabPanel>
    </>
  );
}

function ScoreTable({ rows }: { rows: DriverScoreRow[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <DataTable
      head={
        <>
          <th scope="col" className="px-4 py-2.5 font-medium">
            Driver
          </th>
          {HEADINGS.map((h) => (
            <th key={h} scope="col" className="px-3 py-2.5 text-right font-medium whitespace-nowrap">
              {h}
            </th>
          ))}
        </>
      }
    >
      {rows.map((r) => (
        <Fragment key={r.id}>
          <tr>
            <td className="px-4 py-2.5">
              <Link className="font-medium text-primary hover:underline" href={`/drivers?id=${r.id}`}>
                {r.name}
              </Link>
              <span className="block text-xs text-muted-foreground">
                {r.code}
                {r.vendorName ? ` · ${r.vendorName}` : ""}
              </span>
            </td>
            <td className="px-3 py-2.5 text-right">
              <button
                type="button"
                className="num inline-flex items-center gap-1 text-base font-semibold hover:underline"
                aria-expanded={open === r.id}
                aria-label={`Score ${r.score ?? "not available"} for ${r.name}: show the breakdown`}
                onClick={() => setOpen(open === r.id ? null : r.id)}
              >
                {show(r.score)}
                <ChevronDown className={cn("size-4 text-ink-3", open === r.id && "rotate-180")} aria-hidden />
              </button>
            </td>
            {[
              show(r.trips),
              show(r.onTimePct, "%"),
              show(r.km, " km"),
              show(r.overspeed),
              show(r.harshBraking),
              show(r.idleMinutes, " min"),
              show(r.kmPerLitre, " km/l"),
              show(r.daysWorked),
            ].map((v, i) => (
              <td key={HEADINGS[i + 1]} className="num px-3 py-2.5 text-right whitespace-nowrap">
                {v}
              </td>
            ))}
          </tr>
          {open === r.id && (
            <tr>
              <td colSpan={HEADINGS.length + 1} className="bg-surface-inset px-4 py-3">
                {/* Kept to the screen width and pinned left, so the reasons stay readable on a phone while the table scrolls sideways. */}
                <dl className="sticky left-4 grid max-w-[calc(100vw-4rem)] gap-1.5 text-sm">
                  {r.parts.map((p) => (
                    <div key={p.factor} className="flex flex-wrap gap-x-3">
                      <dt className="w-36 shrink-0 font-medium">{FACTOR_LABELS[p.factor]}</dt>
                      <dd className="num w-16 shrink-0">{p.points === null ? "—" : `${p.points}/100`}</dd>
                      <dd className="text-ink-3">{p.text}</dd>
                    </div>
                  ))}
                </dl>
              </td>
            </tr>
          )}
        </Fragment>
      ))}
    </DataTable>
  );
}
