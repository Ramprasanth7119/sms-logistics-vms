import { generate } from "otplib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, createUser, login, seeds, TEST_PASSWORD, type TestApp } from "./helpers";

async function enrollTotp(t: TestApp, accessToken: string): Promise<{ secret: string; recoveryCodes: string[] }> {
  const setup = await t.http().post(`${API}/auth/mfa/totp/setup`).set(bearer(accessToken));
  expect(setup.status).toBe(200);
  expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
  const code = await generate({ secret: setup.body.secret });
  const confirm = await t.http().post(`${API}/auth/mfa/totp/confirm`).set(bearer(accessToken)).send({ code });
  expect(confirm.status).toBe(200);
  expect(confirm.body.recoveryCodes).toHaveLength(10);
  return { secret: setup.body.secret, recoveryCodes: confirm.body.recoveryCodes };
}

describe("multi-factor authentication", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it("enrolls TOTP, then requires a code at sign-in", async () => {
    const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
    const s = await login(t, email!);
    const { secret } = await enrollTotp(t, s.accessToken);

    const first = await t.http().post(`${API}/auth/login`).send({ email, password: TEST_PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ status: "mfa_required", mfaToken: expect.any(String) });

    const bad = await t.http().post(`${API}/auth/mfa/verify`).send({ mfaToken: first.body.mfaToken, code: "000000" });
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe("mfa_invalid");

    // A code from the next time step: the enrollment code (current step) cannot be replayed.
    const nextStep = await generate({ secret, epoch: Math.floor(Date.now() / 1000) + 30 });
    const ok = await t.http().post(`${API}/auth/mfa/verify`).send({ mfaToken: first.body.mfaToken, code: nextStep });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("ok");

    // The MFA token is single-use.
    const reuse = await t.http().post(`${API}/auth/mfa/verify`).send({ mfaToken: first.body.mfaToken, code: nextStep });
    expect(reuse.status).toBe(401);
  });

  it("accepts each recovery code once", async () => {
    const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
    const s = await login(t, email!);
    const { recoveryCodes } = await enrollTotp(t, s.accessToken);

    const challenge1 = await t.http().post(`${API}/auth/login`).send({ email, password: TEST_PASSWORD });
    const used = await t.http().post(`${API}/auth/mfa/verify`).send({ mfaToken: challenge1.body.mfaToken, code: recoveryCodes[0] });
    expect(used.status).toBe(200);

    const challenge2 = await t.http().post(`${API}/auth/login`).send({ email, password: TEST_PASSWORD });
    const again = await t.http().post(`${API}/auth/mfa/verify`).send({ mfaToken: challenge2.body.mfaToken, code: recoveryCodes[0] });
    expect(again.status).toBe(401);
  });

  it("disables MFA only with the account password", async () => {
    const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
    const s = await login(t, email!);
    await enrollTotp(t, s.accessToken);
    expect((await t.http().post(`${API}/auth/mfa/totp/disable`).set(bearer(s)).send({ password: "wrong-password" })).status).toBe(422);
    expect((await t.http().post(`${API}/auth/mfa/totp/disable`).set(bearer(s)).send({ password: TEST_PASSWORD })).status).toBe(204);
    const res = await t.http().post(`${API}/auth/login`).send({ email, password: TEST_PASSWORD });
    expect(res.body.status).toBe("ok");
  });
});

describe("MFA enforcement for privileged roles", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ MFA_ENFORCEMENT: "true" });
  });
  afterAll(async () => {
    await t.close();
    process.env.MFA_ENFORCEMENT = "false";
  });

  it("lets a tenant admin without MFA reach only the MFA setup until enrolled", async () => {
    const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "tenant_admin" });
    const s = await login(t, email!);
    expect(s.me).toMatchObject({ mfaSetupRequired: true });

    const blocked = await t.http().get(`${API}/users`).set(bearer(s));
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("mfa_required");
    expect((await t.http().get(`${API}/auth/me`).set(bearer(s))).status).toBe(200);

    await enrollTotp(t, s.accessToken);
    expect((await t.http().get(`${API}/users`).set(bearer(s))).status).toBe(200);
  });

  it("does not require MFA for non-privileged roles", async () => {
    const { email } = await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "viewer" });
    const s = await login(t, email!);
    expect(s.me).toMatchObject({ mfaSetupRequired: false });
    expect((await t.http().get(`${API}/vendors`).set(bearer(s))).status).toBe(200);
  });
});

describe("phone OTP sign-in (drivers)", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const lastCode = (phone: string) => t.sms.sent.filter((m) => m.to === phone).at(-1)?.text.match(/^(\d{6})/)?.[1];

  it("signs a driver in with a one-time code", async () => {
    const phone = `${seeds().a.phonePrefix}00001`; // seeded driver (+919800000001 with the tenant prefix)
    const req = await t.http().post(`${API}/auth/otp/request`).send({ phone });
    expect(req.status).toBe(202);
    const code = lastCode(phone)!;
    expect(code).toMatch(/^\d{6}$/);

    const res = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code });
    expect(res.status).toBe(200);
    expect(res.body.me.membership).toMatchObject({ roleKey: "driver", scopeType: "self" });
    expect(res.body.me.membership.vendorIds).toEqual([seeds().a.vendorIds.MRF]);

    // Codes are single-use.
    expect((await t.http().post(`${API}/auth/otp/verify`).send({ phone, code })).status).toBe(401);
  });

  it("locks the code after 5 wrong attempts", async () => {
    const { phone } = { phone: "+919810099001" };
    await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "driver", scope: "self", vendorIds: [seeds().a.vendorIds.MRF!], phone });
    await t.http().post(`${API}/auth/otp/request`).send({ phone });
    const code = lastCode(phone)!;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await t.http().post(`${API}/auth/otp/verify`).send({ phone, code: wrong });
    expect((await t.http().post(`${API}/auth/otp/verify`).send({ phone, code })).status).toBe(401);
  });

  it("does not reveal unknown numbers and limits sends per number", async () => {
    const unknown = "+919899999999";
    const res = await t.http().post(`${API}/auth/otp/request`).send({ phone: unknown });
    expect(res.status).toBe(202);
    expect(t.sms.sent.some((m) => m.to === unknown)).toBe(false);

    const phone = "+919810099002";
    await createUser(t.owner, { tenantId: seeds().a.tenantId, roleKey: "driver", scope: "self", vendorIds: [seeds().a.vendorIds.MRF!], phone });
    for (let i = 0; i < 5; i++) await t.http().post(`${API}/auth/otp/request`).send({ phone });
    expect(t.sms.sent.filter((m) => m.to === phone)).toHaveLength(3);
  });
});
