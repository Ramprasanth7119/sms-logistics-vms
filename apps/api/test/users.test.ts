import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, createUser, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

describe("user and access management", () => {
  let t: TestApp;
  let admin: Session;
  beforeAll(async () => {
    t = await createTestApp();
    admin = await login(t, seededEmail("a", "admin"));
  });
  afterAll(() => t.close());

  it("invites a new user, who activates the account from the email link", async () => {
    const email = `invitee-${Date.now()}@a.test`;
    const res = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(admin))
      .send({ name: "Invited Person", email, roleKey: "fleet_manager", scopeType: "tenant" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "invited", role: { key: "fleet_manager" }, scopeType: "tenant" });

    const message = t.mail.sent.find((m) => m.to === email)!;
    expect(message.subject).toMatch(/invited to Tenant A/);
    const token = decodeURIComponent(message.text.match(/token=([^\s]+)/)![1]!);
    expect((await t.http().post(`${API}/auth/password/reset`).send({ token, newPassword: "Fleet-Manager-Pass-1" })).status).toBe(204);

    const s = await login(t, email, "Fleet-Manager-Pass-1");
    expect(s.me.permissions).toContain("vehicle.create");
    const after = await t.http().get(`${API}/users/${res.body.membershipId}`).set(bearer(admin));
    expect(after.body.status).toBe("active");
  });

  it("adds phone-only drivers as active (they sign in with OTP)", async () => {
    const res = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(admin))
      .send({ name: "New Driver", phone: "+919810077001", roleKey: "driver", scopeType: "self", vendorIds: [seeds().a.vendorIds.APOLLO] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "active", scopeType: "self", vendors: [{ name: "Apollo" }] });
  });

  it("rejects invalid role/scope combinations", async () => {
    const vendorRoleTenantScope = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(admin))
      .send({ name: "Bad Scope", email: "badscope@a.test", roleKey: "vendor_admin", scopeType: "tenant" });
    expect(vendorRoleTenantScope.status).toBe(422);

    const missingVendors = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(admin))
      .send({ name: "No Vendor", email: "novendor@a.test", roleKey: "vendor_operator", scopeType: "vendor", vendorIds: [] });
    expect(missingVendors.status).toBe(422);
  });

  it("refuses duplicate access for the same person", async () => {
    const res = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(admin))
      .send({ name: "Dup", email: seededEmail("a", "viewer"), roleKey: "viewer", scopeType: "tenant" });
    expect(res.status).toBe(409);
  });

  it("changes a role with optimistic concurrency and applies it immediately", async () => {
    const { email, membershipId } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
    const target = await login(t, email!);
    expect((await t.http().get(`${API}/users`).set(bearer(target))).status).toBe(403);

    const current = await t.http().get(`${API}/users/${membershipId}`).set(bearer(admin));
    const updated = await t
      .http()
      .patch(`${API}/users/${membershipId}`)
      .set(bearer(admin))
      .send({ roleKey: "operations_manager", version: current.body.version });
    expect(updated.status).toBe(200);
    expect(updated.body.version).toBe(current.body.version + 1);

    // Same access token, new permissions — no re-login required.
    expect((await t.http().get(`${API}/users`).set(bearer(target))).status).toBe(200);

    const stale = await t
      .http()
      .patch(`${API}/users/${membershipId}`)
      .set(bearer(admin))
      .send({ roleKey: "viewer", version: current.body.version });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("version_conflict");
  });

  it("disabling a membership blocks that user at once", async () => {
    const { email, membershipId } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
    const target = await login(t, email!);
    const current = await t.http().get(`${API}/users/${membershipId}`).set(bearer(admin));
    await t.http().patch(`${API}/users/${membershipId}`).set(bearer(admin)).send({ status: "disabled", version: current.body.version });
    expect((await t.http().get(`${API}/vendors`).set(bearer(target))).status).toBe(401);
  });

  it("prevents changing your own access", async () => {
    const self = await t.http().patch(`${API}/users/${admin.me.membership!.id}`).set(bearer(admin)).send({ status: "disabled", version: 1 });
    expect(self.status).toBe(403);
  });

  it("replays the stored response for a repeated Idempotency-Key", async () => {
    const key = `create-user-${Date.now()}`;
    const body = { name: "Idem Potent", email: `idem-${Date.now()}@a.test`, roleKey: "viewer", scopeType: "tenant" };
    const first = await t.http().post(`${API}/users`).set(bearer(admin)).set("Idempotency-Key", key).send(body);
    const second = await t.http().post(`${API}/users`).set(bearer(admin)).set("Idempotency-Key", key).send(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body.membershipId).toBe(first.body.membershipId);

    const different = await t.http().post(`${API}/users`).set(bearer(admin)).set("Idempotency-Key", key).send({ ...body, name: "Other" });
    expect(different.status).toBe(409);
    expect(different.body.code).toBe("idempotency_conflict");
  });

  it("lists roles with what the caller may assign", async () => {
    const vendorAdmin = await login(t, seededEmail("a", "mrf.admin"));
    const res = await t.http().get(`${API}/roles`).set(bearer(vendorAdmin));
    const assignable = res.body.filter((r: { assignable: boolean }) => r.assignable).map((r: { key: string }) => r.key);
    expect(assignable).toEqual(expect.arrayContaining(["vendor_operator", "driver"]));
    expect(assignable).not.toContain("tenant_admin");
    expect(assignable).not.toContain("finance_manager");
  });
});
