import { describe, expect, it } from "vitest";
import { parseMap, parseScenario } from "./decisions";

describe("saved decisions", () => {
  it("reads what was saved and ignores anything that is not a map", () => {
    expect(parseMap<string>('{"a":"approved"}')).toEqual({ a: "approved" });
    expect(parseMap<string>(null)).toEqual({});
    expect(parseMap<string>("not json")).toEqual({});
    expect(parseMap<string>("[1,2]")).toEqual({});
    expect(parseMap<string>("5")).toEqual({});
  });
});

describe("saved demo scenario", () => {
  it("keeps a known scenario and falls back to a typical day", () => {
    expect(parseScenario("monsoon")).toBe("monsoon");
    expect(parseScenario(null)).toBe("typical");
    expect(parseScenario("drop table")).toBe("typical");
  });
});
