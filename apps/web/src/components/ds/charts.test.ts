import { describe, expect, it } from "vitest";
import { countTicks } from "./charts";

describe("countTicks", () => {
  it("starts at zero and puts the top tick above the largest value", () => {
    expect(countTicks(49)).toEqual([0, 20, 40, 60]);
    expect(countTicks(40)).toEqual([0, 10, 20, 30, 40, 50]);
  });

  it("keeps whole-number steps for small and empty counts", () => {
    expect(countTicks(0)).toEqual([0, 1]);
    expect(countTicks(3)).toEqual([0, 1, 2, 3, 4]);
  });
});
