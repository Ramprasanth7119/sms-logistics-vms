import type { TempReading } from "./types";
import { TEMP_SAMPLE_MIN } from "./telemetry";

export interface TempExcursionResult {
  start: string;
  end: string;
  /** Minutes above threshold (sample count × interval). */
  minutesAbove: number;
  maxC: number;
  loaded: boolean;
  compressorOffSamples: number;
  /** Lasted at least the sustain window → an incident that needs action. */
  isIncident: boolean;
  /** Still above threshold at the last reading. */
  ongoing: boolean;
}

export interface TempRule {
  thresholdC: number;
  sustainMin: number;
  monitorEmptyLegs: boolean;
}

/**
 * Finds runs of readings above the threshold. A run becomes an incident only
 * when it lasts `sustainMin` minutes or more (e.g. above 5 °C for 25 minutes).
 */
export function findExcursions(readings: TempReading[], rule: TempRule): TempExcursionResult[] {
  const out: TempExcursionResult[] = [];
  let run: TempReading[] = [];
  const close = (ongoing: boolean) => {
    if (run.length === 0) return;
    const first = run[0]!;
    const last = run[run.length - 1]!;
    const minutesAbove = run.length * TEMP_SAMPLE_MIN;
    out.push({
      start: first.at,
      end: last.at,
      minutesAbove,
      maxC: Math.max(...run.map((r) => r.celsius)),
      loaded: run.some((r) => r.loaded),
      compressorOffSamples: run.filter((r) => !r.compressorOn).length,
      isIncident: minutesAbove >= rule.sustainMin,
      ongoing,
    });
    run = [];
  };
  readings.forEach((r, i) => {
    const counts = r.loaded || rule.monitorEmptyLegs;
    if (counts && r.celsius > rule.thresholdC) run.push(r);
    else close(false);
    if (i === readings.length - 1) close(run.length > 0);
  });
  return out;
}

export type TempStatus = "ok" | "excursion" | "incident" | "no_sensor" | "reefer_off";

export function currentTempStatus(readings: TempReading[], rule: TempRule): TempStatus {
  const last = readings[readings.length - 1];
  if (!last) return "no_sensor";
  if (!last.loaded && !last.compressorOn && !rule.monitorEmptyLegs) return "reefer_off";
  const ex = findExcursions(readings, rule).filter((e) => e.ongoing);
  const live = ex[ex.length - 1];
  if (!live) return "ok";
  return live.isIncident ? "incident" : "excursion";
}
