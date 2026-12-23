import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, signIn, signInAll, type Client, type Who, type World } from "./world";

// Login features: Admin ticks what each login gets; ticks only take away from the role
// (docs/specs/feat-login-features.md).

interface UserV {
  membershipId: string;
  version: number;
  role: { key: string };
  features: string[] | null;
}
interface ProblemV {
  detail?: string;
  errors?: { path: string; message: string }[];
}

let world: World;
let as: Record<Who, Client>;
let customerId = "";

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const made = await as.adminA.call<{ id: string }>("POST", "/customers", { code: "MRF", name: "MRF" });
  expect(made.status, JSON.stringify(made.data)).toBe(201);
  customerId = made.data.id;
});

const user = async (who: Who) => (await as.adminA.call<UserV>("GET", `/users/${world.users[who].membershipId}`)).data;

async function patch(who: Who, body: Record<string, unknown>) {
  const { version } = await user(who);
  return as.adminA.call<UserV & ProblemV>("PATCH", `/users/${world.users[who].membershipId}`, { version, ...body });
}

/** 422 (the empty body is invalid) means the permission check let the call through. */
const inspect = async (by: Client) => (await by.call("POST", "/imports/inspect", {})).status;

describe("login features", () => {
  it("takes away what is not ticked, at once, and gives it back when cleared", async () => {
    expect((await user("opsA")).features).toBeNull();
    expect((await as.opsA.call("GET", "/advances")).status).toBe(200);
    expect(await inspect(as.opsA)).not.toBe(403);

    const narrowed = await patch("opsA", { features: ["trips", "trip_steps"] });
    expect(narrowed.status, JSON.stringify(narrowed.data)).toBe(200);
    expect(narrowed.data.features).toEqual(["trips", "trip_steps"]);
    expect((await as.opsA.call("GET", "/advances")).status).toBe(403);
    expect((await as.opsA.call("GET", "/trips")).status).toBe(200);
    expect(await inspect(as.opsA)).toBe(403);
    const list = await as.adminA.call<{ items: UserV[] }>("GET", "/users?limit=100");
    expect(list.data.items.find((u) => u.membershipId === world.users.opsA.membershipId)?.features).toEqual(["trips", "trip_steps"]);
    const db = await world.db();
    const audit = await db.collection("audit_logs").findOne({ action: "membership.updated", entityId: world.users.opsA.membershipId as never });
    expect(audit).toMatchObject({ before: { features: null }, after: { features: ["trips", "trip_steps"] } });

    // A change that does not name features leaves them alone.
    expect((await patch("opsA", { status: "active" })).data.features).toEqual(["trips", "trip_steps"]);

    const cleared = await patch("opsA", { features: null });
    expect(cleared.status, JSON.stringify(cleared.data)).toBe(200);
    expect(cleared.data.features).toBeNull();
    expect((await as.opsA.call("GET", "/advances")).status).toBe(200);
  });

  it("narrows a Trip Desk login from the start and never lets a tick add to its role", async () => {
    const made = await as.adminA.call<UserV>("POST", "/users", { name: "Desk One", email: "desk.one@example.test", roleKey: "trip_desk", scopeType: "desk", customerIds: [customerId], features: ["trips", "finance"] });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    // Finance is not something a Trip Desk has, so it is not kept.
    expect(made.data.features).toEqual(["trips"]);
    const link = await as.adminA.call<{ url: string }>("POST", `/users/${made.data.membershipId}/invite-link`);
    expect(link.status, JSON.stringify(link.data)).toBeLessThan(300);
    const { request } = await import("./world");
    const token = new URL(link.data.url).searchParams.get("token");
    const set = await request(null, "POST", "/auth/password/reset", { token, newPassword: "Desk-pass-12345!" });
    expect(set.status, JSON.stringify(set.data)).toBeLessThan(300);
    const desk = await signIn("desk.one@example.test", "Desk-pass-12345!");
    expect((await desk.call("GET", "/trips")).status).toBe(200);
    expect(await inspect(desk)).toBe(403);
    expect((await desk.call("GET", "/files")).status).toBe(403);
  });

  it("refuses ticks on an Admin login and a login with nothing ticked", async () => {
    const admin = { name: "Second Admin", email: "second.admin@example.test", roleKey: "tenant_admin", scopeType: "tenant" };
    const a = await as.adminA.call<ProblemV>("POST", "/users", { ...admin, features: ["trips"] });
    expect(a.status, JSON.stringify(a.data)).toBe(400);
    expect(a.data.detail).toBe("Admin logins always have every feature");

    const promoted = await patch("viewerA", { roleKey: "tenant_admin", scopeType: "tenant", features: ["trips"] });
    expect(promoted.status).toBe(400);

    const ops = { name: "Nothing Ticked", email: "nothing@example.test", roleKey: "operations_manager", scopeType: "tenant" };
    // Nothing ticked, or only something the role does not have.
    for (const features of [[], ["finance"]]) {
      const r = await as.adminA.call<ProblemV>("POST", "/users", { ...ops, roleKey: "viewer", features });
      expect(r.status, JSON.stringify(r.data)).toBe(400);
      expect(r.data.errors).toEqual([{ path: "features", message: "Tick at least one feature" }]);
    }
    expect((await patch("opsA", { features: [] })).status).toBe(400);
    expect((await as.adminA.call("POST", "/users", { ...ops, features: ["everything"] })).status).toBe(422);
    expect((await user("opsA")).features).toBeNull();
  });

  it("clears the ticks when a login becomes Admin", async () => {
    expect((await patch("financeA", { features: ["finance"] })).status).toBe(200);
    const promoted = await patch("financeA", { roleKey: "tenant_admin", scopeType: "tenant" });
    expect(promoted.status, JSON.stringify(promoted.data)).toBe(200);
    expect(promoted.data.features).toBeNull();
  });

  it("does not let an Operations Head with reduced ticks give a Trip Desk what was taken from them", async () => {
    const head = await patch("opsA", { roleKey: "department_admin", scopeType: "tenant", features: ["trips", "files", "admin"] });
    expect(head.status, JSON.stringify(head.data)).toBe(200);
    const desk = (email: string, features: string[] | null) =>
      as.opsA.call<UserV & ProblemV>("POST", "/users", { name: "Desk Two", email, roleKey: "trip_desk", scopeType: "desk", customerIds: [customerId], features });

    for (const features of [null, ["trips", "trip_steps"]]) {
      const r = await desk("desk.two@example.test", features);
      expect(r.status, JSON.stringify(r.data)).toBe(400);
      expect(r.data.detail).toMatch(/^Your own login does not have: .*Trip steps/);
    }
    const made = await desk("desk.two@example.test", ["trips", "files"]);
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const widen = await as.opsA.call<ProblemV>("PATCH", `/users/${made.data.membershipId}`, { version: made.data.version, features: null });
    expect(widen.status).toBe(400);

    // With the whole role back, a full Trip Desk login is allowed again.
    expect((await patch("opsA", { features: null })).status).toBe(200);
    expect((await desk("desk.three@example.test", null)).status).toBe(201);
  });
});
