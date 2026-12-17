/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import argon2 from "argon2";
import { uuidv7 } from "@vms/domain";
import type { Document } from "mongodb";

/*
 * A small world for integration tests, built straight into the test database, and a signed-in
 * client per user that calls the real router (the same dispatch() the app's /api/v1 route uses).
 *
 *   tenant A: vendors V1 and V2, a user for each role, two drivers of V1 with their own logins
 *             and one driver login with no driver record
 *   tenant B: its own admin
 *   tenant C: a first admin who was invited and has not set a password yet
 */

export const PASSWORD = "Test-pass-12345!";

export type Who =
  | "adminA"
  | "opsA"
  | "opsV1"
  | "financeA"
  | "vendorAdminV1"
  | "operatorV1"
  | "driverA"
  | "driverB"
  | "driverUnlinked"
  | "viewerA"
  | "adminB";

export interface World {
  tenantA: string;
  tenantB: string;
  tenantC: string;
  v1: string;
  v2: string;
  users: Record<Who | "invitedC", { id: string; email: string; membershipId: string }>;
  drivers: { a: string; b: string; v2: string };
  db: () => Promise<import("mongodb").Db>;
}

export interface Client {
  token: string;
  call<T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; data: T; headers: Headers }>;
}

/** Loads the backend once per test file (modules register their routes and collections on import). */
export async function backend() {
  await import("@/server/modules");
  const router = await import("@/server/core/router");
  const mongo = await import("@/server/core/mongo");
  const seed = await import("@/server/seed/db");
  const catalog = await import("@/server/modules/auth/catalog");
  return { ...router, ...mongo, ...seed, ...catalog };
}

/** Calls the router as an anonymous or signed-in client. */
export async function request(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const { dispatch } = await backend();
  const url = new URL(`http://localhost/api/v1${path}`);
  const res = await dispatch(
    new Request(url, {
      method,
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    url.pathname.replace(/^\/api\/v1\//, "").split("/"),
  );
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

export async function signIn(email: string, password = PASSWORD): Promise<Client> {
  const res = await request(null, "POST", "/auth/login", { email, password });
  if (res.status !== 200 || !res.data?.accessToken) throw new Error(`Sign-in failed for ${email}: ${res.status} ${JSON.stringify(res.data)}`);
  const token = res.data.accessToken as string;
  return { token, call: (method, path, body, headers) => request(token, method, path, body, headers) };
}

export async function buildWorld(): Promise<World> {
  const b = await backend();
  await b.syncIndexes("live");
  await b.syncCatalog("live");
  const db = await b.database("live");
  const put = async (table: string, values: Record<string, unknown>, extra: Document = {}) => {
    const d = { ...b.doc(table as never, values), ...extra };
    await db.collection(table).insertOne(d as never);
    return d;
  };

  const roles = await db.collection("roles").find({ tenantId: null }).toArray();
  const roleId = (key: string) => {
    const r = roles.find((x) => x.key === key);
    if (!r) throw new Error(`System role ${key} missing`);
    return r._id as unknown as string;
  };

  const tenant = async (slug: string) => (await put("tenants", { id: uuidv7(), name: slug.toUpperCase(), slug, countryCode: "IN", currency: "INR", timezone: "Asia/Kolkata" }))._id as string;
  const tenantA = await tenant("tenant-a");
  const tenantB = await tenant("tenant-b");
  const tenantC = await tenant("tenant-c");
  const vendor = async (code: string) => (await put("vendors", { id: uuidv7(), tenantId: tenantA, code, name: `Vendor ${code}` }))._id as string;
  const v1 = await vendor("V1");
  const v2 = await vendor("V2");

  const passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  const users = {} as World["users"];
  const person = async (
    who: Who | "invitedC",
    tenantId: string,
    role: string,
    scope: "tenant" | "vendor" | "self",
    vendorIds: string[],
    status: "active" | "invited" = "active",
  ) => {
    const email = `${who.toLowerCase()}@example.test`;
    const user = await put("users", { id: uuidv7(), name: who, email, ...(status === "active" ? { passwordHash, passwordChangedAt: new Date() } : {}) });
    const membership = await put("memberships", { id: uuidv7(), tenantId, userId: user._id, roleId: roleId(role), scopeType: scope, status }, { vendorIds });
    // The session reads a membership's vendors from membership_vendors.
    for (const vendorId of vendorIds) await db.collection("membership_vendors").insertOne({ _id: `${membership._id}:${vendorId}`, tenantId, membershipId: membership._id, vendorId } as never);
    users[who] = { id: user._id as string, email, membershipId: membership._id as string };
  };
  await person("adminA", tenantA, "tenant_admin", "tenant", []);
  await person("opsA", tenantA, "operations_manager", "tenant", []);
  await person("opsV1", tenantA, "operations_manager", "vendor", [v1]);
  await person("financeA", tenantA, "finance_manager", "tenant", []);
  await person("vendorAdminV1", tenantA, "vendor_admin", "vendor", [v1]);
  await person("operatorV1", tenantA, "vendor_operator", "vendor", [v1]);
  await person("driverA", tenantA, "driver", "self", [v1]);
  await person("driverB", tenantA, "driver", "self", [v1]);
  await person("driverUnlinked", tenantA, "driver", "self", [v1]);
  await person("viewerA", tenantA, "viewer", "tenant", []);
  await person("adminB", tenantB, "tenant_admin", "tenant", []);
  await person("invitedC", tenantC, "tenant_admin", "tenant", [], "invited");

  const driver = async (vendorId: string, code: string, userId: string | null) =>
    (await put("drivers", { id: uuidv7(), tenantId: tenantA, vendorId, code, name: `Driver ${code}`, phone: `+9190000${code.padStart(5, "0")}`, licenseNumber: `TN${code}`, licenseExpiry: "2030-01-01", userId }))._id as string;
  const drivers = {
    a: await driver(v1, "1", users.driverA.id),
    b: await driver(v1, "2", users.driverB.id),
    v2: await driver(v2, "3", null),
  };

  return { tenantA, tenantB, tenantC, v1, v2, users, drivers, db: () => b.database("live") };
}

/** Signs in every active user of the world. */
export async function signInAll(world: World): Promise<Record<Who, Client>> {
  const out = {} as Record<Who, Client>;
  for (const who of Object.keys(world.users) as (Who | "invitedC")[]) {
    if (who === "invitedC") continue;
    out[who] = await signIn(world.users[who].email);
  }
  return out;
}
