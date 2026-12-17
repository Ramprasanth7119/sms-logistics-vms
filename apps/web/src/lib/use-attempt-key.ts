"use client";
import { useState } from "react";
import { ApiError } from "@/lib/api/client";

/**
 * The idempotency key of one save attempt. It is kept while the outcome is unknown (no answer,
 * a network failure, a server error), so a retry cannot create a second record; it is dropped after
 * a success or a refusal (4xx), when the next save is a new request. Opening the form again starts
 * a new attempt.
 */
export function attemptKeys() {
  let key = "";
  return {
    /** The current attempt's key (created on first use). */
    get: () => (key ||= crypto.randomUUID()),
    /** Record the outcome: success (no error) or a refusal ends the attempt. */
    settle: (err?: unknown) => {
      if (err === undefined || (err instanceof ApiError && err.status >= 400 && err.status < 500)) key = "";
    },
    reset: () => {
      key = "";
    },
  };
}

/** One attempt key per form, kept across re-renders. */
export function useAttemptKey(): ReturnType<typeof attemptKeys> {
  const [keys] = useState(attemptKeys);
  return keys;
}
