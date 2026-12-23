import { describe, expect, it } from "vitest";
import { addStep, assignee, breachKey, responseStatus, type ResponseStep } from "./response";

const at = "2026-12-23T06:00:00Z";
const step = (kind: ResponseStep["kind"], text?: string): ResponseStep => ({ kind, at, by: "Office", text });

describe("breach response", () => {
  it("goes from open to acknowledged, assigned and resolved", () => {
    let steps: ResponseStep[] = [];
    expect(responseStatus(steps)).toBe("open");
    steps = addStep(steps, step("acknowledged"))!;
    expect(responseStatus(steps)).toBe("acknowledged");
    steps = addStep(steps, step("assigned", "Plant supervisor"))!;
    expect(responseStatus(steps)).toBe("assigned");
    expect(assignee(steps)).toBe("Plant supervisor");
    steps = addStep(steps, step("note", "Reefer restarted"))!;
    steps = addStep(steps, step("resolved"))!;
    expect(responseStatus(steps)).toBe("resolved");
    expect(steps).toHaveLength(4);
  });
  it("refuses empty notes, a second acknowledge, and acting on a closed breach", () => {
    expect(addStep([], step("note", "   "))).toBeNull();
    expect(addStep([step("acknowledged")], step("acknowledged"))).toBeNull();
    expect(addStep([step("resolved")], step("note", "late"))).toBeNull();
    expect(addStep([], step("reopened"))).toBeNull();
  });
  it("reopens a closed breach and forgets who had it", () => {
    const steps = addStep([step("assigned", "Fleet manager"), step("resolved")], step("reopened"))!;
    expect(responseStatus(steps)).toBe("open");
    expect(assignee(steps)).toBeUndefined();
  });
  it("keys a breach by its kind, vehicle and start", () => {
    expect(breachKey("temperature", "v1", at)).not.toBe(breachKey("route", "v1", at));
  });
});
