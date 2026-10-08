import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createPool, type Database, membershipVendors, memberships, roles, users } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import type { ScopeType, SystemRoleKey } from "@vms/permissions";
import argon2 from "argon2";
import { and, eq, isNull } from "drizzle-orm";
import type { Pool } from "pg";
import request from "supertest";
import { inject } from "vitest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { MailService } from "../src/infra/messaging/mail.service";
import { SmsService } from "../src/infra/messaging/sms.service";

export const TEST_PASSWORD = "Test@Password2026";
export const API = "/api/v1";

export const seeds = () => inject("seeds");

export interface TestApp {
  app: INestApplication;
  http: () => ReturnType<typeof request>;
  mail: MailService;
  sms: SmsService;
  owner: Database;
  close: () => Promise<void>;
}

/** Boots the real AppModule against the test containers. */
export async function createTestApp(envOverrides: Record<string, string> = {}): Promise<TestApp> {
  Object.assign(process.env, envOverrides);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false, rawBody: true });
  configureApp(app);
  await app.init();

  const ownerPool: Pool = createPool({ connectionString: process.env.DATABASE_OWNER_URL!, max: 2 });
  return {
    app,
    http: () => request(app.getHttpServer()),
    mail: app.get(MailService),
    sms: app.get(SmsService),
    owner: createDb(ownerPool),
    close: async () => {
      await app.close();
      await ownerPool.end();
    },
  };
}

export interface Session {
  accessToken: string;
  refreshCookie: string | null;
  me: { tenant: { id: string } | null; membership: { id: string } | null; permissions: string[] };
}

export async function login(t: TestApp, email: string, password = TEST_PASSWORD): Promise<Session> {
  const res = await t.http().post(`${API}/auth/login`).send({ email, password });
  if (res.status !== 200 || res.body.status !== "ok") {
    throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { accessToken: res.body.accessToken, refreshCookie: extractCookie(res.headers["set-cookie"]), me: res.body.me };
}

export function extractCookie(setCookie: string[] | string | undefined): string | null {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const cookie = list.find((c) => c.startsWith("vms_rt="));
  return cookie ? cookie.split(";")[0]! : null;
}

export const bearer = (s: Session | string) => ({ Authorization: `Bearer ${typeof s === "string" ? s : s.accessToken}` });

/** Email of a seeded demo user in tenant A or B, e.g. seededEmail("a", "admin"). */
export function seededEmail(tenant: "a" | "b", local: string): string {
  return `${local}@${seeds()[tenant].emailDomain}`;
}

/** Create an active user + membership directly (owner connection) for tests that mutate users. */
export async function createUser(
  owner: Database,
  opts: { tenantId: string; roleKey: SystemRoleKey; scope?: ScopeType; vendorIds?: string[]; password?: string | null; email?: string; phone?: string },
): Promise<{ userId: string; membershipId: string; email: string | null }> {
  const userId = uuidv7();
  const email = opts.phone && !opts.email ? null : (opts.email ?? `user-${userId.slice(-12)}@tests.local`);
  await owner.insert(users).values({
    id: userId,
    name: `Test ${opts.roleKey}`,
    email,
    phone: opts.phone ?? null,
    passwordHash: opts.password === null || !email ? null : await argon2.hash(opts.password ?? TEST_PASSWORD),
  });
  const role = (await owner.select({ id: roles.id }).from(roles).where(and(eq(roles.key, opts.roleKey), isNull(roles.tenantId))))[0]!;
  const membershipId = uuidv7();
  await owner.insert(memberships).values({
    id: membershipId,
    tenantId: opts.tenantId,
    userId,
    roleId: role.id,
    scopeType: opts.scope ?? "tenant",
    status: "active",
  });
  for (const vendorId of opts.vendorIds ?? []) {
    await owner.insert(membershipVendors).values({ tenantId: opts.tenantId, membershipId, vendorId });
  }
  return { userId, membershipId, email };
}

/** Assert a database call fails with a PostgreSQL message matching `pattern` (Drizzle wraps driver errors). */
export async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    await promise;
  } catch (err) {
    const messages: string[] = [];
    for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) messages.push(String((e as Error).message));
    if (messages.some((m) => pattern.test(m))) return;
    throw new Error(`Expected error matching ${pattern}, got: ${messages.join(" <- ")}`);
  }
  throw new Error(`Expected the database call to fail with ${pattern}`);
}
