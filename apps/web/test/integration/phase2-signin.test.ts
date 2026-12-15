/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { MongoServerError } from "mongodb";
import { generate } from "otplib";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, PASSWORD, request, signIn, type World } from "./world";

// Phase 2 of the fix plan (docs/audit/FIX-PLAN-2026-12-12.md): sign-in hardening and rate limiting.

let world: World;

const login = (email: string, password: string, ip: string, headers: Record<string, string> = {}) =>
  request(null, "POST", "/auth/login", { email, password }, { "x-forwarded-for": ip, ...headers });

/** The problem body without its per-request correlation id. */
const body = (r: { data: any }) => ({ ...r.data, correlationId: undefined });

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

beforeAll(async () => {
  world = await buildWorld();
});

describe("B2.1 shared rate limiter", () => {
  it("limits one email to 10 sign-ins in 15 minutes, from any address", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i++) statuses.push((await login(world.users.viewerA.email, "wrong-password", `198.51.100.${i}`)).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    const last = await login(world.users.viewerA.email, PASSWORD, "198.51.100.99");
    expect(last.status).toBe(429);
    expect(Number(last.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("counts parallel requests exactly", async () => {
    const { consume } = await import("@/server/core/rate-limit");
    const results = await Promise.all(Array.from({ length: 50 }, () => consume({ bucket: "t-parallel", key: "k", limit: 40, windowMs: 60_000 })));
    expect(results.filter((r) => r !== null)).toHaveLength(10);
  });

  it("limits heavy exports per user", async () => {
    const ops = await signIn(world.users.opsA.email);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await ops.call("GET", "/exports/booking?from=2026-10-01&to=2026-10-31")).status);
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe("B2.2 failed sign-ins", () => {
  it("counts parallel wrong guesses exactly", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => login(world.users.financeA.email, "wrong-password", `203.0.113.${i + 1}`)));
    expect(results.every((r) => r.status === 401)).toBe(true);
    const user = await (await world.db()).collection("users").findOne({ _id: world.users.financeA.id as never });
    expect(user?.failedLoginCount).toBe(10);
    const events = await (await world.db()).collection("auth_events").countDocuments({ userId: world.users.financeA.id, action: "auth.login_failed" });
    expect(events).toBe(10);
  });

  it("cools down only the email and address that failed five times; the owner elsewhere still signs in", async () => {
    const email = world.users.opsV1.email;
    for (let i = 0; i < 5; i++) expect((await login(email, "wrong-password", "192.0.2.10")).status).toBe(401);
    const sameAddress = await login(email, PASSWORD, "192.0.2.10");
    expect(sameAddress.status).toBe(401);
    expect(sameAddress.data.code).toBe("invalid_credentials");
    expect((await login(email, PASSWORD, "192.0.2.20")).status).toBe(200);
    const locked = await (await world.db()).collection("auth_events").countDocuments({ userId: world.users.opsV1.id, action: "auth.account_locked" });
    expect(locked).toBe(1);
  });

  it("answers a cooling-down account exactly like an unknown one, in about the same time", async () => {
    const db = await world.db();
    const email = world.users.vendorAdminV1.email;
    for (let i = 0; i < 5; i++) await login(email, "wrong-password", "192.0.2.30");
    const cooling: number[] = [];
    const unknown: number[] = [];
    let a: any;
    let b: any;
    for (let i = 0; i < 20; i++) {
      await db.collection("rate_limits").deleteMany({});
      let t = performance.now();
      a = await login(email, PASSWORD, "192.0.2.30");
      cooling.push(performance.now() - t);
      t = performance.now();
      b = await login("nobody.here@example.test", PASSWORD, "192.0.2.30");
      unknown.push(performance.now() - t);
    }
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(body(a)).toEqual(body(b));
    expect(Math.abs(median(cooling) - median(unknown))).toBeLessThan(50);
  });

  it("a password reset ends the cool-down", async () => {
    const db = await world.db();
    const email = world.users.operatorV1.email;
    for (let i = 0; i < 5; i++) await login(email, "wrong-password", "192.0.2.40");
    expect((await login(email, PASSWORD, "192.0.2.40")).status).toBe(401);
    const { mailService } = await import("@/server/infra/mail");
    const before = mailService.sent.length;
    expect((await request(null, "POST", "/auth/password/forgot", { email }, { "x-forwarded-for": "192.0.2.40" })).status).toBe(202);
    await expect.poll(() => mailService.sent.length, { timeout: 5000 }).toBeGreaterThan(before);
    const token = /token=([^\s"&<]+)/.exec(String(mailService.sent.at(-1)!.text))![1]!;
    await db.collection("rate_limits").deleteMany({});
    expect((await request(null, "POST", "/auth/password/reset", { token: decodeURIComponent(token), newPassword: "Fresh-pass-2468!" })).status).toBeLessThan(300);
    expect((await login(email, "Fresh-pass-2468!", "192.0.2.40")).status).toBe(200);
  });
});

describe("B2.3 two-factor applies to existing sessions", () => {
  it("ends a session that never passed two-factor once the user has it", async () => {
    const finance = await signIn(world.users.financeA.email);
    expect((await finance.call("GET", "/auth/me")).status).toBe(200);
    await (await world.db()).collection("users").updateOne({ _id: world.users.financeA.id as never }, { $set: { mfaEnabled: true } });
    const { userDirectoryService } = await import("@/server/modules/auth/user-directory.service");
    await userDirectoryService.invalidate(world.users.financeA.id);
    const res = await finance.call("GET", "/auth/me");
    expect(res.status).toBe(401);
    expect(res.data.code).toBe("session_revoked");
    expect((await finance.call("POST", "/auth/password/change", { currentPassword: PASSWORD, newPassword: "Other-pass-1357!" })).status).toBe(401);
  });

  it("turning it on ends the other sessions; turning it off needs a code", async () => {
    const first = await signIn(world.users.adminB.email);
    const second = await signIn(world.users.adminB.email);
    const setup = await first.call("POST", "/auth/mfa/totp/setup");
    expect(setup.status).toBeLessThan(300);
    const confirm = await first.call("POST", "/auth/mfa/totp/confirm", { code: await generate({ secret: setup.data.secret }) });
    expect(confirm.status).toBeLessThan(300);
    expect((await first.call("GET", "/auth/me")).status).toBe(200);
    expect((await second.call("GET", "/auth/me")).status).toBe(401);

    expect((await first.call("POST", "/auth/mfa/totp/disable", { password: PASSWORD })).status).toBe(422);
    const wrong = await first.call("POST", "/auth/mfa/totp/disable", { password: PASSWORD, code: "000000" });
    expect(wrong.data.code).toBe("mfa_invalid");
    expect((await first.call("POST", "/auth/mfa/totp/disable", { password: PASSWORD, code: confirm.data.recoveryCodes[0] })).status).toBeLessThan(300);
  });
});

describe("B2.4 webhook, input and error edges", () => {
  it("refuses a GPS token in the address and repeated token headers", async () => {
    const inAddress = await request(null, "POST", "/gps/providers/generic/webhook?token=abc", {});
    expect(inAddress.status).toBe(422);
    expect(JSON.stringify(inAddress.data)).toContain("X-VMS-Token");
    expect((await request(null, "POST", "/gps/providers/generic/webhook", {}, { "x-vms-token": "a, b" })).status).toBe(422);
  });

  it("answers a badly encoded path with 400, not 500", async () => {
    const admin = await signIn(world.users.adminA.email);
    expect((await admin.call("GET", "/vehicles/%E0%A4%A")).status).toBe(400);
  });

  it("logs a duplicate-key error by its index name only", async () => {
    const { loggable } = await import("@/server/core/mongo");
    const err = new MongoServerError({ message: 'E11000 duplicate key error collection: x.users index: email_1 dup key: { email: "a@b.in" }', code: 11000 });
    expect(JSON.stringify(loggable(err))).toBe(JSON.stringify({ name: "MongoServerError", code: 11000, index: "email_1" }));
  });
});

describe("B2.5 forgot-password", () => {
  it("answers known and unknown emails in about the same time", async () => {
    const known: number[] = [];
    const unknown: number[] = [];
    const db = await world.db();
    for (let i = 0; i < 6; i++) {
      await db.collection("rate_limits").deleteMany({});
      let t = performance.now();
      expect((await request(null, "POST", "/auth/password/forgot", { email: world.users.adminA.email })).status).toBe(202);
      known.push(performance.now() - t);
      t = performance.now();
      expect((await request(null, "POST", "/auth/password/forgot", { email: "nobody.else@example.test" })).status).toBe(202);
      unknown.push(performance.now() - t);
    }
    expect(Math.abs(median(known) - median(unknown))).toBeLessThan(50);
  });
});

describe("B2.6 membership changes apply on the next request", () => {
  it("a disabled membership stops working without waiting for the cache", async () => {
    const viewer = await signIn(world.users.driverB.email);
    expect((await viewer.call("GET", "/auth/me")).status).toBe(200);
    await (await world.db()).collection("memberships").updateOne({ _id: world.users.driverB.membershipId as never }, { $set: { status: "disabled" }, $inc: { version: 1 } });
    expect((await viewer.call("GET", "/auth/me")).status).toBe(401);
  });
});

describe("B2.7 trusted client address", () => {
  it("on Vercel reads only Vercel's own header", async () => {
    process.env.VERCEL = "1";
    try {
      await login(world.users.adminA.email, "wrong-password", "6.6.6.6", { "x-vercel-forwarded-for": "7.7.7.7" });
    } finally {
      delete process.env.VERCEL;
    }
    const event = await (await world.db()).collection("auth_events").findOne({ userId: world.users.adminA.id }, { sort: { at: -1 } });
    expect(event?.ip).toBe("7.7.7.7");
  });
});
