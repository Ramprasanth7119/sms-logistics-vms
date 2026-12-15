"use client";

import { type ChangeEvent, type CompositionEvent, useEffect, useState } from "react";

/**
 * `value` once it has stopped changing for `ms`. An empty value applies at once (clearing a search
 * shows everything without waiting); while `paused` the last value is kept.
 */
export function useDebounced<T>(value: T, ms = 300, paused = false): T {
  const [settled, setSettled] = useState(value);
  const empty = value === "";
  useEffect(() => {
    if (paused) return;
    const t = setTimeout(() => setSettled(value), empty ? 0 : ms);
    return () => clearTimeout(t);
  }, [value, ms, paused, empty]);
  return empty && !paused ? value : settled;
}

/**
 * A search box: what is typed (`value`, `inputProps` for the input) and the trimmed term to query
 * with (`term`, 300 ms after typing stops). While an input method is composing a word (Tamil,
 * for instance) the term waits for the word to be finished.
 */
export function useSearchTerm(ms = 300) {
  const [value, setValue] = useState("");
  const [composing, setComposing] = useState(false);
  const term = useDebounced(value.trim(), ms, composing);
  const inputProps = {
    value,
    onChange: (e: ChangeEvent<HTMLInputElement>) => setValue(e.target.value),
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: (e: CompositionEvent<HTMLInputElement>) => {
      setComposing(false);
      setValue(e.currentTarget.value);
    },
  };
  return { value, setValue, term, inputProps };
}
