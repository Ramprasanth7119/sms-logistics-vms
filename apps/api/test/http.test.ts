import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, login, seededEmail, type TestApp } from "./helpers";

describe("HTTP conventions", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it("echoes a caller correlation id and generates one otherwise", async () => {
    const given = await t.http().get(`${API}/health/live`).set("X-Correlation-Id", "test-corr-123");
    expect(given.headers["x-correlation-id"]).toBe("test-corr-123");
    const generated = await t.http().get(`${API}/health/live`).set("X-Correlation-Id", "bad id with spaces");
    expect(generated.headers["x-correlation-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reports readiness of its dependencies", async () => {
    const res = await t.http().get(`${API}/health/ready`);
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ database: "ok", redis: "ok" });
  });

  it("returns problem+json with the correlation id for errors", async () => {
    const res = await t.http().get(`${API}/does-not-exist`).set("X-Correlation-Id", "corr-404-check");
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 404, code: "not_found", correlationId: "corr-404-check" });
  });

  it("rejects malformed JSON with a 400 problem", async () => {
    const res = await t.http().post(`${API}/auth/login`).set("Content-Type", "application/json").send("{not json");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("validation_failed");
  });

  it("sends security headers and no framework fingerprint", async () => {
    const res = await t.http().get(`${API}/health/live`);
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
  });

  it("allows CORS only for configured origins", async () => {
    const ok = await t.http().options(`${API}/auth/login`).set("Origin", "http://localhost:3000").set("Access-Control-Request-Method", "POST");
    expect(ok.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(ok.headers["access-control-allow-credentials"]).toBe("true");
    const bad = await t.http().options(`${API}/auth/login`).set("Origin", "https://evil.example").set("Access-Control-Request-Method", "POST");
    expect(bad.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("onboards a tenant as platform admin and invites its first admin", async () => {
    const platform = await login(t, seededEmail("a", "platform"));
    const slug = `acme-${Date.now()}`;
    const res = await t
      .http()
      .post(`${API}/platform/tenants`)
      .set(bearer(platform))
      .send({ name: "Acme Transport", slug, admin: { name: "Acme Admin", email: `${slug}@acme.test` } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ slug, countryCode: "IN", currency: "INR", status: "active" });
    expect(t.mail.sent.some((m) => m.to === `${slug}@acme.test` && /Acme Transport/.test(m.subject))).toBe(true);

    const dup = await t
      .http()
      .post(`${API}/platform/tenants`)
      .set(bearer(platform))
      .send({ name: "Acme Again", slug, admin: { name: "Xavier", email: "x@acme.test" } });
    expect(dup.status).toBe(409);
  });
});

describe("rate limiting", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ THROTTLE_IN_TESTS: "true" });
  });
  afterAll(async () => {
    await t.close();
    process.env.THROTTLE_IN_TESTS = "false";
  });

  it("limits password reset requests per client", async () => {
    const statuses: number[] = [];
    // Default AUTH_RATE_LIMIT_PER_MINUTE=30 gives password reset a third: 10 per minute.
    for (let i = 0; i < 12; i++) {
      statuses.push((await t.http().post(`${API}/auth/password/forgot`).send({ email: `rl-${i}@a.test` })).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 202)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("per-user API rate limit", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ THROTTLE_IN_TESTS: "true", API_RATE_LIMIT_PER_MINUTE: "10" });
  });
  afterAll(async () => {
    await t.close();
    process.env.THROTTLE_IN_TESTS = "false";
    delete process.env.API_RATE_LIMIT_PER_MINUTE;
  });

  it("gives each signed-in user their own budget, even from the same IP", async () => {
    const busy = await login(t, seededEmail("b", "ops"));
    const other = await login(t, seededEmail("b", "fleet"));
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await t.http().get(`${API}/auth/me`).set(bearer(busy))).status);
    expect(statuses.at(-1)).toBe(429);
    expect((await t.http().get(`${API}/auth/me`).set(bearer(other))).status).toBe(200);
  });
});
