/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, request, signInAll, type Client, type Who, type World } from "./world";

// Fuel and FASTag cards: CRUD and permissions, card-to-vehicle history, manual statement entry
// (unknown cards flagged, duplicates guarded) and the two combined reports.

let world: World;
let c: Record<Who, Client>;
let v1: { id: string; registrationNumber: string };
let v2: { id: string; registrationNumber: string };

async function vehicle(reg: string) {
  const r = await c.adminA.call("POST", "/vehicles", { registrationNumber: reg, vendorId: world.v1, vehicleType: "hcv" });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return { id: r.data.id as string, registrationNumber: reg };
}

const fuelLine = (over: Record<string, unknown> = {}) => ({ kind: "fuel", date: "2026-02-10", cardNumber: "FC 1111", bunk: "Indian Oil Karur", litres: "100.10", amount: "9000.10", billNumber: "B-1", ...over });
const tollLine = (over: Record<string, unknown> = {}) => ({ kind: "toll", date: "2026-02-11", cardNumber: "TG-2222", plaza: "Chennasamudram", amount: "310.00", ...over });

beforeAll(async () => {
  world = await buildWorld();
  c = await signInAll(world);
  v1 = await vehicle("TN01CD1001");
  v2 = await vehicle("TN01CD1002");
});

describe("card CRUD and permissions", () => {
  it("rejects signed-out, low-privilege and driver callers", async () => {
    expect((await request(null, "GET", "/cards")).status).toBe(401);
    expect((await request(null, "POST", "/cards", { type: "fuel", number: "ZZ9999" })).status).toBe(401);
    expect((await c.operatorV1.call("POST", "/cards", { type: "fuel", number: "ZZ9999" })).status).toBe(403);
    expect((await c.driverA.call("POST", "/cards", { type: "fuel", number: "ZZ9999" })).status).toBe(403);
    expect((await c.driverA.call("POST", "/card-statements", { lines: [fuelLine()] })).status).toBe(403);
    // operations managers can read cards and reports but do not hold fuel.approve
    expect((await c.opsA.call("POST", "/cards", { type: "fuel", number: "ZZ9999" })).status).toBe(403);
    expect((await c.opsA.call("GET", "/cards")).status).toBe(200);
  });

  it("rejects invalid input without echoing it", async () => {
    const r = await c.adminA.call("POST", "/cards", { type: "fuel", number: "bad<script>" });
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.data)).not.toContain("bad<script>");
    expect((await c.adminA.call("POST", "/cards", { type: "voucher", number: "AB1234" })).status).toBe(422);
    expect((await c.adminA.call("POST", "/cards", { type: "fuel", number: "AB1234", extra: 1 })).status).toBe(422);
  });

  it("creates, reads back, audits, and refuses a duplicate number (spaces and case ignored)", async () => {
    const r = await c.adminA.call("POST", "/cards", { type: "fuel", number: "ab 5555", provider: "IOCL", vehicleId: v1.id, from: "2026-01-01" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data).toMatchObject({ type: "fuel", number: "AB5555", provider: "IOCL", heldSince: "2026-01-01", vehicle: { id: v1.id }, version: 1 });
    const db = await world.db();
    expect(await db.collection("cards").findOne({ _id: r.data.id } as never)).toMatchObject({ tenantId: world.tenantA, number: "AB5555", vehicleId: v1.id });
    expect(await db.collection("card_assignments").countDocuments({ cardId: r.data.id, open: true } as never)).toBe(1);
    expect(await db.collection("audit_logs").findOne({ action: "card.created", entityId: r.data.id } as never)).not.toBeNull();
    expect((await c.adminA.call("POST", "/cards", { type: "fuel", number: "AB-5555" })).status).toBe(409);
    // the same number on a FASTag is a different card
    expect((await c.adminA.call("POST", "/cards", { type: "toll", number: "AB5555" })).status).toBe(201);
  });

  it("hides cards from another tenant", async () => {
    const mine = (await c.adminA.call("POST", "/cards", { type: "fuel", number: "ISO0001" })).data;
    expect((await c.adminB.call("GET", `/cards/${mine.id}`)).status).toBe(404);
    expect((await c.adminB.call("PATCH", `/cards/${mine.id}`, { active: false, version: 1 })).status).toBe(404);
    expect((await c.adminB.call("GET", "/cards")).data.items).toEqual([]);
  });

  it("updates with a version check and audits", async () => {
    const card = (await c.adminA.call("POST", "/cards", { type: "toll", number: "UPD0001" })).data;
    const ok = await c.adminA.call("PATCH", `/cards/${card.id}`, { provider: "ICICI FASTag", active: false, version: card.version });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ provider: "ICICI FASTag", active: false, version: 2 });
    expect((await c.adminA.call("PATCH", `/cards/${card.id}`, { active: true, version: 1 })).status).toBe(409);
    expect(await (await world.db()).collection("audit_logs").findOne({ action: "card.updated", entityId: card.id } as never)).not.toBeNull();
  });

  it("moves a card between vehicles keeping the history, and rejects bad moves", async () => {
    const card = (await c.adminA.call("POST", "/cards", { type: "fuel", number: "MOVE001", vehicleId: v1.id, from: "2026-01-01" })).data;
    expect((await c.adminA.call("POST", `/cards/${card.id}/assign`, { vehicleId: v1.id, from: "2026-02-01", version: card.version })).status).toBe(409);
    expect((await c.adminA.call("POST", `/cards/${card.id}/assign`, { vehicleId: v2.id, from: "2025-12-01", version: card.version })).status).toBe(422);
    const moved = await c.adminA.call("POST", `/cards/${card.id}/assign`, { vehicleId: v2.id, from: "2026-03-01", version: card.version });
    expect(moved.status, JSON.stringify(moved.data)).toBe(200);
    expect(moved.data.vehicle.id).toBe(v2.id);
    expect(moved.data.history.map((h: any) => [h.vehicleId, h.from, h.to])).toEqual([
      [v2.id, "2026-03-01", null],
      [v1.id, "2026-01-01", "2026-03-01"],
    ]);
    const off = await c.adminA.call("POST", `/cards/${card.id}/assign`, { vehicleId: null, from: "2026-04-01", version: moved.data.version });
    expect(off.data.vehicle).toBeNull();
    expect(off.data.history[0]).toMatchObject({ vehicleId: v2.id, to: "2026-04-01" });
    expect(await (await world.db()).collection("audit_logs").countDocuments({ action: "card.assigned", entityId: card.id } as never)).toBe(2);
  });
});

describe("statement entry", () => {
  let fuelCard: any;
  beforeAll(async () => {
    fuelCard = (await c.adminA.call("POST", "/cards", { type: "fuel", number: "FC1111", provider: "IOCL", vehicleId: v1.id, from: "2026-01-01" })).data;
    const moved = await c.adminA.call("POST", `/cards/${fuelCard.id}/assign`, { vehicleId: v2.id, from: "2026-03-01", version: fuelCard.version });
    expect(moved.status).toBe(200);
    expect((await c.adminA.call("POST", "/cards", { type: "toll", number: "TG2222", vehicleId: v1.id, from: "2026-01-01" })).status).toBe(201);
  });

  it("resolves a fuel line to the vehicle that held the card on that date and stores the card on the fill", async () => {
    const r = await c.adminA.call("POST", "/card-statements", { lines: [fuelLine(), fuelLine({ date: "2026-03-05", litres: "50.20", amount: "4500.05", billNumber: "B-2" })] });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ saved: 2, flagged: 0, failed: 0 });
    expect(r.data.results[0].vehicle.id).toBe(v1.id);
    expect(r.data.results[1].vehicle.id).toBe(v2.id);
    const db = await world.db();
    const fills = await db.collection("fuel_transactions").find({ cardNumber: "FC1111" } as never).sort({ filledAt: 1 }).toArray();
    expect(fills.map((f) => [f.vehicleId, f.litres, f.totalCost, f.stationName, f.paymentMode, f.cardId])).toEqual([
      [v1.id, "100.10", "9000.10", "Indian Oil Karur", "fleet_card", fuelCard.id],
      [v2.id, "50.20", "4500.05", "Indian Oil Karur", "fleet_card", fuelCard.id],
    ]);
    const line = await db.collection("card_statement_lines").findOne({ _id: r.data.results[0].lineId } as never);
    expect(line).toMatchObject({ vehicleId: v1.id, vendorId: world.v1, flag: null, cardNumber: "FC1111", recordId: String(fills[0]!._id) });
    expect(await db.collection("audit_logs").findOne({ action: "card.statement_line_saved", entityId: r.data.results[0].lineId } as never)).not.toBeNull();
  });

  it("flags an unknown card and a card nobody held that day, without refusing the line", async () => {
    const db = await world.db();
    const before = await db.collection("fuel_transactions").countDocuments({});
    const r = await c.adminA.call("POST", "/card-statements", { lines: [fuelLine({ cardNumber: "NOPE 9999", bunk: "HP Salem" }), fuelLine({ date: "2025-12-01", bunk: "BP Erode", billNumber: "B-3" })] });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ saved: 2, flagged: 2, failed: 0 });
    expect(r.data.results.map((x: any) => x.flag)).toEqual(["unknown_card", "no_holder"]);
    expect(r.data.results[0].vehicle).toBeNull();
    expect(await db.collection("fuel_transactions").countDocuments({})).toBe(before);
    expect(await db.collection("card_statement_lines").findOne({ _id: r.data.results[0].lineId } as never)).toMatchObject({ vehicleId: null, vendorId: null, flag: "unknown_card", cardNumber: "NOPE9999" });
    const flagged = await c.opsA.call("GET", "/card-statement-lines?unmatched=true");
    expect(flagged.data.items.map((i: any) => i.flag).sort()).toEqual(["no_holder", "unknown_card"]);
  });

  it("guards duplicates (same line, same bill) and lets a real second line through", async () => {
    const db = await world.db();
    const lines = () => db.collection("card_statement_lines").countDocuments({ cardNumber: "FC1111" } as never);
    const before = await lines();
    const dup = await c.adminA.call("POST", "/card-statements", { lines: [fuelLine()] });
    expect(dup.data).toMatchObject({ saved: 0, failed: 1 });
    expect(dup.data.results[0].outcome).toBe("duplicate");
    expect(await lines()).toBe(before);
    // Same bill number on another line: the fuel module's bill guard refuses it and nothing is left behind.
    const bill = await c.adminA.call("POST", "/card-statements", { lines: [fuelLine({ litres: "10.00", amount: "900.00" })] });
    expect(bill.data.results[0].outcome).toBe("duplicate");
    expect(await lines()).toBe(before);
    // A genuine identical second fill is allowed when asked for.
    const again = await c.adminA.call("POST", "/card-statements", { lines: [fuelLine({ billNumber: undefined, date: "2026-02-12", allowDuplicate: true }), fuelLine({ billNumber: undefined, date: "2026-02-12", allowDuplicate: true })] });
    expect(again.data).toMatchObject({ saved: 2, failed: 0 });
  });

  it("keeps good lines when another line in the request is invalid at the service level", async () => {
    const r = await c.adminA.call("POST", "/card-statements", { lines: [fuelLine({ date: "2999-01-01", billNumber: "B-F" }), fuelLine({ date: "2026-02-15", billNumber: "B-OK", litres: "20.00", amount: "1800.00" })] });
    expect(r.data.results.map((x: any) => x.outcome)).toEqual(["failed", "saved"]);
    expect(r.data.results[0].message).toBeTruthy();
  });

  it("validates the request shape", async () => {
    expect((await c.adminA.call("POST", "/card-statements", { lines: [] })).status).toBe(422);
    expect((await c.adminA.call("POST", "/card-statements", { lines: [fuelLine({ litres: "abc" })] })).status).toBe(422);
    expect((await c.adminA.call("POST", "/card-statements", { lines: [{ kind: "toll", date: "2026-02-11", cardNumber: "TG2222", amount: "1.00" }] })).status).toBe(422);
  });

  it("puts a matched toll line in the finance entries under the toll category; needs finance.create", async () => {
    expect((await c.opsA.call("POST", "/card-statements", { lines: [tollLine()] })).status).toBe(403);
    const r = await c.financeA.call("POST", "/card-statements", { lines: [tollLine(), tollLine({ cardNumber: "UNKNOWN-TAG", plaza: "Vaniyambadi", date: "2026-02-12" })] });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ saved: 2, flagged: 1 });
    expect(r.data.results[0].vehicle.id).toBe(v1.id);
    expect(r.data.results[1].flag).toBe("unknown_card");
    const db = await world.db();
    const line = await db.collection("card_statement_lines").findOne({ _id: r.data.results[0].lineId } as never);
    const entry = await db.collection("finance_entries").findOne({ _id: line!.recordId } as never);
    const cat = await db.collection("finance_categories").findOne({ _id: entry!.categoryId } as never);
    expect(cat!.code).toBe("toll");
    expect(entry).toMatchObject({ kind: "expense", vehicleId: v1.id, vendorId: world.v1, amount: "310.00", entryDate: "2026-02-11" });
    expect(entry!.description).toContain("Chennasamudram");
    // a repeated toll line is refused
    expect((await c.financeA.call("POST", "/card-statements", { lines: [tollLine()] })).data.results[0].outcome).toBe("duplicate");
    // only finance readers list toll lines
    expect((await c.opsA.call("GET", "/card-statement-lines?kind=toll")).status).toBe(403);
    expect((await c.financeA.call("GET", "/card-statement-lines?kind=toll")).data.items).toHaveLength(2);
  });

  it("gives an earlier unmatched line its vehicle once the card is linked", async () => {
    const entered = await c.adminA.call("POST", "/card-statements", { lines: [fuelLine({ cardNumber: "LATE0001", date: "2026-02-20", billNumber: "B-L", litres: "30.00", amount: "2700.00" })] });
    expect(entered.data.results[0].flag).toBe("unknown_card");
    const card = await c.adminA.call("POST", "/cards", { type: "fuel", number: "LATE0001", vehicleId: v2.id, from: "2026-02-01" });
    expect(card.data.rematched).toBe(1);
    const db = await world.db();
    expect(await db.collection("card_statement_lines").findOne({ _id: entered.data.results[0].lineId } as never)).toMatchObject({ vehicleId: v2.id, flag: null, cardId: card.data.id });
    expect(await db.collection("fuel_transactions").countDocuments({ cardNumber: "LATE0001", vehicleId: v2.id } as never)).toBe(1);
  });
});

describe("combined reports", () => {
  const q = "from=2026-02-01&to=2026-03-31";

  it("lists the fuel lines per vehicle and card across bunks, with exact totals and an untied group", async () => {
    // a second bunk for the same card and vehicle
    await c.adminA.call("POST", "/card-statements", { lines: [fuelLine({ bunk: "HP Salem", date: "2026-02-18", billNumber: "B-HP", litres: "10.05", amount: "905.05" })] });
    const r = await c.opsA.call("GET", `/reports/fuel_by_card?${q}`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const groups = r.data.rows.filter((x: any) => x._kind === "group");
    const veh1 = groups.find((g: any) => g.label === v1.registrationNumber);
    // v1: three fills of 100.10 L / 9000.10 (one plus the allowed identical pair), 20.00 L / 1800.00 and 10.05 L / 905.05 at a second bunk
    expect(veh1.litres).toBe("330.35");
    expect(veh1.amount).toBe("29705.35");
    expect(groups.some((g: any) => g.label === `Card FC1111` && g.litres === veh1.litres)).toBe(true);
    expect(groups.find((g: any) => g.label === v2.registrationNumber)).toBeTruthy();
    expect(r.data.rows.filter((x: any) => x.place === "HP Salem").length).toBeGreaterThan(0);
    expect(groups.at(-2).label).toBe("Not tied to a vehicle");
    expect(r.data.totals).toEqual({ litres: "510.65", amount: "45905.50" });
    expect(r.data.links).toHaveLength(r.data.rows.length);
  });

  it("filters by vehicle and period", async () => {
    const r = await c.opsA.call("GET", `/reports/fuel_by_card?from=2026-03-01&to=2026-03-31&vehicleId=${v2.id}`);
    expect(r.data.rows.filter((x: any) => x._kind !== "group")).toHaveLength(1);
    expect(r.data.totals).toEqual({ litres: "50.20", amount: "4500.05" });
  });

  it("lists toll across plazas, needs finance.read, and exports", async () => {
    expect((await c.opsA.call("GET", `/reports/toll_by_card?${q}`)).status).toBe(403);
    const r = await c.financeA.call("GET", `/reports/toll_by_card?${q}`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.totals).toEqual({ amount: "620.00" });
    expect(r.data.rows.map((x: any) => x.label)).toEqual([v1.registrationNumber, "Card TG2222", "2026-02-11", "Not tied to a vehicle", "Card UNKNOWNTAG", "2026-02-12"]);
    const csv = await c.financeA.call("GET", `/reports/toll_by_card/export?${q}&format=csv`);
    expect(csv.status).toBe(200);
    expect(String(csv.data)).toContain("Chennasamudram");
    const xlsx = await c.financeA.call("GET", `/reports/toll_by_card/export?${q}&format=xlsx`);
    expect(xlsx.status).toBe(200);
    expect((await request(null, "GET", `/reports/toll_by_card?${q}`)).status).toBe(401);
  });

  it("shows another tenant nothing", async () => {
    const r = await c.adminB.call("GET", `/reports/fuel_by_card?${q}`);
    expect(r.status).toBe(200);
    expect(r.data.rows).toEqual([]);
  });
});
