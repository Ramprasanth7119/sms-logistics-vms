"use client";

import { NativeSelect } from "@/components/common/field";
import { useScenario } from "@/lib/milk/decisions";
import { SCENARIOS, scenarioById, type ScenarioId } from "@/lib/milk/scenarios";

/**
 * Picks the demo day every Milk page shows (typical day, cold-chain incident day, monsoon). Kept in
 * this browser only. It changes the generated sample data, never a real record.
 */
export function ScenarioSwitch({ withDescription = false }: { withDescription?: boolean }) {
  const [scenario, setScenario] = useScenario();
  return (
    <div className="no-print grid gap-1.5">
      <label className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
        <span className="whitespace-nowrap">Demo day</span>
        <NativeSelect value={scenario} onChange={(e) => setScenario(e.target.value as ScenarioId)} aria-label="Demo day" className="min-w-52">
          {SCENARIOS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </NativeSelect>
      </label>
      {withDescription && <p className="text-[0.8125rem] text-ink-3">{scenarioById(scenario).description}</p>}
    </div>
  );
}
