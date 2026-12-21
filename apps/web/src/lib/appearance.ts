"use client";

import { useSyncExternalStore } from "react";

/*
  Per-device appearance beyond light/dark (which next-themes keeps). The design system has one look,
  so the earlier accent, sidebar-style and effects choices are gone: an old stored value for them is
  ignored, and only density and screen size are read from the same storage key, so a saved density survives.
*/

export type Density = "comfortable" | "compact";

/**
 * How big everything is drawn. "auto" keeps laptops and desktops at the normal size and grows
 * only on very wide (4K) screens; "large" and "xlarge" are for a TV or LED wall read from across the room.
 */
export type ScreenSize = "auto" | "normal" | "large" | "xlarge";

/** "halo": a soft ring follows the mouse and wraps whatever it is over; "plain": the normal pointer only. */
export type CursorStyle = "halo" | "plain";

export interface Appearance {
  density: Density;
  screen: ScreenSize;
  cursor: CursorStyle;
}

export const DEFAULT_APPEARANCE: Appearance = { density: "comfortable", screen: "auto", cursor: "halo" };
const SCREENS: ScreenSize[] = ["auto", "normal", "large", "xlarge"];
const STORAGE_KEY = "vms.appearance";

function read(): Appearance {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return {
      density: parsed.density === "compact" ? "compact" : "comfortable",
      screen: SCREENS.includes(parsed.screen as ScreenSize) ? (parsed.screen as ScreenSize) : "auto",
      cursor: parsed.cursor === "plain" ? "plain" : "halo",
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function apply(a: Appearance): void {
  document.documentElement.dataset.density = a.density;
  document.documentElement.dataset.screen = a.screen;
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
export const APPEARANCE_INIT_SCRIPT = `(function(){var e=document.documentElement;try{var s=JSON.parse(localStorage.getItem("${STORAGE_KEY}")||"{}");e.dataset.density=s.density==="compact"?"compact":"comfortable";e.dataset.screen=["normal","large","xlarge"].indexOf(s.screen)>=0?s.screen:"auto";}catch(_){e.dataset.density="comfortable";e.dataset.screen="auto";}})();`;
