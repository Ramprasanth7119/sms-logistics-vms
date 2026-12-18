import { describe, expect, it } from "vitest";
import { collectRows } from "./collect";

const pages = (sizes: number[]) => {
  let i = 0;
  return async () => {
    const n = sizes[i]!;
    i++;
    return { items: Array.from({ length: n }, (_, k) => k), nextCursor: i < sizes.length ? `c${i}` : null };
  };
};

describe("collectRows", () => {
  it("reads every page when under the cap", async () => {
    const r = await collectRows(pages([3, 3, 2]), 100);
    expect(r.rows).toHaveLength(8);
    expect(r.truncated).toBeUndefined();
  });

  it("stops at the row cap and says so", async () => {
    const r = await collectRows(pages([3, 3, 3, 3]), 5);
    expect(r.rows).toHaveLength(5);
    expect(r.truncated).toMatchObject({ shown: 5 });
  });

  it("stops when the time budget is spent", async () => {
    const r = await collectRows(pages([2, 2, 2]), 100, -1);
    expect(r.rows).toHaveLength(2);
    expect(r.truncated?.reason).toBe("time limit");
  });
});
