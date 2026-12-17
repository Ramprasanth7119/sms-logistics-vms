import type { ProblemDetails } from "@vms/contracts";
import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import { attemptKeys } from "./use-attempt-key";

const problem = (status: number, code: string) => new ApiError({ type: "x", title: "x", status, code } as ProblemDetails);

describe("attemptKeys", () => {
  it("keeps the key while the outcome is unknown, and drops it after success or a refusal", () => {
    const a = attemptKeys();
    const first = a.get();
    expect(a.get()).toBe(first);
    a.settle(new TypeError("Failed to fetch"));
    expect(a.get()).toBe(first);
    a.settle(problem(503, "internal_error"));
    expect(a.get()).toBe(first);
    a.settle(problem(422, "validation_failed"));
    const second = a.get();
    expect(second).not.toBe(first);
    a.settle();
    expect(a.get()).not.toBe(second);
  });

  it("starts a new attempt on reset (the form opened again)", () => {
    const a = attemptKeys();
    const first = a.get();
    a.reset();
    expect(a.get()).not.toBe(first);
  });
});
