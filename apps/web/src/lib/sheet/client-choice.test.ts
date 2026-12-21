import { describe, expect, it } from "vitest";
import { choiceFields, choiceFilter, choiceOf } from "./client-choice";

describe("client choice", () => {
  it("filters", () => {
    expect(choiceFilter("")).toEqual({});
    expect(choiceFilter("3pl")).toEqual({ thirdParty: "true" });
    expect(choiceFilter("c1")).toEqual({ customerId: "c1" });
  });
  it("maps to trip fields", () => {
    expect(choiceFields("c1")).toEqual({ customerId: "c1", thirdParty: false });
    expect(choiceFields("3pl")).toEqual({ customerId: null, thirdParty: true });
    expect(choiceFields("3pl", "x")).toEqual({ customerId: "x", thirdParty: true });
    expect(choiceFields("")).toEqual({ customerId: null, thirdParty: false });
  });
  it("reads a trip without rewriting it", () => {
    expect(choiceOf({ thirdParty: false, customer: { id: "britannia" } })).toBe("britannia");
    expect(choiceOf({ thirdParty: true, customer: { id: "x" } })).toBe("3pl");
    expect(choiceOf({ thirdParty: false, customer: null })).toBe("");
  });
});
