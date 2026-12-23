"use client";

import { useSyncExternalStore } from "react";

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

const read = (key: string): string | null => {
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

const subscribe = (fn: () => void) => {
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
