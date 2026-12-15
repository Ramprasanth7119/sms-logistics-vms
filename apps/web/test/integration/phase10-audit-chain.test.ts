import { randomBytes } from "node:crypto";
import type { Db } from "mongodb";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { backend, buildWorld, signIn, type World } from "./world";

// Phase 10 of the fix plan (S25): the audit chain is keyed with AUDIT_HMAC_KEY, and a weekly job
// verifies every chain. Set before anything reads the (cached) environment.
const KEY = randomBytes(32).toString("hex");
process.env.AUDIT_HMAC_KEY = KEY;

let world: World;
let db: Db;

beforeAll(async () => {
  world = await buildWorld();
  const admin = await signIn(world.users.adminA.email);
  // Three audited changes, so tenant A's chain has several rows.
  for (const n of [1, 2, 3]) {
    const r = await admin.call("POST", "/customers", { code: `CHAIN${n}`, name: `Chain customer ${n}` });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  db = await world.db();
});
beforeEach(async () => void (await db.collection("audit_verifications").deleteMany({})));

const audit = async () => (await import("@/server/core/audit")).auditService;
/** The cached environment object: lets one test run as if the key were not set. */
const settings = async () => (await import("@/server/core/env")).env() as { AUDIT_HMAC_KEY?: string };
const rowsOf = (tenantId: string | null) => db.collection("audit_logs").find({ tenantId }, { sort: { seq: 1 } }).toArray();

/** Changes a row for the duration of `fn`, then puts it back. */
async function tampered(id: unknown, change: Record<string, unknown>, fn: () => Promise<void>) {
  const original = await db.collection("audit_logs").findOne({ _id: id as never });
  await db.collection("audit_logs").updateOne({ _id: id as never }, change);
  try {
    await fn();
  } finally {
    await db.collection("audit_logs").replaceOne({ _id: id as never }, original!);
  }
}

describe("S25 keyed audit chain", () => {
  it("writes keyed rows and verifies every chain", async () => {
    const rows = await rowsOf(world.tenantA);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.alg === "hmac-sha256")).toBe(true);
    const checks = await (await audit()).verifyAllChains();
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.filter((c) => c.status !== "ok")).toEqual([]);
  });

  it("finds a changed row, a downgraded row and deleted newest rows", async () => {
    const svc = await audit();
    const [, second] = await rowsOf(world.tenantA);
    await tampered(second!._id, { $set: { after: { forged: true } } }, async () => {
      expect(await svc.verifyChain(world.tenantA)).toMatchObject({ status: "broken", brokenAt: second!.seq, reason: "hash does not match the row" });
    });
    await tampered(second!._id, { $unset: { alg: "" } }, async () => {
      expect(await svc.verifyChain(world.tenantA)).toMatchObject({ status: "broken", brokenAt: second!.seq, reason: "unkeyed row after keyed rows" });
    });
    const last = (await rowsOf(world.tenantA)).at(-1)!;
    await db.collection("audit_logs").deleteOne({ _id: last._id as never });
    try {
      expect(await svc.verifyChain(world.tenantA)).toMatchObject({ status: "broken", brokenAt: last.seq, reason: "rows after the last one found are missing" });
    } finally {
      await db.collection("audit_logs").insertOne(last);
    }
    expect((await svc.verifyChain(world.tenantA)).status).toBe("ok");
  });

  it("reports keyed rows as unverifiable without the key, and accepts older unkeyed rows before keyed ones", async () => {
    const svc = await audit();
    const env = await settings();
    env.AUDIT_HMAC_KEY = undefined;
    try {
      expect(await svc.verifyChain(world.tenantA)).toMatchObject({ status: "unverifiable", reason: "AUDIT_HMAC_KEY is not set" });
      await svc.record({ action: "test.before-key", entityType: "test", tenantId: world.tenantC });
    } finally {
      env.AUDIT_HMAC_KEY = KEY;
    }
    await svc.record({ action: "test.after-key", entityType: "test", tenantId: world.tenantC });
    const rows = (await rowsOf(world.tenantC)).filter((r) => String(r.action).startsWith("test."));
    expect(rows.map((r) => r.alg ?? null)).toEqual([null, "hmac-sha256"]);
    expect((await svc.verifyChain(world.tenantC)).status).toBe("ok");
  });
});

describe("weekly audit-chain job", () => {
  it("records a clean check, then waits a week; a broken chain fails every run until fixed", async () => {
    await backend();
    const { runJob } = await import("@/server/core/scheduler");
    const runs = db.collection("audit_verifications");

    expect(await runJob("audit-chain-verify")).toBe("ran");
    expect(await runs.countDocuments({ ok: true, keyed: true })).toBe(1);
    expect(await runJob("audit-chain-verify")).toBe("ran");
    expect(await runs.countDocuments({})).toBe(1); // not checked again within the week

    await runs.updateMany({}, { $set: { at: new Date(Date.now() - 8 * 86_400_000) } });
    const [first] = await rowsOf(world.tenantA);
    await tampered(first!._id, { $set: { action: "forged" } }, async () => {
      expect(await runJob("audit-chain-verify")).toBe("failed");
      expect(await runJob("audit-chain-verify")).toBe("failed");
      const failed = await runs.find({ ok: false }).toArray();
      expect(failed).toHaveLength(2);
      expect(failed[0]!.checks).toContainEqual(expect.objectContaining({ chain: world.tenantA, status: "broken", brokenAt: first!.seq }));
    });
    expect(await runJob("audit-chain-verify")).toBe("ran");
    expect(await runs.countDocuments({ ok: true })).toBe(2);
  });
});
