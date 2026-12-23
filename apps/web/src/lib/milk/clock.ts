import { snapshotFor } from "./generate";
import { buildView, type FleetView } from "./engine";
import { DEFAULT_SETTINGS } from "./settings";

/** The sample day the Milk pages show: today, at the sample clock time (snapshotFor: 10:30 IST). */
let cached: { day: string; view: FleetView } | null = null;

const dayKey = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** The sample fleet view for today. Built once per day in the browser (never on the server, never saved). */
export function milkView(now: Date = new Date()): FleetView {
  const day = dayKey(now);
  if (cached?.day !== day) {
    const snapshot = snapshotFor(now);
    cached = { day, view: buildView(DEFAULT_SETTINGS, snapshot, snapshot) };
  }
  return cached.view;
}
