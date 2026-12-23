"use client";

import { CheckCircle2, CircleDashed, Hourglass, Rocket, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { SummaryStrip } from "@/components/common/kpi";
import { Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { byTier, CHECKED_ON, nextDays, overallProgress, paidMonthly, range, STATUS_LABEL, STATUS_TONE, TIER_LABEL, type RoadmapItem, type RoadmapTier } from "@/lib/milk/roadmap";
import { Pill } from "./milk-ui";

function Item({ f }: { f: RoadmapItem }) {
  const paid = f.tier === "paid";
  return (
    <article className="flex h-full flex-col gap-3 rounded-xl bg-surface-inset p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[0.8125rem] text-ink-3">{f.module}</p>
          <h3 className="text-base font-semibold">{f.name}</h3>
        </div>
        <Pill tone={STATUS_TONE[f.status]}>{STATUS_LABEL[f.status]}</Pill>
      </div>
      <p className="text-sm text-ink-2">{f.description}</p>
      {f.tier !== "built" && (
        <div>
          <div className="mb-1 flex justify-between text-[0.8125rem] text-ink-3">
            <span>Progress</span>
            <span className="num">{f.progress}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-border" role="progressbar" aria-valuenow={f.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`${f.name} progress`}>
            <div className="h-full rounded-full bg-primary" style={{ width: `${f.progress}%` }} />
          </div>
        </div>
      )}
      <dl className="mt-auto grid gap-1.5 border-t border-border pt-3 text-[0.8125rem]">
        <div className="flex justify-between gap-3">
          <dt className="text-ink-3">Build effort</dt>
          <dd className="num font-medium">{f.effortDays ? `${f.effortDays} days` : "Built"}</dd>
        </div>
        {paid && f.monthlyInr && (
          <div className="flex justify-between gap-3">
            <dt className="text-ink-3">Indicative, per month</dt>
            <dd className="num font-medium">{range(f.monthlyInr)}</dd>
          </div>
        )}
        {paid && f.oneTimeInr && (
          <div className="flex justify-between gap-3">
            <dt className="text-ink-3">One time</dt>
            <dd className="num font-medium">{range(f.oneTimeInr)}</dd>
          </div>
        )}
        <div>
          <dt className="inline font-medium text-ink-2">Needs: </dt>
          <dd className="inline text-ink-3">{f.needs}</dd>
        </div>
        {paid && f.pricingBasis && <p className="text-ink-3">{f.pricingBasis}</p>}
      </dl>
    </article>
  );
}

/** Roadmap (admin only): what the Milk pages show today, what comes next for free, and paid add-ons with indicative costs. */
export function MilkRoadmap() {
  const [tier, setTier] = useState<RoadmapTier>("built");
  const pm = paidMonthly();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <p className="flex items-start gap-3 rounded-xl bg-surface-inset px-4 py-3 text-sm text-ink-2">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          <b className="font-semibold">The Milk intelligence is a rule engine with no running cost.</b> It only highlights and suggests; a person approves or dismisses every item and no record is changed. Paid add-ons start only after approval.
        </span>
      </p>
      <SummaryStrip
        items={[
          { label: "Free scope done", value: `${overallProgress()}%`, icon: Rocket, tone: "good" },
          { label: "Built on demo data", value: byTier("built").length, icon: CheckCircle2, tone: "good" },
          { label: "Next, no paid service", value: `${nextDays()} days`, icon: CircleDashed, tone: "neutral" },
          { label: "Paid add-ons, a month", value: `₹${pm.low.toLocaleString("en-IN")}–${pm.high.toLocaleString("en-IN")}`, icon: Hourglass, tone: "warn" },
        ]}
      />
      <Panel
        title={TIER_LABEL[tier]}
        description={tier === "paid" ? `Indicative costs, checked ${CHECKED_ON}. Verify before quoting.` : tier === "next" ? "Effort for one developer, after data access is given." : "Working in the Milk pages today, on generated demo data."}
        actions={
          <FilterChips<RoadmapTier>
            label="Roadmap group"
            value={tier}
            onChange={setTier}
            options={(["built", "next", "paid"] as RoadmapTier[]).map((t) => ({ value: t, label: TIER_LABEL[t], count: byTier(t).length }))}
          />
        }
      >
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {byTier(tier).map((f) => (
            <Item key={f.id} f={f} />
          ))}
        </div>
      </Panel>
    </div>
  );
}
