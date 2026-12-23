import { describe, expect, it } from "vitest";
import { LR_COPY_REQUIRED_MESSAGE, TRIP_ACTIONS, lrCopyBlockReason } from "./trip";

describe("lrCopyBlockReason", () => {
  it("refuses completing a trip without an LR copy, in plain words", () => {
    expect(lrCopyBlockReason("complete", false)).toBe(LR_COPY_REQUIRED_MESSAGE);
    expect(LR_COPY_REQUIRED_MESSAGE).toBe("Upload the LR copy before completing this trip.");
  });
  it("allows completing once a copy is on file", () => {
    expect(lrCopyBlockReason("complete", true)).toBeNull();
  });
  it("never blocks any other step", () => {
    for (const a of TRIP_ACTIONS.filter((x) => x !== "complete")) expect(lrCopyBlockReason(a, false)).toBeNull();
  });
});
