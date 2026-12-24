export type ScenarioId = "typical" | "cold_chain" | "monsoon";

export interface Scenario {
  id: ScenarioId;
  name: string;
  description: string;
  /** Multiplier on random journey delays. */
  delayFactor: number;
  /** Corridors with extra delay (rain, traffic). */
  slowCorridors: string[];
  /** Number of live temperature breaches injected at snapshot time. */
  liveBreaches: number;
}

export const SCENARIOS: Scenario[] = [
  {
    id: "typical",
    name: "Typical weekday",
    description: "Normal operations with one live cold-chain excursion and a handful of delays.",
    delayFactor: 1,
    slowCorridors: [],
    liveBreaches: 1,
  },
  {
    id: "cold_chain",
    name: "Cold-chain incident day",
    description: "Several reefer units fail on loaded legs; shows the sustained-temperature rule at scale.",
    delayFactor: 1,
    slowCorridors: [],
    liveBreaches: 4,
  },
  {
    id: "monsoon",
    name: "Monsoon disruption",
    description: "Heavy rain on the Salem–Chennai and Tirupati corridors; widespread late arrivals.",
    delayFactor: 2.2,
    slowCorridors: ["Salem–Chennai", "Tirupati"],
    liveBreaches: 1,
  },
];

export function scenarioById(id: string): Scenario {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0]!;
}
