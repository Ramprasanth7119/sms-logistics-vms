/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { addDays, todayIST, uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, type Client, signInAll, type Who, type World } from "./world";

// Partially billed: a billed trip with some money received. Manual entry, the filter and the totals.

let world: World;
let as: Record<Who, Client>;
const today = todayIST();

async function newTrip(code: string, incomeAmount: string | null): Promise<string> {
  const { doc } = await import("@/server/seed/db");
  const t = doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status: "completed", incomeAmount });
  await (await world.db()).collection("trips").insertOne({ ...t, billing: null } as never);
  return t._id as string;
}
const put = (id: string, body: Record<string, unknown>) =>
  as.financeA.call("PUT", `/trips/${id}/billing`, { billDate: addDays(today, -5), invoiceNumber: "PB-1", creditDays: 7, version: 1, ...body });

let before: any;
beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  before = (await as.adminA.call("GET", "/trips/payments")).data;
});

describe("manual part payment", () => {
  it("shows Partially billed with the amounts, the balance and the due date", async () => {
    const id = await newTrip("PB-1", "5000.00");
    const res = await put(id, { status: "part_paid", receivedAmount: "2000" });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ status: "part_paid", receivedAmount: "2000.00", billedAmount: "5000.00", dueDate: addDays(today, 2), daysLeft: 2 });
    const stored = (await (await world.db()).collection("trips").findOne({ _id: id } as never)) as any;
    expect(stored.billing).toMatchObject({ status: "billed", receivedAmount: "2000.00" });
    expect((await as.adminA.call("GET", `/trips/${id}`)).data.billing.status).toBe("part_paid");
  });

  it("refuses nothing received, a negative amount, the whole freight and a trip without freight", async () => {
    const id = await newTrip("PB-2", "5000.00");
    for (const receivedAmount of ["0", "-5", "5000", "7000", "abc"]) expect((await put(id, { status: "part_paid", receivedAmount })).status).toBe(422);
    const none = await newTrip("PB-3", null);
    expect((await put(none, { status: "part_paid", receivedAmount: "10" })).status).toBe(422);
  });

  it("goes back to Billed (no money) and on to Paid", async () => {
    const id = await newTrip("PB-4", "1000.00");
    await put(id, { status: "part_paid", receivedAmount: "400" });
    const billedAgain = await put(id, { status: "billed", version: 2 });
    expect(billedAgain.data.status).toBe("billed");
    expect(billedAgain.data.receivedAmount ?? null).toBeNull();
    await put(id, { status: "part_paid", receivedAmount: "400", version: 3 });
    const paid = await put(id, { status: "paid", paidDate: today, version: 4 });
    expect(paid.data).toMatchObject({ status: "paid", daysLeft: null });
  });

  it("the part_paid filter lists exactly the part-paid trips", async () => {
    const id = await newTrip("PB-5", "5000.00");
    await put(id, { status: "part_paid", receivedAmount: "1000" });
    const items = (await as.adminA.call("GET", "/trips?view=all&limit=100&payment=part_paid")).data.items as any[];
    expect(items.map((t) => t.code)).toContain("PB-5");
    expect(items.every((t) => t.billing.status === "part_paid")).toBe(true);
  });
});

describe("filter and totals", () => {
  it("counts received money as received, keeps the balance in Billed, and in Overdue once late", async () => {
    await newTrip("PB-PLAIN", "1000.00").then((id) => put(id, { status: "billed" }));
    const late = await newTrip("PB-LATE", "3000.00");
    await put(late, { status: "part_paid", receivedAmount: "1000", billDate: addDays(today, -20), creditDays: 5 });
    const ok = await newTrip("PB-OK", "2000.00");
    await put(ok, { status: "part_paid", receivedAmount: "500.50" });
    const res = (await as.financeA.call("GET", "/trips/payments")).data;
    const added = (k: string) => [res[k].trips - before[k].trips, (Number(res[k].amount) - Number(before[k].amount)).toFixed(2), (Number(res[k].received) - Number(before[k].received)).toFixed(2)];
    expect(added("part_paid")).toEqual([4, "15000.00", "4500.50"]);
    expect(added("billed")).toEqual([5, "16000.00", "4500.50"]);
    expect(added("overdue")).toEqual([1, "3000.00", "1000.00"]);
    expect(added("paid")).toEqual([1, "1000.00", "1000.00"]);
  });
});
