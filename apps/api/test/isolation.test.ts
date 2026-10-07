import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { AuthModule } from "../src/modules/auth/auth.module";
import { API, bearer, createTestApp, createUser, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

describe("tenant isolation through the API", () => {
  let t: TestApp;
  let adminA: Session;
  let adminB: Session;
  beforeAll(async () => {
    t = await createTestApp();
    adminA = await login(t, seededEmail("a", "admin"));
    adminB = await login(t, seededEmail("b", "admin"));
  });
  afterAll(() => t.close());

  it("lists only the caller's tenant vendors", async () => {
    const res = await t.http().get(`${API}/vendors`).set(bearer(adminB));
    expect(res.status).toBe(200);
    const ids = res.body.items.map((v: { id: string }) => v.id).sort();
    expect(ids).toEqual(Object.values(seeds().b.vendorIds).sort());
  });

  it("returns 404 (not 403) for another tenant's vendor, so ids cannot be probed", async () => {
    const res = await t.http().get(`${API}/vendors/${seeds().a.vendorIds.MRF}`).set(bearer(adminB));
    expect(res.status).toBe(404);
  });

  it("cannot read or modify another tenant's users", async () => {
    const usersA = await t.http().get(`${API}/users?limit=200`).set(bearer(adminA));
    const target = usersA.body.items[0];
    const usersB = await t.http().get(`${API}/users?limit=200`).set(bearer(adminB));
    const idsB = new Set(usersB.body.items.map((u: { membershipId: string }) => u.membershipId));
    expect(idsB.has(target.membershipId)).toBe(false);

    expect((await t.http().get(`${API}/users/${target.membershipId}`).set(bearer(adminB))).status).toBe(404);
    const patch = await t
      .http()
      .patch(`${API}/users/${target.membershipId}`)
      .set(bearer(adminB))
      .send({ status: "disabled", version: target.version });
    expect(patch.status).toBe(404);
  });

  it("cannot grant access to another tenant's vendor", async () => {
    const res = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(adminB))
      .send({ name: "Cross Tenant", email: "cross@b.test", roleKey: "vendor_operator", scopeType: "vendor", vendorIds: [seeds().a.vendorIds.MRF] });
    expect(res.status).toBe(422);
  });

  it("keeps audit trails separate", async () => {
    const marker = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(adminA))
      .send({ name: "Audit Marker", email: `marker-${Date.now()}@a.test`, roleKey: "viewer", scopeType: "tenant" });
    expect(marker.status).toBe(201);
    const inB = await t.http().get(`${API}/audit-logs?entityId=${marker.body.membershipId}`).set(bearer(adminB));
    expect(inB.status).toBe(200);
    expect(inB.body.items).toHaveLength(0);
    const inA = await t.http().get(`${API}/audit-logs?entityId=${marker.body.membershipId}`).set(bearer(adminA));
    expect(inA.body.items.length).toBeGreaterThan(0);
  });
});

describe("vendor scope", () => {
  let t: TestApp;
  let mrfAdmin: Session;
  beforeAll(async () => {
    t = await createTestApp();
    mrfAdmin = await login(t, seededEmail("a", "mrf.admin"));
  });
  afterAll(() => t.close());

  it("sees only its own vendor", async () => {
    const res = await t.http().get(`${API}/vendors`).set(bearer(mrfAdmin));
    expect(res.body.items.map((v: { code: string }) => v.code)).toEqual(["MRF"]);
    expect((await t.http().get(`${API}/vendors/${seeds().a.vendorIds.MILK}`).set(bearer(mrfAdmin))).status).toBe(404);
  });

  it("sees only users of its own vendor", async () => {
    const res = await t.http().get(`${API}/users?limit=200`).set(bearer(mrfAdmin));
    expect(res.status).toBe(200);
    for (const u of res.body.items) {
      expect(u.scopeType).not.toBe("tenant");
      expect(u.vendors.map((v: { id: string }) => v.id)).toContain(seeds().a.vendorIds.MRF);
    }
    const emails = res.body.items.map((u: { email: string | null }) => u.email);
    expect(emails).not.toContain(seededEmail("a", "milk.admin"));
    expect(emails).not.toContain(seededEmail("a", "admin"));
  });

  it("cannot escalate: no tenant-wide roles, no other vendors", async () => {
    const tenantWide = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(mrfAdmin))
      .send({ name: "Escalation", email: "esc1@a.test", roleKey: "tenant_admin", scopeType: "tenant" });
    expect(tenantWide.status).toBe(403);

    const otherVendor = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(mrfAdmin))
      .send({ name: "Escalation", email: "esc2@a.test", roleKey: "vendor_operator", scopeType: "vendor", vendorIds: [seeds().a.vendorIds.MILK] });
    expect(otherVendor.status).toBe(403);

    const allowed = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(mrfAdmin))
      .send({ name: "MRF Operator", email: `mrf-op-${Date.now()}@a.test`, roleKey: "vendor_operator", scopeType: "vendor", vendorIds: [seeds().a.vendorIds.MRF] });
    expect(allowed.status).toBe(201);
    expect(allowed.body.status).toBe("invited");
  });
});

describe("permission matrix", () => {
  let t: TestApp;
  const sessions: Record<string, Session> = {};
  const roles = ["tenant_admin", "operations_manager", "fleet_manager", "finance_manager", "viewer", "vendor_admin", "vendor_operator", "driver"] as const;

  beforeAll(async () => {
    t = await createTestApp();
    const a = seeds().a;
    for (const role of roles) {
      const scope = role === "driver" ? "self" : role.startsWith("vendor") ? "vendor" : "tenant";
      const { email } = await createUser(t.owner, {
        tenantId: a.tenantId,
        roleKey: role,
        scope,
        vendorIds: scope === "tenant" ? [] : [a.vendorIds.MRF!],
        email: `matrix-${role}-${Date.now()}@a.test`,
      });
      sessions[role] = await login(t, email!);
    }
  });
  afterAll(() => t.close());

  // Expected status per role; allowed POSTs with an empty body reach validation (422).
  const cases: { method: "get" | "post"; path: string; allowed: readonly (typeof roles)[number][]; okStatus?: number }[] = [
    { method: "get", path: "/users", allowed: ["tenant_admin", "operations_manager", "vendor_admin"] },
    { method: "post", path: "/users", allowed: ["tenant_admin", "vendor_admin"], okStatus: 422 },
    { method: "get", path: "/roles", allowed: ["tenant_admin", "vendor_admin"] },
    { method: "get", path: "/audit-logs", allowed: ["tenant_admin", "finance_manager"] },
    { method: "get", path: "/vendors", allowed: ["tenant_admin", "operations_manager", "fleet_manager", "finance_manager", "viewer", "vendor_admin", "vendor_operator"] },
    { method: "post", path: "/files/uploads", allowed: ["tenant_admin", "operations_manager", "fleet_manager", "finance_manager", "vendor_admin", "vendor_operator", "driver"], okStatus: 422 },
    { method: "post", path: "/platform/tenants", allowed: [] },
    { method: "get", path: "/platform/tenants", allowed: [] },
  ];

  for (const c of cases) {
    for (const role of roles) {
      const expected = c.allowed.includes(role) ? (c.okStatus ?? 200) : 403;
      it(`${c.method.toUpperCase()} ${c.path} as ${role} → ${expected}`, async () => {
        const res = await t.http()[c.method](`${API}${c.path}`).set(bearer(sessions[role]!)).send(c.method === "post" ? {} : undefined);
        expect(res.status).toBe(expected);
      });
    }
  }

  it("lets a platform admin manage tenants but not read tenant data", async () => {
    const platform = await login(t, seededEmail("a", "platform"));
    expect((await t.http().get(`${API}/platform/tenants`).set(bearer(platform))).status).toBe(200);
    expect((await t.http().get(`${API}/vendors`).set(bearer(platform))).status).toBe(403);
    expect((await t.http().get(`${API}/users`).set(bearer(platform))).status).toBe(403);
  });
});

describe("route authorization metadata", () => {
  it("declares Public, Authenticated, PlatformOnly or RequirePermissions on every route", () => {
    const controllers = [
      ...(Reflect.getMetadata("controllers", AppModule) as (new (...args: never[]) => unknown)[]),
      ...(Reflect.getMetadata("controllers", AuthModule) as (new (...args: never[]) => unknown)[]),
    ];
    const keys = ["vms:public", "vms:authenticated", "vms:platform", "vms:permissions"];
    const unprotected: string[] = [];
    let routes = 0;
    for (const controller of controllers) {
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = (controller.prototype as Record<string, unknown>)[name];
        if (typeof handler !== "function" || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        routes++;
        const declared = keys.some((k) => Reflect.getMetadata(k, handler) !== undefined || Reflect.getMetadata(k, controller) !== undefined);
        if (!declared) unprotected.push(`${controller.name}.${name}`);
      }
    }
    expect(routes).toBeGreaterThan(20);
    expect(unprotected).toEqual([]);
  });
});
