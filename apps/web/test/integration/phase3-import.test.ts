import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { backend, buildWorld, type World } from "./world";

// B3.7 (docs/audit/FIX-PLAN-2026-12-12.md): the Excel import reads everything, works in memory, then
// writes in one transaction. Changes made in VMS in between must not be overwritten, and numbers
// handed out in between must not be handed out again.

const DATA = path.resolve(__dirname, "../../../../docs/reference/client-data");
const TRUCKS = path.join(DATA, "MRF truck details.xlsx");
const BOOKINGS = path.join(DATA, "Today Booking.xlsx");
const REFERENCE_DATE = "2026-10-09";

let world: World;

async function seedDb() {
  const b = await backend();
  const { mongoClient } = await import("@/server/core/mongo");
  const client = await mongoClient();
  return new b.SeedDb(client, await world.db());
}

/** Runs `meanwhile` once, just before the import's write transaction starts. */
function interleave(db: Awaited<ReturnType<typeof seedDb>>, meanwhile: () => Promise<void>) {
  const original = db.transaction.bind(db);
  let done = false;
  db.transaction = (async (fn: never) => {
    if (!done) {
      done = true;
      await meanwhile();
    }
    return original(fn);
  }) as typeof db.transaction;
}

beforeAll(async () => {
  world = await buildWorld();
});

describe("B3.7 Excel import against live changes", () => {
  it("does not hand out a trip number that was used while the file was being read", async () => {
    const { importSheets } = await import("@/server/seed/excel-import");
    const db = await seedDb();
    const mongo = await world.db();
    const year = REFERENCE_DATE.slice(0, 4);
    let appCode = "";
    interleave(db, async () => {
      // Someone creates a trip in the app: it takes the next number.
      const c = await mongo
        .collection("tenant_counters")
        .findOneAndUpdate({ _id: `${world.tenantA}:trip:${year}` as never }, { $inc: { value: 1 }, $setOnInsert: { tenantId: world.tenantA, key: `trip:${year}` } }, { upsert: true, returnDocument: "after" });
      appCode = `TRP-${year}-${String(c!.value).padStart(6, "0")}`;
      await mongo.collection("trips").insertOne({ _id: `app-trip-${Date.now()}`, tenantId: world.tenantA, vendorId: world.v1, code: appCode, status: "assigned", deletedAt: null, underway: false } as never);
    });
    const report = await importSheets(db, world.tenantA, { trucks: TRUCKS, bookings: BOOKINGS }, { referenceDate: REFERENCE_DATE, allowNew: true });
    const created = report.rows.filter((r) => r.outcome === "created").length;
    expect(created).toBeGreaterThan(0);

    const trips = await mongo.collection("trips").find({ tenantId: world.tenantA }, { projection: { code: 1 } }).toArray();
    const codes = trips.map((t) => t.code as string);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toContain(appCode);
    // The counter is past every number in use, so the next trip made in the app is free too.
    const counter = await mongo.collection("tenant_counters").findOne({ tenantId: world.tenantA, key: `trip:${year}` });
    const highest = Math.max(...codes.filter((c) => c.startsWith(`TRP-${year}-`)).map((c) => Number(c.slice(9))));
    expect(Number(counter!.value)).toBe(highest);
  });

  it("reports a truck changed in VMS during the import as a conflict and leaves it alone", async () => {
    const { importSheets } = await import("@/server/seed/excel-import");
    const mongo = await world.db();
    // Tenant B starts empty (the first test filled tenant A).
    const tenant = world.tenantB;
    await importSheets(await seedDb(), tenant, { trucks: TRUCKS }, { referenceDate: REFERENCE_DATE, allowNew: true });
    // A stale status: every truck the bookings mention would be written back to "available".
    await mongo.collection("vehicles").updateMany({ tenantId: tenant }, { $set: { operationalStatus: "assigned" } });
    const trucks = await mongo.collection("vehicles").find({ tenantId: tenant }).toArray();
    expect(trucks.length).toBeGreaterThan(0);

    const db = await seedDb();
    interleave(db, async () => {
      // An office user edits every truck while the bookings file is being read.
      await mongo.collection("vehicles").updateMany({ tenantId: tenant }, { $set: { notes: "edited in VMS" }, $inc: { version: 1 } });
    });
    const report = await importSheets(db, tenant, { bookings: BOOKINGS }, { referenceDate: REFERENCE_DATE, allowNew: true });
    const conflicts = report.rows.filter((r) => r.outcome === "conflict" && /changed in VMS while the file was being imported/.test(r.message));

    const after = await mongo.collection("vehicles").find({ tenantId: tenant }).toArray();
    const moved = after.filter((v) => trucks.some((t) => t._id === v._id)).filter((v) => trucks.find((t) => t._id === v._id)?.operationalStatus !== v.operationalStatus);
    // Every truck kept the office edit, and none had its status changed by the import.
    const original = after.filter((v) => trucks.some((t) => t._id === v._id));
    expect(original).toHaveLength(trucks.length);
    expect(original.every((v) => v.notes === "edited in VMS")).toBe(true);
    expect(moved).toHaveLength(0);
    expect(conflicts.length).toBeGreaterThan(0);
  });
});
