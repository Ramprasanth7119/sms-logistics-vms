import { memberships, roles, users } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, createUser, extractCookie, login, seededEmail, seeds, TEST_PASSWORD, type TestApp } from "./helpers";

const CSRF = { "X-Requested-With": "vms" };

describe("authentication", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  describe("password sign-in", () => {
    it("signs in, sets an httpOnly refresh cookie and returns the profile", async () => {
      const res = await t.http().post(`${API}/auth/login`).send({ email: seededEmail("a", "admin"), password: TEST_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ok");
      expect(res.body.accessToken).toMatch(/^ey/);
      expect(res.body.refreshToken).toBeUndefined();
      const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("vms_rt="))!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
      expect(res.body.me.tenant.id).toBe(seeds().a.tenantId);
      expect(res.body.me.membership.roleKey).toBe("tenant_admin");
      expect(res.body.me.permissions).toContain("user.manage");
    });

    it("accepts the email case-insensitively", async () => {
      const res = await t.http().post(`${API}/auth/login`).send({ email: seededEmail("a", "ops").toUpperCase(), password: TEST_PASSWORD });
      expect(res.status).toBe(200);
    });

    it("rejects a wrong password and an unknown account with the same error", async () => {
      const wrong = await t.http().post(`${API}/auth/login`).send({ email: seededEmail("a", "viewer"), password: "nope-nope-nope" });
      const unknown = await t.http().post(`${API}/auth/login`).send({ email: "nobody@a.test", password: "nope-nope-nope" });
      for (const res of [wrong, unknown]) {
        expect(res.status).toBe(401);
        expect(res.headers["content-type"]).toMatch(/application\/problem\+json/);
        expect(res.body.code).toBe("invalid_credentials");
      }
    });

    it("locks the account after 5 failed attempts, even for the right password", async () => {
      const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
      for (let i = 0; i < 5; i++) {
        await t.http().post(`${API}/auth/login`).send({ email, password: "wrong-password-x" });
      }
      const res = await t.http().post(`${API}/auth/login`).send({ email, password: TEST_PASSWORD });
      expect(res.status).toBe(423);
      expect(res.body.code).toBe("account_locked");
      expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    });

    it("refuses disabled accounts", async () => {
      const { email, userId } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
      await t.owner.update(users).set({ status: "disabled" }).where(eq(users.id, userId));
      const res = await t.http().post(`${API}/auth/login`).send({ email, password: TEST_PASSWORD });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("account_disabled");
    });

    it("validates the request body", async () => {
      const res = await t.http().post(`${API}/auth/login`).send({ email: "not-an-email" });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("validation_failed");
      expect(res.body.errors.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(["email", "password"]));
    });
  });

  describe("access tokens", () => {
    it("rejects requests without or with a forged token", async () => {
      expect((await t.http().get(`${API}/auth/me`)).status).toBe(401);
      const forged = await t.http().get(`${API}/auth/me`).set(bearer("eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0."));
      expect(forged.status).toBe(401);
      expect(forged.body.code).toBe("unauthenticated");
    });

    it("returns the current user", async () => {
      const s = await login(t, seededEmail("a", "fleet"));
      const res = await t.http().get(`${API}/auth/me`).set(bearer(s));
      expect(res.status).toBe(200);
      expect(res.body.membership.roleKey).toBe("fleet_manager");
      expect(res.body.permissions).toContain("vehicle.create");
      expect(res.body.permissions).not.toContain("user.manage");
    });
  });

  describe("refresh tokens", () => {
    const refresh = (cookie: string) => t.http().post(`${API}/auth/refresh`).set("Cookie", cookie).set(CSRF).send({});

    it("rotates the refresh token and revokes the session when a used token is replayed", async () => {
      const s = await login(t, seededEmail("a", "finance"));
      const first = await refresh(s.refreshCookie!);
      expect(first.status).toBe(200);
      const r1 = extractCookie(first.headers["set-cookie"])!;
      expect(r1).not.toBe(s.refreshCookie);
      const second = await refresh(r1);
      expect(second.status).toBe(200);
      const r2 = extractCookie(second.headers["set-cookie"])!;

      // The original token was consumed and its successor has been used: this is a stolen copy.
      const replay = await refresh(s.refreshCookie!);
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe("session_revoked");
      // The whole session ends: the latest refresh token and the access token stop working too.
      expect((await refresh(r2)).status).toBe(401);
      expect((await t.http().get(`${API}/auth/me`).set(bearer(second.body.accessToken))).status).toBe(401);
    });

    it("tolerates a quick retry when the client lost the refresh response", async () => {
      const s = await login(t, seededEmail("a", "ops"));
      const lost = await refresh(s.refreshCookie!); // response never reached the browser
      expect(lost.status).toBe(200);
      const lostToken = extractCookie(lost.headers["set-cookie"])!;

      const retry = await refresh(s.refreshCookie!);
      expect(retry.status).toBe(200);
      const fresh = extractCookie(retry.headers["set-cookie"])!;
      expect((await refresh(fresh)).status).toBe(200);
      // The successor that was never delivered is dead; presenting it now means it leaked.
      expect((await refresh(lostToken)).status).toBe(401);
    });

    it("requires the CSRF header and an allowed origin for cookie refresh", async () => {
      const s = await login(t, seededEmail("a", "viewer"));
      const noHeader = await t.http().post(`${API}/auth/refresh`).set("Cookie", s.refreshCookie!).send({});
      expect(noHeader.status).toBe(403);
      const badOrigin = await t
        .http()
        .post(`${API}/auth/refresh`)
        .set("Cookie", s.refreshCookie!)
        .set(CSRF)
        .set("Origin", "https://evil.example")
        .send({});
      expect(badOrigin.status).toBe(403);
    });

    it("returns the refresh token in the body for mobile clients", async () => {
      const res = await t
        .http()
        .post(`${API}/auth/login`)
        .set("X-Client-Type", "mobile")
        .send({ email: seededEmail("a", "ops"), password: TEST_PASSWORD });
      expect(res.body.refreshToken).toBeTruthy();
      expect(extractCookie(res.headers["set-cookie"])).toBeNull();
      const refreshed = await t.http().post(`${API}/auth/refresh`).set("X-Client-Type", "mobile").send({ refreshToken: res.body.refreshToken });
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.refreshToken).toBeTruthy();
      expect(refreshed.body.refreshToken).not.toBe(res.body.refreshToken);
    });
  });

  describe("sessions", () => {
    it("logs out and invalidates the access token immediately", async () => {
      const s = await login(t, seededEmail("a", "ops"));
      expect((await t.http().post(`${API}/auth/logout`).set(bearer(s))).status).toBe(204);
      expect((await t.http().get(`${API}/auth/me`).set(bearer(s))).status).toBe(401);
      const refresh = await t.http().post(`${API}/auth/refresh`).set("Cookie", s.refreshCookie!).set(CSRF).send({});
      expect(refresh.status).toBe(401);
    });

    it("lists sessions and revokes another device", async () => {
      const email = seededEmail("a", "fleet");
      const laptop = await login(t, email);
      const phone = await login(t, email);
      const list = await t.http().get(`${API}/auth/sessions`).set(bearer(laptop));
      expect(list.status).toBe(200);
      const current = list.body.find((x: { current: boolean }) => x.current);
      expect(current).toBeTruthy();

      const phoneMe = await t.http().get(`${API}/auth/sessions`).set(bearer(phone));
      const phoneSessionId = phoneMe.body.find((x: { current: boolean }) => x.current).id;
      expect((await t.http().delete(`${API}/auth/sessions/${phoneSessionId}`).set(bearer(laptop))).status).toBe(204);
      expect((await t.http().get(`${API}/auth/me`).set(bearer(phone))).status).toBe(401);
      expect((await t.http().get(`${API}/auth/me`).set(bearer(laptop))).status).toBe(200);
    });

    it("cannot revoke someone else's session", async () => {
      const mine = await login(t, seededEmail("a", "viewer"));
      const theirs = await login(t, seededEmail("a", "finance"));
      const theirSessions = await t.http().get(`${API}/auth/sessions`).set(bearer(theirs));
      const target = theirSessions.body[0].id;
      expect((await t.http().delete(`${API}/auth/sessions/${target}`).set(bearer(mine))).status).toBe(404);
    });
  });

  describe("password reset", () => {
    it("emails a single-use link that sets a new password and ends existing sessions", async () => {
      const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
      const before = await login(t, email!);

      const forgot = await t.http().post(`${API}/auth/password/forgot`).send({ email });
      expect(forgot.status).toBe(202);
      const message = t.mail.sent.filter((m) => m.to === email).at(-1)!;
      const token = decodeURIComponent(message.text.match(/token=([^\s]+)/)![1]!);

      const reset = await t.http().post(`${API}/auth/password/reset`).send({ token, newPassword: "Brand-New-Secret-42" });
      expect(reset.status).toBe(204);
      expect((await t.http().get(`${API}/auth/me`).set(bearer(before))).status).toBe(401);

      const again = await t.http().post(`${API}/auth/password/reset`).send({ token, newPassword: "Another-Secret-43" });
      expect(again.status).toBe(401);
      expect(again.body.code).toBe("token_invalid");
      await login(t, email!, "Brand-New-Secret-42");
    });

    it("does not reveal whether an email is registered", async () => {
      const sentBefore = t.mail.sent.length;
      const res = await t.http().post(`${API}/auth/password/forgot`).send({ email: "ghost@a.test" });
      expect(res.status).toBe(202);
      expect(t.mail.sent.length).toBe(sentBefore);
    });

    it("changes the password with the current one and keeps only this session", async () => {
      const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
      const here = await login(t, email!);
      const elsewhere = await login(t, email!);
      const wrong = await t
        .http()
        .post(`${API}/auth/password/change`)
        .set(bearer(here))
        .send({ currentPassword: "not-it-at-all", newPassword: "Changed-Secret-44" });
      expect(wrong.status).toBe(422);
      const ok = await t
        .http()
        .post(`${API}/auth/password/change`)
        .set(bearer(here))
        .send({ currentPassword: TEST_PASSWORD, newPassword: "Changed-Secret-44" });
      expect(ok.status).toBe(204);
      expect((await t.http().get(`${API}/auth/me`).set(bearer(here))).status).toBe(200);
      expect((await t.http().get(`${API}/auth/me`).set(bearer(elsewhere))).status).toBe(401);
    });
  });

  describe("tenant switching", () => {
    it("switches between organizations the user belongs to, and not others", async () => {
      const { email, userId } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
      // Same person also has access to tenant B.
      const role = (await t.owner.select({ id: roles.id }).from(roles).where(and(eq(roles.key, "fleet_manager"), isNull(roles.tenantId))))[0]!;
      await t.owner.insert(memberships).values({ id: uuidv7(), tenantId: seeds().b.tenantId, userId, roleId: role.id, scopeType: "tenant", status: "active" });

      const s = await login(t, email!);
      expect(s.me.tenant?.id).toBeTruthy();
      const target = s.me.tenant!.id === seeds().a.tenantId ? seeds().b.tenantId : seeds().a.tenantId;
      const switched = await t.http().post(`${API}/auth/switch-tenant`).set(bearer(s)).send({ tenantId: target });
      expect(switched.status).toBe(200);
      expect(switched.body.me.tenant.id).toBe(target);
      // The old access token is now stale.
      expect((await t.http().get(`${API}/auth/me`).set(bearer(s))).status).toBe(401);

      const outsider = await t.http().post(`${API}/auth/switch-tenant`).set(bearer(switched.body.accessToken)).send({ tenantId: "01a00000-0000-7000-8000-000000000000" });
      expect(outsider.status).toBe(404);
    });
  });
});
