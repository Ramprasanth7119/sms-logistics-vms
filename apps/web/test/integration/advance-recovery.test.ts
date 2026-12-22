import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { backend, buildWorld, signIn, type Client, type World } from "./world";

// Q13 (decided by the product owner, 22 Dec 2026): money a driver was advanced but did not account
// for is recovered from the driver, never lost silently, and written off only by an admin with a reason.

let world: World;
let admin: Client;
let finance: Client;
let ops: Client;
let seq = 0;

async function trip(): Promise<string> {
  const b = await backend();
  const db = await world.db();
  seq += 1;
  const d = b.doc("trips" as never, {
    id: uuidv7(),
    tenantId: world.tenantA,
    vendorId: world.v1,
    code: `TRP-AR-${String(seq).padStart(6, "0")}`,
    status: "arrived",
    driverId: world.drivers.a,
    startedAt: new Date(Date.now() - 6 * 3_600_000),
    lrNumber: `LR-AR-${seq}`,
  });
  await db.collection("trips").insertOne(d as never);
  return d._id as string;
}

/** A paid trip advance of 1000 of which only 400 was accounted for: 600 is left with the driver. */
async function advanceWithExcess(): Promise<{ tripId: string; advanceId: string }> {
  const tripId = await trip();
  seq += 1;
  const paid = await admin.call("POST", "/advances", { driverId: world.drivers.a, tripId, type: "trip", amount: 1000 + seq, payment: { paymentReference: `UTR-AR-${seq}-A`, paymentMode: "bank_transfer" } });
  expect(paid.status, JSON.stringify(paid.data)).toBe(201);
  expect((await ops.call("POST", `/advances/${paid.data.id}/settlements`, { kind: "expense", amount: 400 + seq, category: "other" })).status).toBe(201);
  const settled = await finance.call("POST", `/trips/${tripId}/settle-advances`);
  expect(settled.status, JSON.stringify(settled.data)).toBe(200);
  expect(settled.data.summary.balance).toBe("600.00");
  return { tripId, advanceId: paid.data.id as string };
}

beforeAll(async () => {
  world = await buildWorld();
  admin = await signIn(world.users.adminA.email);
  finance = await signIn(world.users.financeA.email);
  ops = await signIn(world.users.opsA.email);
});

describe("recoverable balance", () => {
  it("lists the driver with the excess, then the next advance deducts it", async () => {
    const { advanceId } = await advanceWithExcess();
    const list = await finance.call("GET", "/advances/recoverable");
    expect(list.status, JSON.stringify(list.data)).toBe(200);
    const row = list.data.items.find((i: { driverId: string }) => i.driverId === world.drivers.a);
    expect(row).toMatchObject({ amount: "600.00", trips: 1, advances: 1 });
    expect((await ops.call("GET", "/advances/recoverable")).status).toBe(200);

    // The next advance: requested, then paid by finance with a deduction.
    const next = await ops.call("POST", "/advances", { driverId: world.drivers.a, type: "trip", amount: 2000 });
    expect(next.status, JSON.stringify(next.data)).toBe(201);
    const tooMuch = await finance.call("POST", `/advances/${next.data.id}/pay`, { paymentReference: "UTR-AR-N1", paymentMode: "bank_transfer", deduct: 700, version: next.data.version });
    expect(tooMuch.status).toBe(422);
    const paid = await finance.call("POST", `/advances/${next.data.id}/pay`, { paymentReference: "UTR-AR-N2", paymentMode: "bank_transfer", deduct: 600, version: next.data.version });
    expect(paid.status, JSON.stringify(paid.data)).toBe(200);

    const detail = await finance.call("GET", `/advances/${advanceId}/detail`);
    expect(detail.data.advance.balance).toMatchObject({ outstanding: "0.00", recovered: "600.00", state: "settled" });
    expect(detail.data.settlements.find((x: { mode: string }) => x.mode === "advance_deduction")).toMatchObject({ amount: "600.00", status: "approved" });
    // The new advance itself is now what the driver holds (2000 given, 600 of it already went to the old balance).
    const after = await finance.call("GET", "/advances/recoverable");
    expect(after.data.items.find((i: { driverId: string }) => i.driverId === world.drivers.a)).toMatchObject({ amount: "2000.00", advances: 1 });
    expect((await finance.call("POST", `/advances/${next.data.id}/settlements`, { kind: "recovery", amount: 2000, mode: "cash" })).status).toBe(201);

    // Paying again is refused (idempotent): nothing is deducted twice.
    const again = await finance.call("POST", `/advances/${next.data.id}/pay`, { paymentReference: "UTR-AR-N3", paymentMode: "bank_transfer", deduct: 600, version: paid.data.version });
    expect(again.status).toBe(409);
    const db = await world.db();
    expect(await db.collection("advance_settlements").countDocuments({ advanceId, mode: "advance_deduction" } as never)).toBe(1);
  });

  it("one deduction can clear two older advances of the same driver", async () => {
    const first = await advanceWithExcess();
    const second = await advanceWithExcess();
    const next = await ops.call("POST", "/advances", { driverId: world.drivers.a, type: "trip", amount: 5000 });
    expect(next.status, JSON.stringify(next.data)).toBe(201);
    const owedNow = (await finance.call("GET", "/advances/recoverable")).data.items.find((i: { driverId: string }) => i.driverId === world.drivers.a).amount;
    const paid = await finance.call("POST", `/advances/${next.data.id}/pay`, { paymentReference: "UTR-AR-TWO", paymentMode: "bank_transfer", deduct: Number(owedNow), version: next.data.version });
    expect(paid.status, JSON.stringify(paid.data)).toBe(200);
    for (const id of [first.advanceId, second.advanceId]) {
      const d = await finance.call("GET", `/advances/${id}/detail`);
      expect(d.data.advance.balance.outstanding).toBe("0.00");
    }
    expect((await finance.call("POST", `/advances/${next.data.id}/settlements`, { kind: "recovery", amount: 5000, mode: "cash" })).status).toBe(201);
  });

  it("clears with cash returned by the driver", async () => {
    const { advanceId } = await advanceWithExcess();
    const r = await finance.call("POST", `/advances/${advanceId}/settlements`, { kind: "recovery", amount: 600, mode: "cash" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.advance.balance.outstanding).toBe("0.00");
    const list = await finance.call("GET", "/advances/recoverable");
    expect(list.data.items.find((i: { driverId: string }) => i.driverId === world.drivers.a)).toBeUndefined();
  });

  it("writes off only for an admin, with a reason, audited and shown as a loss", async () => {
    const { advanceId } = await advanceWithExcess();
    const body = { kind: "recovery", amount: 600, mode: "write_off", note: "Driver left, unreachable" };
    expect((await finance.call("POST", `/advances/${advanceId}/settlements`, body)).status).toBe(403);
    expect((await admin.call("POST", `/advances/${advanceId}/settlements`, { ...body, note: undefined })).status).toBe(422);
    expect((await admin.call("POST", `/advances/${advanceId}/settlements`, { kind: "recovery", amount: 600, mode: "advance_deduction" })).status).toBe(422);
    const ok = await admin.call("POST", `/advances/${advanceId}/settlements`, body);
    expect(ok.status, JSON.stringify(ok.data)).toBe(201);
    expect(ok.data.advance.balance).toMatchObject({ outstanding: "0.00", writtenOff: "600.00", recovered: "0.00" });
    const db = await world.db();
    expect(await db.collection("audit_logs").countDocuments({ action: "advance.written_off" } as never)).toBe(1);
    const list = await finance.call("GET", "/advances/recoverable");
    expect(list.data.writtenOff).toMatchObject({ count: 1, amount: "600.00" });
    expect(list.data.items.find((i: { driverId: string }) => i.driverId === world.drivers.a)).toBeUndefined();
  });
});
