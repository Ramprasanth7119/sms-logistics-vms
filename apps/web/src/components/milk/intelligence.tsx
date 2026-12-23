"use client";

import { BadgeCheck, Cpu, FileCheck2, Send, UserCheck } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { TextInput } from "@/components/common/field";
import { Panel } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import { type Answer, answer } from "@/lib/milk/ask";
import { useDecisions } from "@/lib/milk/decisions";
import type { FleetView } from "@/lib/milk/engine";
import { dailyReport, type FindingCategory } from "@/lib/milk/report";
import { LINK, SeverityPill } from "./milk-ui";

const STEPS = [
  { icon: Cpu, title: "1. Rules", text: "Fixed thresholds, listed under Rules and targets." },
  { icon: FileCheck2, title: "2. Facts and sources", text: "Every fact links to a trip, reading or entry." },
  { icon: BadgeCheck, title: "3. Confirmed or suspected", text: "A cause that is not proven is labelled." },
  { icon: UserCheck, title: "4. You approve", text: "Nothing happens until someone decides." },
];

/** The questions management asks, answered from the daily report, and how the report is made. No language model. */
export function MilkIntelligence({ view, money }: { view: FleetView; money: boolean }) {
  const report = useMemo(() => dailyReport(view), [view]);
  const [decisions] = useDecisions();
  const [q, setQ] = useState("");
  const [history, setHistory] = useState<Answer[]>([]);
  const by = (...cats: FindingCategory[]) => report.findings.filter((f) => cats.includes(f.category));
  const questions = [
    { q: "Which truck is delayed, by how much and why?", items: by("delay").filter((f) => f.vehicleId), empty: "No delayed trips yesterday." },
    { q: "Which A/C truck went over the temperature limit?", items: by("temperature").filter((f) => f.severity !== "info"), empty: `No container stayed above ${view.settings.tempThresholdC} °C for ${view.settings.tempSustainMin} minutes.` },
    { q: "Which truck has low mileage or long halts?", items: by("mileage", "stoppage"), empty: "No low-mileage or long-halt vehicles." },
    { q: "Which driver needs attention?", items: by("driver"), empty: "Every driver is in the good or watch band." },
    { q: "Which vehicle is used less than the others?", items: by("utilisation"), empty: "No under-used vehicle." },
    { q: "Which vehicle needs maintenance?", items: by("maintenance"), empty: "No maintenance item is due." },
  ];
  const decided = report.findings.filter((f) => decisions[f.id]).length;
  const firstVehicle = view.vehicleById.get(report.findings.find((f) => f.vehicleId)?.vehicleId ?? "")?.registration;
  const suggestions = ["Which trucks were late?", "Any temperature breach?", "Which driver needs attention?", ...(firstVehicle ? [`What about ${firstVehicle}?`] : [])];
  const ask = (text: string) => {
    if (!text.trim()) return;
    setHistory((h) => [answer(text.trim(), report.findings, view.vehicles), ...h].slice(0, 4));
    setQ("");
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Panel title="How this works" description="No paid AI service: a rule engine that runs in your browser. It only reads records and suggests actions.">
        <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {STEPS.map((s) => (
            <li key={s.title} className="flex gap-3 rounded-xl bg-surface-inset px-4 py-3">
              <s.icon className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
              <span className="text-[0.8125rem]">
                <b className="block text-sm font-semibold">{s.title}</b>
                <span className="text-ink-3">{s.text}</span>
              </span>
            </li>
          ))}
        </ol>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel
          className="xl:col-span-2"
          title="Questions management asks"
          description={`Answered from the report for ${report.periodLabel}. ${decided} of ${report.findings.length} findings decided.`}
          actions={
            <Link href="/milk/report" className={LINK}>
              Decide in the daily report
            </Link>
          }
        >
          <dl className="grid gap-4 md:grid-cols-2">
            {questions.map((x) => (
              <div key={x.q}>
                <dt className="text-sm font-semibold">{x.q}</dt>
                {x.items.length === 0 ? (
                  <dd className="mt-1 text-[0.8125rem] text-ink-3">{x.empty}</dd>
                ) : (
                  x.items.slice(0, 4).map((f) => (
                    <dd key={f.id} className="mt-1.5 flex items-start gap-2 text-[0.8125rem]">
                      <SeverityPill severity={f.severity} />
                      <span>{f.title}</span>
                    </dd>
                  ))
                )}
                {x.items.length > 4 && <dd className="mt-1 text-xs text-ink-3">{x.items.length - 4} more in the daily report</dd>}
              </div>
            ))}
            <div>
              <dt className="text-sm font-semibold">Which vehicle or route makes a loss?</dt>
              <dd className="mt-1 text-[0.8125rem] text-ink-3">
                {money ? (
                  <Link href="/milk/profitability" className={LINK}>
                    See Profitability
                  </Link>
                ) : (
                  "Shown to the admin login only."
                )}
              </dd>
            </div>
          </dl>
        </Panel>

        <Panel title="Ask about the report" description="Keyword search over today's findings. It never uses data outside the report.">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              ask(q);
            }}
          >
            <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask a question" aria-label="Question" />
            <Button type="submit" disabled={!q.trim()}>
              <Send aria-hidden /> Ask
            </Button>
          </form>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {suggestions.map((s) => (
              <button key={s} type="button" className="vms-chip" onClick={() => ask(s)}>
                {s}
              </button>
            ))}
          </div>
          <ul className="mt-3 grid gap-2" aria-live="polite">
            {history.map((a, i) => (
              <li key={`${a.q}-${history.length - i}`} className="rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem]">
                <b className="font-semibold">{a.q}</b>
                <p className="mt-1 text-ink-2">{a.text}</p>
                <ul className="mt-1 grid gap-1">
                  {a.refs.slice(0, 6).map((f) => (
                    <li key={f.id}>{f.title}</li>
                  ))}
                </ul>
                {a.refs.length > 6 && <p className="mt-1 text-ink-3">{a.refs.length - 6} more in the daily report</p>}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
