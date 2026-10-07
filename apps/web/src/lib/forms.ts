"use client";

import { useState } from "react";
import { ApiError, errorMessage } from "@/lib/api/client";

/**
 * Minimal controlled-form state with server-side error mapping. Fields are strings in the UI;
 * empty strings become null/undefined when building the request body.
 */
export function useFormState<T extends Record<string, string>>(initial: T) {
  const [values, setValues] = useState<T>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  return {
    values,
    errors,
    formError,
    set: (key: keyof T) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value })),
    setValue: (key: keyof T, value: string) => setValues((v) => ({ ...v, [key]: value })),
    reset: (next: T = initial) => {
      setValues(next);
      setErrors({});
      setFormError(null);
    },
    clearErrors: () => {
      setErrors({});
      setFormError(null);
    },
    /** Map an API error onto fields (validation) or the form banner (anything else). */
    fail: (err: unknown) => {
      if (err instanceof ApiError && err.code === "validation_failed" && err.problem.errors?.length) {
        setErrors(err.fieldErrors());
        setFormError(null);
      } else {
        setErrors({});
        setFormError(errorMessage(err));
      }
    },
  };
}

/** "" → null, otherwise the trimmed value. */
export const orNull = (v: string): string | null => (v.trim() === "" ? null : v.trim());
/** "" → undefined, otherwise the trimmed value. */
export const orUndefined = (v: string): string | undefined => (v.trim() === "" ? undefined : v.trim());
