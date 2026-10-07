"use client";

import { useSyncExternalStore } from "react";

export const ACCENTS = [
  { key: "navy", label: "Navy", swatch: "#1d4ed8", sidebar: "#0b1d45" },
  { key: "azure", label: "Azure", swatch: "#0369a1", sidebar: "#072b44" },
  { key: "teal", label: "Teal", swatch: "#0f766e", sidebar: "#062b2a" },
  { key: "emerald", label: "Emerald", swatch: "#047857", sidebar: "#062a1f" },
  { key: "indigo", label: "Indigo", swatch: "#4338ca", sidebar: "#17154a" },
  { key: "violet", label: "Violet", swatch: "#6d28d9", sidebar: "#22113f" },
  { key: "graphite", label: "Graphite", swatch: "#1f2937", sidebar: "#111827" },
  { key: "crimson", label: "Crimson", swatch: "#be123c", sidebar: "#3a0a17" },
] as const;
export type Accent = (typeof ACCENTS)[number]["key"];

export const EFFECTS = [
  { key: "off", label: "Off", description: "Flat and calm. Best for long data-entry sessions." },
  { key: "subtle", label: "Subtle", description: "Soft brand wash and gentle hover lift." },
  { key: "glow", label: "Glow", description: "Glass surfaces, luminous edges and a light sheen on highlights." },
] as const;
export type Effects = (typeof EFFECTS)[number]["key"];

export type SidebarStyle = "brand" | "light";
export type Density = "comfortable" | "compact";

export interface Appearance {
  accent: Accent;
  effects: Effects;
  sidebar: SidebarStyle;
  density: Density;
}

export const DEFAULT_APPEARANCE: Appearance = { accent: "navy", effects: "subtle", sidebar: "brand", density: "comfortable" };
const STORAGE_KEY = "vms.appearance";

function read(): Appearance {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return {
      accent: ACCENTS.some((a) => a.key === parsed.accent) ? (parsed.accent as Accent) : DEFAULT_APPEARANCE.accent,
      effects: EFFECTS.some((e) => e.key === parsed.effects) ? (parsed.effects as Effects) : DEFAULT_APPEARANCE.effects,
      sidebar: parsed.sidebar === "light" ? "light" : "brand",
      density: parsed.density === "compact" ? "compact" : "comfortable",
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function apply(a: Appearance): void {
  const el = document.documentElement;
  el.dataset.accent = a.accent;
  el.dataset.effects = a.effects;
  el.dataset.sidebar = a.sidebar;
  el.dataset.density = a.density;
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

/** Inline script that applies stored preferences before first paint (no flash of the default theme). */
export const APPEARANCE_INIT_SCRIPT = `(function(){try{var d=${JSON.stringify(DEFAULT_APPEARANCE)};var s=JSON.parse(localStorage.getItem("${STORAGE_KEY}")||"{}");var e=document.documentElement;e.dataset.accent=s.accent||d.accent;e.dataset.effects=s.effects||d.effects;e.dataset.sidebar=s.sidebar||d.sidebar;e.dataset.density=s.density||d.density;}catch(_){var e2=document.documentElement;e2.dataset.accent="navy";e2.dataset.effects="subtle";e2.dataset.sidebar="brand";e2.dataset.density="comfortable";}})();`;
