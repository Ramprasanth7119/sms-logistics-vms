import { describe, expect, it } from "vitest";
import { parseMap } from "./decisions";

describe("saved decisions", () => {
  it("reads what was saved and ignores anything that is not a map", () => {
    expect(parseMap<string>('{"a":"approved"}')).toEqual({ a: "approved" });
    expect(parseMap<string>(null)).toEqual({});
    expect(parseMap<string>("not json")).toEqual({});
    expect(parseMap<string>("[1,2]")).toEqual({});
    expect(parseMap<string>("5")).toEqual({});
  });
});
