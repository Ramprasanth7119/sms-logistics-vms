/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, request, signIn, signInAll, type Client, type Who, type World } from "./world";

// Phase 1 of the fix plan (docs/audit/FIX-PLAN-2026-12-12.md): access-control holes S1–S6, S11, S15, S24.

let world: World;
let as: Record<Who, Client>;
let tripB: { id: string; code: string };
let fileOfB: string;
let fileOfV2: string;

const range = "from=2026-10-01&to=2026-10-31";

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const db = await world.db();
  const { doc } = await import("@/server/seed/db");
  const trip = (code: string, driverId: string, vendorId: string) => ({ ...doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId, code, status: "in_transit", driverId }) });
  const b = trip("TR-B-0001", world.drivers.b, world.v1);
  await db.collection("trips").insertMany([b as never, trip("TR-A-0001", world.drivers.a, world.v1) as never]);
  tripB = { id: b._id as string, code: "TR-B-0001" };
  const file = (vendorId: string, ownerType: string, ownerId: string, createdBy: string) => {
    const id = uuidv7();
    return { _id: id, id, tenantId: world.tenantA, vendorId, ownerType, ownerId, fileName: "licence.jpg", contentType: "image/jpeg", sizeBytes: 10, storageKey: `k/${id}`, status: "uploaded", createdBy, deletedAt: null, version: 1, createdAt: new Date(), updatedAt: new Date() };
  };
  const fb = file(world.v1, "driver", world.drivers.b, world.users.driverB.id);
  const fv2 = file(world.v2, "driver", world.drivers.v2, world.users.adminA.id);
  await db.collection("files").insertMany([fb as never, fv2 as never]);
  fileOfB = fb._id;
  fileOfV2 = fv2._id;
});

describe("B1.1 self scope means self", () => {
  it("a driver cannot read another driver's file; their own and the vendor admin's view still work", async () => {
    expect((await as.driverA.call("GET", `/files/${fileOfB}`)).status).toBe(404);
    expect((await as.driverA.call("GET", `/files/${fileOfB}/download-url`)).status).toBe(404);
    expect((await as.driverB.call("GET", `/files/${fileOfB}`)).status).toBe(200);
    expect((await as.vendorAdminV1.call("GET", `/files/${fileOfB}`)).status).toBe(200);
    // Outside the vendor stays invisible to the vendor admin too.
    expect((await as.vendorAdminV1.call("GET", `/files/${fileOfV2}`)).status).toBe(404);
  });

  it("a driver login with no driver record sees no file", async () => {
    expect((await as.driverUnlinked.call("GET", `/files/${fileOfB}`)).status).toBe(404);
  });

  it("a driver cannot attach a file to another driver or to the vendor", async () => {
    const up = (who: Client, ownerType: string, ownerId: string) => who.call("POST", "/files/uploads", { ownerType, ownerId, fileName: "x.jpg", contentType: "image/jpeg", sizeBytes: 10 });
    expect((await up(as.driverA, "driver", world.drivers.b)).status).toBe(404);
    expect((await up(as.driverA, "vendor", world.v1)).status).toBe(404);
    expect([200, 201]).toContain((await up(as.driverA, "driver", world.drivers.a)).status);
  });

  it("drivers cannot download the office sheets; the vendor admin can", async () => {
    for (const sheet of ["booking", "indent", "advances"]) {
      expect((await as.driverA.call("GET", `/exports/${sheet}?${range}`)).status, sheet).toBe(403);
    }
    expect((await as.vendorAdminV1.call("GET", `/exports/booking?${range}`)).status).toBe(200);
  });

  it("drivers cannot read the rate card, lane costs or places", async () => {
    for (const path of ["/rates", "/rates/check", "/trips/places", "/trips/lane-costs"]) {
      expect((await as.driverA.call("GET", path)).status, path).toBe(403);
    }
    expect((await as.vendorAdminV1.call("GET", "/rates")).status).toBe(200);
  });

  it("trip search finds only the driver's own trips", async () => {
    const theirs = await as.driverA.call("GET", `/search?q=${tripB.code}`);
    expect(theirs.status).toBe(200);
    expect(theirs.data.filter((r: any) => r.type === "trip")).toEqual([]);
    const own = await as.driverB.call("GET", `/search?q=${tripB.code}`);
    expect(own.data.map((r: any) => r.id)).toContain(tripB.id);
    expect((await as.driverUnlinked.call("GET", "/search?q=TR-")).data).toEqual([]);
    expect((await as.vendorAdminV1.call("GET", `/search?q=${tripB.code}`)).data.map((r: any) => r.id)).toContain(tripB.id);
  });
});

describe("B1.2 drivers have no finance permission", () => {
  it("refuses every finance write to a driver", async () => {
    const id = uuidv7();
    const calls: [string, string][] = [
      ["POST", "/finance/entries"],
      ["PATCH", `/finance/entries/${id}`],
      ["POST", `/finance/entries/${id}/submit`],
      ["POST", "/finance/bills"],
    ];
    for (const [method, path] of calls) expect((await as.driverA.call(method, path, {})).status, path).toBe(403);
  });
});

describe("B1.3 editing a finance entry runs the create checks", () => {
  let entry: any;
  let categories: any[];
  let otherVendorTrip: string;

  beforeAll(async () => {
    const listed = await as.financeA.call("GET", "/finance/categories");
    expect(listed.status, JSON.stringify(listed.data)).toBe(200);
    categories = listed.data;
    const expense = categories.find((c) => c.kind === "expense" && c.status === "active");
    const res = await as.financeA.call("POST", "/finance/entries", { kind: "expense", categoryId: expense.id, vendorId: world.v1, entryDate: new Date().toISOString().slice(0, 10), amount: "500.00", tripId: tripB.id });
    expect(res.status).toBe(201);
    entry = res.data;
    const { doc } = await import("@/server/seed/db");
    const t = doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v2, code: "TR-V2-0001", status: "in_transit" });
    await (await world.db()).collection("trips").insertOne(t as never);
    otherVendorTrip = t._id as string;
  });

  const patch = async (body: Record<string, unknown>) => {
    const current = (await as.financeA.call("GET", `/finance/entries/${entry.id}`)).data;
    return as.financeA.call("PATCH", `/finance/entries/${entry.id}`, { ...body, version: current.version });
  };

  it("refuses another vendor's trip", async () => {
    expect((await patch({ tripId: otherVendorTrip })).status).toBe(422);
  });

  it("refuses a category of the other kind", async () => {
    const income = categories.find((c) => c.kind === "income");
    expect((await patch({ categoryId: income.id })).status).toBe(422);
  });

  it("refuses an inactive category", async () => {
    const db = await world.db();
    const expense = categories.filter((c) => c.kind === "expense")[1];
    await db.collection("finance_categories").updateOne({ _id: expense.id }, { $set: { status: "inactive" } });
    expect((await patch({ categoryId: expense.id })).status).toBe(422);
  });

  it("refuses a vendor change that leaves the trip behind", async () => {
    expect((await patch({ vendorId: world.v2 })).status).toBe(422);
  });

  it("allows unlinking and a valid change", async () => {
    const res = await patch({ tripId: null, amount: "650.00" });
    expect(res.status).toBe(200);
    expect(res.data.amount).toBe("650.00");
  });
});

describe("B1.4 invitations", () => {
  it("another organization cannot take over an invited admin (S1)", async () => {
    const c = world.users.invitedC;
    const add = await as.adminB.call("POST", "/users", { name: "Someone Typed", email: c.email, roleKey: "operations_manager", scopeType: "tenant", vendorIds: [] });
    expect(add.status).toBe(201);
    // Nothing of the real account comes back.
    expect(add.data.name).toBe("Someone Typed");
    expect(add.data.status).toBe("invited");
    expect(JSON.stringify(add.data)).not.toContain("invitedC");
    // No set-password link for an account another organization holds.
    const link = await as.adminB.call("POST", `/users/${add.data.membershipId}/invite-link`);
    expect(link.status).toBe(403);
    const db = await world.db();
    expect((await db.collection("memberships").findOne({ _id: c.membershipId as never }))?.status).toBe("invited");
  });

  it("a vendor admin cannot mint a link for a higher role (S2)", async () => {
    const invited = await as.adminA.call("POST", "/users", { name: "New Ops", email: "new.ops@example.test", roleKey: "operations_manager", scopeType: "vendor", vendorIds: [world.v1] });
    expect(invited.status).toBe(201);
    expect((await as.vendorAdminV1.call("POST", `/users/${invited.data.membershipId}/invite-link`)).status).toBe(403);
    expect((await as.vendorAdminV1.call("POST", `/users/${invited.data.membershipId}/resend-invite`)).status).toBe(403);
    expect((await as.adminA.call("POST", `/users/${invited.data.membershipId}/invite-link`)).status).toBe(201);
  });

  it("a link opens only its own invitation; the other organization's stays pending", async () => {
    const email = "two.orgs@example.test";
    const a = await as.adminA.call("POST", "/users", { name: "Two Orgs", email, roleKey: "viewer", scopeType: "tenant", vendorIds: [] });
    const link = await as.adminA.call("POST", `/users/${a.data.membershipId}/invite-link`);
    expect(link.status).toBe(201);
    const b = await as.adminB.call("POST", "/users", { name: "Typed By B", email, roleKey: "viewer", scopeType: "tenant", vendorIds: [] });
    expect(b.data.status).toBe("invited");
    const token = new URL(link.data.url).searchParams.get("token");
    expect((await request(null, "POST", "/auth/password/reset", { token, newPassword: "Another-pass-777!" })).status).toBeLessThan(300);
    const db = await world.db();
    expect((await db.collection("memberships").findOne({ _id: a.data.membershipId }))?.status).toBe("active");
    expect((await db.collection("memberships").findOne({ _id: b.data.membershipId }))?.status).toBe("invited");
    const me = await signIn(email, "Another-pass-777!");
    expect((await me.call("GET", "/auth/me")).status).toBe(200);
  });

  it("re-inviting a member of this organization is a conflict", async () => {
    const res = await as.adminA.call("POST", "/users", { name: "Again", email: world.users.opsA.email, roleKey: "viewer", scopeType: "tenant", vendorIds: [] });
    expect(res.status).toBe(409);
  });

  it("an email and phone of two people do not reveal who owns which", async () => {
    const db = await world.db();
    await db.collection("users").updateOne({ _id: world.users.adminB.id as never }, { $set: { phone: "+919999900001" } });
    const res = await as.adminA.call("POST", "/users", { name: "Mixed", email: "mixed.new@example.test", phone: "+919999900001", roleKey: "viewer", scopeType: "tenant", vendorIds: [] });
    expect(res.status).toBe(201);
    expect(JSON.stringify(res.data)).not.toContain("adminB");
  });
});

describe("B1.5 rate card writes", () => {
  const rate = { origin: "Chennai", destination: "Guntur", effectiveFrom: "2026-11-01", freight: 42000 };
  it("refuses a vendor-scoped operations manager and allows a tenant-wide one", async () => {
    expect((await as.opsV1.call("POST", "/rates", rate)).status).toBe(403);
    expect((await as.opsA.call("POST", "/rates", rate)).status).toBe(201);
  });
});

describe("B1.6 live alert stream", () => {
  /** Opens the stream as `who`, publishes the envelopes, and returns the event types received. */
  const receive = async (who: Client, publish: () => Promise<void>) => {
    const { dispatch } = await import("@/server/core/router");
    const abort = new AbortController();
    const res = await dispatch(
      new Request("http://localhost/api/v1/notifications/stream", { headers: { authorization: `Bearer ${who.token}` }, signal: abort.signal }),
      ["notifications", "stream"],
    );
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await publish();
    let text = "";
    const until = Date.now() + 400;
    while (Date.now() < until) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 100))]);
      if (chunk && "value" in chunk && chunk.value) text += new TextDecoder().decode(chunk.value);
    }
    abort.abort();
    return [...text.matchAll(/^event: (\w+)/gm)].map((m) => m[1]);
  };

  it("sends a vendor alert to an alert reader but not to a driver, who still gets their own notification", async () => {
    const { liveBus } = await import("@/server/modules/tracking/live-bus.service");
    const publish = async () => {
      await liveBus.publish({ tenantId: world.tenantA, vendorId: world.v1, message: { type: "alert", alert: { id: uuidv7() } } as never }, "live");
      await liveBus.publish({ tenantId: world.tenantA, vendorId: world.v1, userId: world.users.driverA.id, message: { type: "notification", notification: { id: uuidv7() } } as never }, "live");
    };
    expect(await receive(as.driverA, publish)).toEqual(["notification"]);
    expect(await receive(as.vendorAdminV1, publish)).toEqual(["alert"]);
  });
});
