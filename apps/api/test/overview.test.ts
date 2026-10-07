import { applyRlsContext, createDb, createPool } from "@vms/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, createUser, login, seededEmail, seeds, type TestApp } from "./helpers";

describe("dashboard overview", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it("returns live counts for an admin", async () => {
    const admin = await login(t, seededEmail("a", "admin"));
    const res = await t.http().get(`${API}/overview`).set(bearer(admin));
    expect(res.status).toBe(200);
    expect(res.body.vendors).toEqual({ active: 4, total: 4 });
    expect(res.body.users.active).toBeGreaterThanOrEqual(9);
    expect(res.body.security.signInsLast24h).toBeGreaterThanOrEqual(1);
  });

  it("hides blocks the caller may not see", async () => {
    const viewer = await login(t, seededEmail("a", "viewer"));
    const res = await t.http().get(`${API}/overview`).set(bearer(viewer));
    expect(res.status).toBe(200);
    expect(res.body.vendors).not.toBeNull();
    expect(res.body.users).toBeNull();
    expect(res.body.security).toBeNull();
  });

  it("counts failed sign-ins of the tenant's own members only", async () => {
    const { email } = await createUser(t.owner, { tenantId: seeds().b.tenantId, roleKey: "viewer" });
    await t.http().post(`${API}/auth/login`).send({ email, password: "definitely-wrong-1" });
    const adminB = await login(t, seededEmail("b", "admin"));
    const b = await t.http().get(`${API}/overview`).set(bearer(adminB));
    expect(b.body.security.failedSignInsLast24h).toBeGreaterThanOrEqual(1);

    // The helper function refuses to answer for a tenant other than the caller's.
    const pool = createPool({ connectionString: process.env.DATABASE_URL!, max: 1 });
    const db = createDb(pool);
    const leaked = await db.transaction(async (tx) => {
      await applyRlsContext(tx, { tenantId: seeds().a.tenantId, userId: null, scope: "tenant", vendorIds: [] });
      return tx.execute(sql`select * from audit_failed_logins_for_tenant(${seeds().b.tenantId}::uuid, now() - interval '1 day')`);
    });
    await pool.end();
    expect(leaked.rows).toHaveLength(0);
  });

  it("returns daily activity by category in the tenant time zone", async () => {
    const admin = await login(t, seededEmail("a", "admin"));
    const res = await t.http().get(`${API}/audit-logs/activity?days=7`).set(bearer(admin));
    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe("Asia/Kolkata");
    expect(res.body.days).toHaveLength(7);
    const today = res.body.days.at(-1);
    expect(today.security).toBeGreaterThanOrEqual(1);
    expect(Object.keys(today).sort()).toEqual(["access", "date", "files", "other", "security"]);

    const viewer = await login(t, seededEmail("a", "viewer"));
    expect((await t.http().get(`${API}/audit-logs/activity`).set(bearer(viewer))).status).toBe(403);
  });
});
