/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { addDays, todayIST, uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, type Client, request, signInAll, type Who, type World } from "./world";

// The payment totals and the payment filter that admin and finance read.

let world: World;
let as: Record<Who, Client>;
const today = todayIST();

async function newTrip(code: string, incomeAmount: string | null, billing: Record<string, unknown> | null, extra: Record<string, unknown> = {}): Promise<string> {
  const { doc } = await import("@/server/seed/db");
  const t = doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status: "completed", incomeAmount, ...extra });
  await (await world.db()).collection("trips").insertOne({ ...t, billing } as never);
  return t._id as string;
}
const billed = (dueIn: number) => ({ status: "billed", billDate: addDays(today, -10), invoiceNumber: "B-1", creditDays: 5, dueDate: addDays(today, dueIn), source: "manual" });
const codes = async (payment: string) => ((await as.adminA.call("GET", `/trips?view=all&limit=100&payment=${payment}`)).data.items as any[]).map((t) => t.code).filter((c) => c.startsWith("TP-")).sort();

let before: any;
beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  before = (await as.adminA.call("GET", "/trips/payments")).data;
  await newTrip("TP-NONE", "1000.50", null);
  await newTrip("TP-NOFREIGHT", null, { status: "unbilled", unbilledReason: "pod_not_received" });
  await newTrip("TP-SOON", "2000.25", billed(2));
  await newTrip("TP-TODAY", "100.00", billed(0));
  await newTrip("TP-LATE", "3000.00", billed(-1));
  await newTrip("TP-PAID", "4000.00", { ...billed(-1), status: "paid", paidDate: today });
  await newTrip("TP-RUNNING", "9999.00", null, { status: "running" });
});

describe("GET /trips/payments", () => {
  it("adds up the freight by payment status for admin and finance", async () => {
    for (const who of ["adminA", "financeA"] as Who[]) {
      const res = await as[who].call("GET", "/trips/payments");
      expect(res.status).toBe(200);
      const added = (k: string) => [res.data[k].trips - before[k].trips, (Number(res.data[k].amount) - Number(before[k].amount)).toFixed(2), res.data[k].withoutFreight - before[k].withoutFreight];
      expect(added("unbilled")).toEqual([2, "1000.50", 1]);
      expect(added("billed")).toEqual([3, "5100.25", 0]);
      expect(added("overdue")).toEqual([1, "3000.00", 0]);
      expect(added("paid")).toEqual([1, "4000.00", 0]);
    }
  });

  it("follows the client filter", async () => {
    const res = await as.adminA.call("GET", `/trips/payments?customerId=${uuidv7()}`);
    expect(res.data.billed).toEqual({ trips: 0, amount: "0.00", withoutFreight: 0 });
  });

  it("refuses signed-out and everyone without finance access, and shows another tenant nothing", async () => {
    expect((await request(null, "GET", "/trips/payments")).status).toBe(401);
    for (const who of ["operatorV1", "driverA", "viewerA"] as Who[]) expect((await as[who].call("GET", "/trips/payments")).status).toBe(403);
    expect((await as.adminB.call("GET", "/trips/payments")).data.paid.trips).toBe(0);
  });
});

describe("GET /trips?payment=", () => {
  it("lists exactly the trips of each status, completed ones only", async () => {
    expect(await codes("unbilled")).toEqual(["TP-NOFREIGHT", "TP-NONE"]);
    expect(await codes("billed")).toEqual(["TP-LATE", "TP-SOON", "TP-TODAY"]);
    expect(await codes("overdue")).toEqual(["TP-LATE"]);
    expect(await codes("paid")).toEqual(["TP-PAID"]);
    expect((await as.adminA.call("GET", "/trips?payment=other")).status).toBe(422);
  });
});
