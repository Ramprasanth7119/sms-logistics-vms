"use client";

import { useSyncExternalStore } from "react";
import type { MilkEntry } from "./entries";
import type { ResponseStep } from "./response";
import { SCENARIOS, type ScenarioId } from "./scenarios";

/**
 * What the office decided about the daily report and what it has seen, kept in this browser only
 * (the sample pages never write to the server). Approving or dismissing a finding NEVER changes a
 * record: it only marks the finding as handled (AIF-RPT-05, AIF-RPT-06).
 */
export type Decision = "approved" | "dismissed";
export type Decisions = Record<string, Decision>;

const KEY = "vms:milk.decisions";
const SEEN_KEY = "vms:milk.seen";
const ACK_KEY = "vms:milk.acked";
const RECON_KEY = "vms:milk.recon";
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

export const read = (key: string): string | null => {
  try {
    const v = window.localStorage.getItem(key);
    if (v !== null) return v;
  } catch {
    // storage blocked: memory only
  }
  return memory.get(key) ?? null;
};

function write(key: string, json: string) {
  memory.set(key, json);
  try {
    window.localStorage.setItem(key, json);
  } catch {
    // kept in memory for this visit
  }
  for (const l of listeners) l();
}

export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  window.addEventListener("storage", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", fn);
  };
};

export function parseMap<T>(raw: string | null): Record<string, T> {
  try {
    const v = JSON.parse(raw ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function useStored<T>(key: string): [Record<string, T>, (id: string, value: T | null) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(key), () => null);
  const map = parseMap<T>(raw);
  const set = (id: string, value: T | null) => {
    const next = { ...parseMap<T>(read(key)) };
    if (value === null) delete next[id];
    else next[id] = value;
    write(key, JSON.stringify(next));
  };
  return [map, set];
}

/** Approve / Dismiss per finding, by finding id. `null` puts it back to open. */
export const useDecisions = () => useStored<Decision>(KEY);
/** Temperature alerts marked as seen, by alert key (vehicle + start): the time it was seen. */
export const useSeenAlerts = () => useStored<string>(SEEN_KEY);
/** Alerts acknowledged on the Alerts page, by alert id: the time it was done. */
export const useAckedAlerts = () => useStored<string>(ACK_KEY);
/** What the admin decided about a billing difference, by statement line. No record changes. */
export type ReconAction = "accept" | "raise" | "error";
export const useReconReviews = () => useStored<ReconAction>(RECON_KEY);

/** The demo scenario chosen in this browser (Command Center and Rules pages). Changes the sample day only. */
const SCENARIO_KEY = "vms:milk.scenario";
export const parseScenario = (raw: string | null): ScenarioId => (SCENARIOS.some((s) => s.id === raw) ? (raw as ScenarioId) : "typical");
/** The chosen scenario, read outside React (milkView). "typical" on the server. */
export const readScenario = (): ScenarioId => (typeof window === "undefined" ? "typical" : parseScenario(read(SCENARIO_KEY)));
export function useScenario(): [ScenarioId, (id: ScenarioId) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(SCENARIO_KEY), () => null);
  return [parseScenario(raw), (id) => write(SCENARIO_KEY, id)];
}

/** Diesel, reefer and odometer entries typed on the Add entries page, by entry id. This browser only. */
export const useMilkEntries = () => useStored<MilkEntry>("vms:milk.entries");
/** What the office did about a temperature or route breach, by breach key. This browser only. */
export const useBreachResponses = () => useStored<ResponseStep[]>("vms:milk.responses");
