"use client";

import { useSyncExternalStore } from "react";

/*
  Per-device appearance beyond light/dark (which next-themes keeps). The design system has one look,
  so the earlier accent, sidebar-style and effects choices are gone: an old stored value for them is
  ignored, and only density is read from the same storage key, so a saved density survives.
*/

export type Density = "comfortable" | "compact";

export interface Appearance {
  density: Density;
}

export const DEFAULT_APPEARANCE: Appearance = { density: "comfortable" };
const STORAGE_KEY = "vms.appearance";

function read(): Appearance {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return { density: parsed.density === "compact" ? "compact" : "comfortable" };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function apply(a: Appearance): void {
  document.documentElement.dataset.density = a.density;
}

let current: Appearance | null = null;
const listeners = new Set<() => void>();

export function getAppearance(): Appearance {
  if (typeof window === "undefined") return DEFAULT_APPEARANCE;
  current ??= read();
  return current;
}

export function setAppearance(patch: Partial<Appearance>): void {
  current = { ...getAppearance(), ...patch };
  apply(current);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Storage unavailable (private mode): the choice still applies for this visit.
  }
  listeners.forEach((l) => l());
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getAppearance,
    () => DEFAULT_APPEARANCE,
  );
}

/** Inline script that applies stored preferences before first paint (no flash of the default). */
export const APPEARANCE_INIT_SCRIPT = `(function(){var e=document.documentElement;try{var s=JSON.parse(localStorage.getItem("${STORAGE_KEY}")||"{}");e.dataset.density=s.density==="compact"?"compact":"comfortable";}catch(_){e.dataset.density="comfortable";}})();`;
