"use client";

import { useSyncExternalStore } from "react";

/**
 * useState that remembers its value in this browser (filters, chosen fleet, last view), so people
 * do not set the same filters every time. When storage is unavailable (private window, blocked
 * site data) the value lives in memory for the session instead.
 */
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

function read(key: string): string | null {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored !== null) return stored;
  } catch {
    // storage blocked: fall back to memory
  }
  return memory.get(key) ?? null;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function usePersistentState<T>(key: string, initial: T): [T, (v: T) => void] {
  const storageKey = `vms:${key}`;
  const raw = useSyncExternalStore(
    subscribe,
    () => read(storageKey),
    () => null,
  );
  let value = initial;
  if (raw !== null) {
    try {
      value = JSON.parse(raw) as T;
    } catch {
      // corrupt entry: keep the default
    }
  }
  const set = (v: T) => {
    const json = JSON.stringify(v);
    memory.set(storageKey, json);
    try {
      window.localStorage.setItem(storageKey, json);
    } catch {
      // kept in memory only
    }
    for (const l of listeners) l();
  };
  return [value, set];
}
