import type { ScenarioId } from "./scenarios";

/** The business thresholds the Milk pages use. Fixed for now; they become settings with the real feeds. */
export interface MilkSettings {
  scenario: ScenarioId;
  /** Reefer alert threshold, °C (AIF-TMP-01). */
  tempThresholdC: number;
  /** Minutes above the threshold before a rise becomes an incident (AIF-TMP-02). */
  tempSustainMin: number;
  /** Also judge empty legs (the reefer is usually off when empty). */
  monitorEmptyLegs: boolean;
  /** Arrival later than plan by this many minutes = delayed. */
  delayThresholdMin: number;
  /** Unexplained halt longer than this = excessive stoppage. */
  stoppageThresholdMin: number;
  /** Mileage below this % of target = low mileage. */
  lowMileagePct: number;
  /** Document expiry warning window, days. */
  docWarnDays: number;
  /** GPS km vs odometer km mismatch that needs review, %. */
  odoMismatchPct: number;
}

export const DEFAULT_SETTINGS: MilkSettings = {
  scenario: "typical",
  tempThresholdC: 5,
  tempSustainMin: 25,
  monitorEmptyLegs: false,
  delayThresholdMin: 30,
  stoppageThresholdMin: 30,
  lowMileagePct: 85,
  docWarnDays: 30,
  odoMismatchPct: 8,
};
