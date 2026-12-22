"use client";

import { Check, CheckCircle2, ClipboardCheck, Clock, FileSearch, RotateCcw, Snowflake, X } from "lucide-react";
import { useMemo, useState } from "react";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { type Decision, useDecisions } from "@/lib/milk/decisions";
import type { FleetView } from "@/lib/milk/engine";
import { dailyReport, type Finding, type FindingCategory } from "@/lib/milk/report";
import { cn } from "@/lib/utils";
import { nf, Pill, SeverityPill } from "./milk-ui";

const CATEGORY: Record<FindingCategory, string> = {
  delay: "Late arrival",
  temperature: "Temperature",
  stoppage: "Stoppage",
  mileage: "Mileage",
  fuel: "Diesel entry",
  driver: "Driver",
  maintenance: "Maintenance",
  utilisation: "Vehicle use",
};

type View = "open" | "approved" | "dismissed" | "all";

function FindingCard({ f, regOf, decision, onDecide }: { f: Finding; regOf: string; decision: Decision | undefined; onDecide: (d: Decision | null) => void }) {
  return (
    <li className={cn("px-5 py-4 sm:px-6", decision === "dismissed" && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-2">
        <SeverityPill severity={f.severity} />
        <Pill tone="tone-neutral">{CATEGORY[f.category]}</Pill>
        {decision && <Pill tone={decision === "approved" ? "tone-good" : "tone-neutral"}>{decision === "approved" ? "Approved" : "Dismissed"}</Pill>}
        {regOf && <span className="text-[0.8125rem] text-ink-3">{regOf}</span>}
      </div>
      <h3 className="mt-2 text-[0.9375rem] font-semibold">{f.title}</h3>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-xl bg-surface-inset px-4 py-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-2">
            <CheckCircle2 className="size-3.5 text-status-good" aria-hidden /> Confirmed from records
          </p>
          <ul className="mt-1.5 grid gap-1 text-[0.8125rem]">
            {f.facts.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          {f.evidence.length > 0 && (
            <p className="mt-2 flex flex-wrap gap-1.5 text-xs text-ink-3">
              Source:
              {f.evidence.map((e) => (
                <span key={`${e.label}-${e.ref}`} className="rounded-full bg-card px-2 py-0.5 ring-1 ring-border">
                  {e.label} {e.ref}
                </span>
              ))}
            </p>
          )}
        </div>
        <div className="grid gap-3">
          {f.suspected && (
            <div className="rounded-xl border border-dashed border-line-strong px-4 py-3">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-2">
                <FileSearch className="size-3.5 text-status-warning" aria-hidden /> Suspected cause, not proven
              </p>
              <p className="mt-1.5 text-[0.8125rem]">{f.suspected}</p>
            </div>
          )}
          <div className="rounded-xl bg-surface-inset px-4 py-3">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-2">
              <ClipboardCheck className="size-3.5" aria-hidden /> Suggested action
            </p>
            <p className="mt-1.5 text-[0.8125rem]">{f.recommendation}</p>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {decision ? (
          <Button size="xs" variant="ghost" onClick={() => onDecide(null)}>
            <RotateCcw aria-hidden /> Put back to open
          </Button>
        ) : (
          <>
            <Button size="xs" variant="default" onClick={() => onDecide("approved")}>
              <Check aria-hidden /> Approve
            </Button>
            <Button size="xs" variant="outline" onClick={() => onDecide("dismissed")}>
              <X aria-hidden /> Dismiss
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

/** The previous-day report: confirmed facts apart from suspected causes, suggested actions, Approve or Dismiss per finding (AIF-RPT-01 to 06). */
export function MilkReport({ view }: { view: FleetView }) {
  const report = useMemo(() => dailyReport(view), [view]);
  const [decisions, decide] = useDecisions();
  const [show, setShow] = useState<View>("open");
  const [cat, setCat] = useState<FindingCategory | "all">("all");

  const state = (f: Finding) => decisions[f.id];
  const counts = {
    open: report.findings.filter((f) => !state(f)).length,
    approved: report.findings.filter((f) => state(f) === "approved").length,
    dismissed: report.findings.filter((f) => state(f) === "dismissed").length,
    all: report.findings.length,
  };
  const categories = [...new Set(report.findings.map((f) => f.category))];
  const shown = report.findings.filter((f) => (show === "all" || (show === "open" ? !state(f) : state(f) === show)) && (cat === "all" || f.category === cat));
  const s = report.stats;

  // One line per question management asks (AIF-RPT-06). Profit and loss by vehicle or route needs billing data (phase 2).
  const first = (c: FindingCategory) => report.findings.find((f) => f.category === c && f.severity !== "info");
  const glance: { label: string; text: string | undefined }[] = [
    { label: "Which truck is late", text: first("delay")?.title },
    { label: "Which is over the temperature limit", text: first("temperature")?.title },
    { label: "Which has low mileage", text: first("mileage")?.title },
    { label: "Which driver needs attention", text: first("driver")?.title },
    { label: "Which vehicle needs maintenance", text: first("maintenance")?.title },
  ];

  return (
    <div className="grid gap-4">
      <Panel title={report.periodLabel} description="Prepared at 08:00 for the previous day. Sample data.">
        <ul className="grid gap-1.5 text-sm">
          {report.summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="mt-3 rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem] text-ink-2">
          <b className="font-semibold">The AI only points things out.</b> Every finding lists the records it rests on, and causes that are not proven are marked as suspected. Approve and Dismiss only mark a finding as handled; they never change a trip, a diesel entry or any other record.
        </p>
      </Panel>

      <SummaryStrip
        items={[
          { label: "Vehicles operated", value: s.vehiclesOperated, icon: ClipboardCheck, tone: "brand" },
          { label: "Trips arrived", value: s.tripsArrived, icon: CheckCircle2, tone: "info" },
          { label: "Km driven", value: nf(s.km), icon: ClipboardCheck, tone: "info" },
          { label: "Late trips", value: s.delayed, icon: Clock, tone: s.delayed ? "warn" : "good" },
          { label: "Average delay (min)", value: s.avgDelayMin, icon: Clock, tone: "info" },
          { label: "Temperature incidents", value: s.tempIncidents, icon: Snowflake, tone: s.tempIncidents ? "bad" : "good" },
        ]}
      />

      <Panel title="At a glance" bodyClassName="p-0">
        <dl className="divide-y divide-border">
          {glance.map((g) => (
            <div key={g.label} className="grid gap-1 px-5 py-3 sm:grid-cols-[16rem_1fr] sm:px-6">
              <dt className="text-sm text-ink-3">{g.label}</dt>
              <dd className="text-sm font-medium">{g.text ?? "None yesterday"}</dd>
            </div>
          ))}
          <div className="grid gap-1 px-5 py-3 sm:grid-cols-[16rem_1fr] sm:px-6">
            <dt className="text-sm text-ink-3">Which vehicle or route makes a loss</dt>
            <dd className="text-sm text-ink-3">Needs the client freight statements (coming in the next phase).</dd>
          </div>
        </dl>
      </Panel>

      <Panel
        title="Findings"
        description={`${counts.open} to decide, ${counts.approved} approved, ${counts.dismissed} dismissed.`}
        actions={
          <div className="overflow-x-auto">
            <FilterChips
              label="Decision"
              scrollOnPhone
              value={show}
              onChange={setShow}
              options={[
                { value: "open", label: "To decide", count: counts.open },
                { value: "approved", label: "Approved", count: counts.approved },
                { value: "dismissed", label: "Dismissed", count: counts.dismissed },
                { value: "all", label: "All", count: counts.all },
              ]}
            />
          </div>
        }
        bodyClassName="p-0"
      >
        <div className="overflow-x-auto px-5 pb-3 sm:px-6">
          <FilterChips
            label="Kind of finding"
            scrollOnPhone
            value={cat}
            onChange={setCat}
            options={[{ value: "all", label: "All kinds" }, ...categories.map((c) => ({ value: c, label: CATEGORY[c] }))]}
          />
        </div>
        {shown.length === 0 ? (
          <EmptyState icon={CheckCircle2} title="Nothing here" text={show === "open" ? "Every finding has been decided." : "No finding in this group."} />
        ) : (
          <ul className="divide-y divide-border border-t border-border">
            {shown.map((f) => (
              <FindingCard key={f.id} f={f} regOf={view.vehicleById.get(f.vehicleId ?? "")?.registration ?? ""} decision={state(f)} onDecide={(d) => decide(f.id, d)} />
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
