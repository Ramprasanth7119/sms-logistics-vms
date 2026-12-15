import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, signInAll, type Client, type Who, type World } from "./world";

// Proves the harness: the world is built, every role can sign in, and the database is a test one.
let world: World;
let as: Record<Who, Client>;

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
});

describe("integration harness", () => {
  it("runs on a throwaway database", () => {
    expect(process.env.MONGODB_DB).toMatch(/^it_[0-9a-f]{12}$/);
    expect(process.env.MONGODB_URI).toMatch(/^mongodb:\/\/127\.0\.0\.1:\d+\//);
  });

  it("signs in each role and reports its scope", async () => {
    const me = await as.driverA.call("GET", "/auth/me");
    expect(me.status).toBe(200);
    const admin = await as.adminA.call("GET", "/auth/me");
    expect(admin.status).toBe(200);
    expect(JSON.stringify(admin.data)).toContain(world.tenantA);
  });

  it("refuses a call without a token", async () => {
    const { request } = await import("./world");
    const res = await request(null, "GET", "/vehicles");
    expect(res.status).toBe(401);
  });
});
