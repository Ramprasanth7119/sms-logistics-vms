import { snapshotFor } from "./generate";
import { buildView, type FleetView } from "./engine";
import type { ScenarioId } from "./scenarios";
import { DEFAULT_SETTINGS } from "./settings";

/** The sample day the Milk pages show: today, at the sample clock time (snapshotFor: 10:30 IST). */
const cached = new Map<string, FleetView>();

const dayKey = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * The sample fleet view for today and the chosen demo scenario. Built once per day and scenario in
 * the browser (never on the server, never saved), so React sees the same object until either changes.
 */
export function milkView(now: Date = new Date(), scenario: ScenarioId = DEFAULT_SETTINGS.scenario): FleetView {
  const key = `${dayKey(now)}|${scenario}`;
  let view = cached.get(key);
  if (!view) {
    // Only today's views are kept: a new day drops the old ones.
    for (const k of cached.keys()) if (!k.startsWith(`${dayKey(now)}|`)) cached.delete(k);
    const snapshot = snapshotFor(now);
    view = buildView({ ...DEFAULT_SETTINGS, scenario }, snapshot, snapshot);
    cached.set(key, view);
  }
  return view;
}
