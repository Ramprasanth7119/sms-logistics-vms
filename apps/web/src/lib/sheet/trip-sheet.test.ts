import type { TripListItem } from "@vms/contracts";
import { describe, expect, it } from "vitest";
import { buildCommit, cellReducer, cellId, departureFor, draftIssues, draftToInput, editBlock, emptyDraft, move, patchDraft, type SheetPermissions } from "./trip-sheet";

const TZ = "Asia/Kolkata";
const ALL: SheetPermissions = { update: true, assign: true, customerRead: true };
const place = (name: string) => ({ name, short: name, latitude: null, longitude: null });
const trip = (over: Partial<TripListItem> = {}): TripListItem =>
  ({
    id: "t1",
    code: "T-1",
    lrNumber: null,
    status: "scheduled",
    vehicle: null,
    driver: null,
    customer: null,
    origin: place("Chennai"),
    destination: place("Pune"),
    stopCount: 2,
    plannedDepartureAt: "2026-12-17T03:30:00.000Z",
    cargoDescription: null,
    version: 3,
    ...over,
  }) as TripListItem;

describe("editBlock", () => {
  it("allows planning edits and blocks status", () => {
    expect(editBlock("from", trip(), ALL)).toBeNull();
    expect(editBlock("status", trip(), ALL)).toMatch(/trip page/);
  });
  it("needs trip.update, and trip.assign for vehicle", () => {
    expect(editBlock("lr", trip(), { ...ALL, update: false })).toMatch(/cannot edit/);
    expect(editBlock("vehicle", trip(), { ...ALL, assign: false })).toMatch(/cannot assign/);
  });
  it("after dispatch only the late-editable columns stay open", () => {
    const t = trip({ status: "running" });
    expect(editBlock("lr", t, ALL)).toBeNull();
    expect(editBlock("cargo", t, ALL)).toBeNull();
    expect(editBlock("date", t, ALL)).toMatch(/dispatched/);
    expect(editBlock("from", t, ALL)).toBe("Change the route from the trip page");
    expect(editBlock("to", trip({ status: "dispatched" }), ALL)).toBe("Change the route from the trip page");
    expect(editBlock("customer", t, ALL)).toMatch(/dispatched/);
    expect(editBlock("vehicle", t, ALL)).toMatch(/Swap/);
  });
  it("closed trips are locked", () => {
    expect(editBlock("lr", trip({ status: "completed" }), ALL)).toMatch(/closed/);
  });
  it("route cells need exactly two stops; driver needs a vehicle", () => {
    expect(editBlock("to", trip({ stopCount: 3 }), ALL)).toBe("Change the route from the trip page");
    expect(editBlock("from", trip({ stopCount: 3 }), ALL)).toBe("Change the route from the trip page");
    expect(editBlock("driver", trip(), ALL)).toMatch(/vehicle first/);
    expect(editBlock("driver", trip({ vehicle: { id: "v1", registrationNumber: "TN01" } }), ALL)).toBeNull();
  });
});

describe("buildCommit", () => {
  it("does nothing when the value is unchanged", () => {
    expect(buildCommit("from", " Chennai ", trip(), TZ)).toEqual({ op: "none" });
    expect(buildCommit("date", "2026-12-17", trip(), TZ)).toEqual({ op: "none" });
  });
  it("cleans the LR number and clears it when empty", () => {
    expect(buildCommit("lr", " 24170 a! ", trip(), TZ)).toEqual({ op: "patch", body: { lrNumber: "24170 A" } });
    expect(buildCommit("lr", "", trip({ lrNumber: "55" }), TZ)).toEqual({ op: "patch", body: { lrNumber: null } });
    expect(buildCommit("lr", "5", trip(), TZ)).toMatchObject({ op: "invalid" });
  });
  it("sends both stops when one place changes", () => {
    expect(buildCommit("to", "Madurai", trip(), TZ)).toEqual({
      op: "patch",
      body: { stops: [{ kind: "pickup", name: "Chennai" }, { kind: "drop", name: "Madurai" }] },
    });
    expect(buildCommit("from", "x", trip(), TZ)).toMatchObject({ op: "invalid" });
  });
  it("moves the date but keeps the time of day", () => {
    const c = buildCommit("date", "2026-12-20", trip(), TZ);
    expect(c).toEqual({ op: "patch", body: { plannedDepartureAt: "2026-12-20T03:30:00.000Z" } });
    expect(buildCommit("date", "nope", trip(), TZ)).toMatchObject({ op: "invalid" });
  });
  it("assigns the picked vehicle, or the picked driver on the current vehicle", () => {
    expect(buildCommit("vehicle", "v9", trip(), TZ)).toEqual({ op: "assign", body: { vehicleId: "v9", driverId: null } });
    // changing the vehicle keeps the driver already on the trip
    const driven = trip({ vehicle: { id: "v1", registrationNumber: "TN01" }, driver: { id: "d1", name: "Asha" } } as Partial<TripListItem>);
    expect(buildCommit("vehicle", "v9", driven, TZ)).toEqual({ op: "assign", body: { vehicleId: "v9", driverId: "d1" } });
    const t = trip({ vehicle: { id: "v1", registrationNumber: "TN01" } });
    expect(buildCommit("driver", "d2", t, TZ)).toEqual({ op: "assign", body: { vehicleId: "v1", driverId: "d2" } });
    expect(buildCommit("driver", "d2", trip(), TZ)).toMatchObject({ op: "invalid" });
  });
  it("customer can be cleared", () => {
    const t = trip({ customer: { id: "c1", name: "MRF" } });
    // Blank also clears the 3PL mark, or the cell would keep showing 3PL.
    expect(buildCommit("customer", "", t, TZ)).toEqual({ op: "patch", body: { customerId: null, thirdParty: false } });
  });
});

describe("departureFor", () => {
  it("uses 09:00 when there was no departure", () => {
    expect(departureFor("2026-12-17", null, TZ)).toBe("2026-12-17T03:30:00.000Z");
  });
});

describe("new row", () => {
  it("lists what is missing", () => {
    expect(draftIssues(emptyDraft("2026-12-17"))).toEqual(["vendor", "from", "to"]);
    const ok = { ...emptyDraft("2026-12-17", "v"), from: "Chennai", to: "Pune" };
    expect(draftIssues(ok)).toEqual([]);
    expect(draftIssues({ ...ok, driverId: "d" })).toEqual(["vehicle"]);
  });
  it("builds the create body", () => {
    const body = draftToInput({ ...emptyDraft("2026-12-17", "v"), from: " Chennai ", to: "Pune", lr: "ab1", vehicleId: "veh" }, TZ);
    expect(body).toMatchObject({ vendorId: "v", lrNumber: "AB1", vehicleId: "veh", driverId: null, customerId: null, plannedDepartureAt: "2026-12-17T03:30:00.000Z" });
    expect(body.stops).toEqual([{ kind: "pickup", name: "Chennai" }, { kind: "drop", name: "Pune" }]);
  });
});

describe("move", () => {
  const at = (row: number, col: number) => ({ row, col });
  it("arrows stop at the edges", () => {
    expect(move(at(0, 0), "ArrowUp", false, 5, 9)).toEqual(at(0, 0));
    expect(move(at(0, 0), "ArrowLeft", false, 5, 9)).toEqual(at(0, 0));
    expect(move(at(4, 8), "ArrowDown", false, 5, 9)).toEqual(at(4, 8));
    expect(move(at(1, 1), "ArrowRight", false, 5, 9)).toEqual(at(1, 2));
  });
  it("Tab wraps to the next row and Shift+Tab back", () => {
    expect(move(at(1, 8), "Tab", false, 5, 9)).toEqual(at(2, 0));
    expect(move(at(2, 0), "Tab", true, 5, 9)).toEqual(at(1, 8));
    expect(move(at(4, 8), "Tab", false, 5, 9)).toEqual(at(4, 8));
  });
  it("Enter goes down, Shift+Enter up", () => {
    expect(move(at(1, 3), "Enter", false, 5, 9)).toEqual(at(2, 3));
    expect(move(at(1, 3), "Enter", true, 5, 9)).toEqual(at(0, 3));
  });
  it("Home and End; empty grid stays put", () => {
    expect(move(at(1, 3), "Home", false, 5, 9)).toEqual(at(1, 0));
    expect(move(at(1, 3), "End", false, 5, 9)).toEqual(at(1, 8));
    expect(move(at(0, 0), "ArrowDown", false, 0, 9)).toEqual(at(0, 0));
  });
});

describe("patchDraft", () => {
  it("keeps the cell typed last, whichever it is, so Enter never drops it", () => {
    const d = { ...emptyDraft("2026-12-19", "v1"), from: "AKM", to: "TVT" };
    expect(draftToInput(patchDraft(d, "lr", "QA-1"), TZ)).toMatchObject({ lrNumber: "QA-1" });
    expect(draftToInput(patchDraft(d, "cargo", "Tyres"), TZ)).toMatchObject({ cargoDescription: "Tyres" });
    expect(patchDraft(d, "date", "2026-12-20").date).toBe("2026-12-20");
    expect(patchDraft(d, "to", "QA2").to).toBe("QA2");
  });
  it("drops the driver only when the vehicle changes", () => {
    const d = { ...emptyDraft("2026-12-19"), vehicleId: "a", driverId: "x" };
    expect(patchDraft(d, "vehicle", "a").driverId).toBe("x");
    expect(patchDraft(d, "vehicle", "b").driverId).toBe("");
  });
});

describe("cellReducer", () => {
  const id = cellId("t1", "lr");
  it("goes saving, saved, then clears", () => {
    let s = cellReducer({}, { type: "saving", id, shown: "55", typed: "55" });
    expect(s[id]).toEqual({ status: "saving", shown: "55", typed: "55" });
    s = cellReducer(s, { type: "saved", id });
    expect(s[id]).toEqual({ status: "saved" });
    s = cellReducer(s, { type: "clear", id });
    expect(s).toEqual({});
  });
  it("a failure keeps the message and what was typed, so the edit can be retried", () => {
    const s = cellReducer({ [id]: { status: "saving", shown: "55", typed: "55" } }, { type: "failed", id, message: "Version conflict", shown: "55", typed: "55" });
    expect(s[id]).toEqual({ status: "error", message: "Version conflict", shown: "55", typed: "55" });
  });
  it("clearing an unknown cell returns the same state", () => {
    const s = {};
    expect(cellReducer(s, { type: "clear", id })).toBe(s);
  });
});
