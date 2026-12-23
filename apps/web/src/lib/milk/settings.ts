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

/** Money assumptions and billing tolerances: only the admin's Profitability and Reconciliation pages use them. */
export interface MilkRates {
  /** ASSUMED freight rates (no billing data supplied), ₹ per loaded km. */
  assumedRateAcPerKm: number;
  assumedRateTankerPerKm: number;
  /** ASSUMED driver cost per trip-day and toll per km. */
  assumedDriverCostPerDay: number;
  assumedTollPerKm: number;
  /** Reconciliation: allowed km difference, % of GPS km and absolute km (the larger wins). */
  reconTolerancePct: number;
  reconToleranceKm: number;
  /** Reconciliation: the statement date may differ from the GPS trip date by this many days. */
  reconDateWindowDays: number;
}

export const DEFAULT_RATES: MilkRates = {
  assumedRateAcPerKm: 62,
  assumedRateTankerPerKm: 78,
  assumedDriverCostPerDay: 1_150,
  assumedTollPerKm: 2.4,
  reconTolerancePct: 3,
  reconToleranceKm: 5,
  reconDateWindowDays: 1,
};
