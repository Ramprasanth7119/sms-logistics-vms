import { generateKeyPairSync, randomBytes } from "node:crypto";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { createDb, createPool, ensureLoginRoles, linkDemoDriver, runMigrations, seedBranches, seedDemo, seedFinance, seedFleet, seedFuel, seedTracking } from "@vms/db";
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";
import type { TestProject } from "vitest/node";

export const TEST_PASSWORD = "Test@Password2026";

const S3_CONFIG = JSON.stringify({
  identities: [{ name: "test", credentials: [{ accessKey: "test_s3", secretKey: "test_s3_secret" }], actions: ["Admin", "Read", "Write", "List", "Tagging"] }],
});

declare module "vitest" {
  export interface ProvidedContext {
    testEnv: Record<string, string>;
    seeds: { a: SeedInfo; b: SeedInfo };
  }
}
export interface SeedInfo {
  tenantId: string;
  vendorIds: Record<string, string>;
  emailDomain: string;
  phonePrefix: string;
}

/**
 * Starts real PostgreSQL (PostGIS), Redis and S3-compatible storage once for the whole run,
 * applies migrations, creates the login roles and seeds two independent demo tenants (A and B).
 */
export default async function setup(project: TestProject) {
  const [pg, redis, s3] = await Promise.all([
    new PostgreSqlContainer("postgis/postgis:16-3.5")
      .withDatabase("vms_test")
      .withUsername("vms_owner")
      .withPassword("owner_secret")
      .start() as Promise<StartedPostgreSqlContainer>,
    new RedisContainer("redis:7-alpine").start() as Promise<StartedRedisContainer>,
    new GenericContainer("chrislusf/seaweedfs:latest")
      .withCopyContentToContainer([{ content: S3_CONFIG, target: "/etc/seaweedfs/s3.json" }])
      .withCommand(["server", "-dir=/data", "-s3", "-s3.port=8333", "-s3.config=/etc/seaweedfs/s3.json"])
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forListeningPorts())
      .withStartupTimeout(120_000)
      .start() as Promise<StartedTestContainer>,
  ]);

  const ownerUrl = pg.getConnectionUri();
  const dbUrl = (user: string, password: string) =>
    `postgres://${user}:${password}@${pg.getHost()}:${pg.getPort()}/vms_test`;

  await runMigrations(ownerUrl);
  await ensureLoginRoles(ownerUrl, {
    api: { user: "vms_api", password: "api_secret" },
    worker: { user: "vms_worker_login", password: "worker_secret" },
  });

  const pool = createPool({ connectionString: ownerUrl, max: 2 });
  const db = createDb(pool);
  const a = await seedDemo(db, { password: TEST_PASSWORD, tenantSlug: "tenant-a", tenantName: "Tenant A", emailDomain: "a.test", phonePrefix: "+9198100" });
  const b = await seedDemo(db, { password: TEST_PASSWORD, tenantSlug: "tenant-b", tenantName: "Tenant B", emailDomain: "b.test", phonePrefix: "+9198200" });
  for (const [tenant, phone] of [[a, "+919810000001"], [b, "+919820000001"]] as const) {
    await seedFleet(db, tenant.tenantId);
    await seedBranches(db, tenant.tenantId);
    await linkDemoDriver(db, tenant.tenantId, phone);
    await seedTracking(db, tenant.tenantId, { simulatorToken: `test-simulator-${tenant.tenantId}`, historyDays: 2 });
    await seedFuel(db, tenant.tenantId);
    await seedFinance(db, tenant.tenantId);
  }
  await pool.end();

  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const testEnv: Record<string, string> = {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_OWNER_URL: ownerUrl,
    DATABASE_URL: dbUrl("vms_api", "api_secret"),
    DATABASE_WORKER_URL: dbUrl("vms_worker_login", "worker_secret"),
    REDIS_URL: `redis://${redis.getHost()}:${redis.getPort()}`,
    S3_ENDPOINT: `http://${s3.getHost()}:${s3.getMappedPort(8333)}`,
    S3_REGION: "ap-south-1",
    S3_BUCKET: "vms-test",
    S3_ACCESS_KEY_ID: "test_s3",
    S3_SECRET_ACCESS_KEY: "test_s3_secret",
    S3_FORCE_PATH_STYLE: "true",
    SMTP_URL: "memory",
    SMS_PROVIDER: "log",
    WEB_ORIGINS: "http://localhost:3000",
    WEB_APP_URL: "http://localhost:3000",
    JWT_PRIVATE_KEY: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"),
    JWT_PUBLIC_KEY: Buffer.from(publicKey.export({ type: "spki", format: "pem" })).toString("base64"),
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    MFA_ENFORCEMENT: "false",
    OUTBOX_RELAY_DISABLED: "true",
    EVENT_CONSUMER_DISABLED: "true",
    HOUSEKEEPING_DISABLED: "true",
    TELEMETRY_CONSUMER_DISABLED: "true",
  };

  project.provide("testEnv", testEnv);
  project.provide("seeds", {
    a: { tenantId: a.tenantId, vendorIds: a.vendorIds, emailDomain: "a.test", phonePrefix: "+9198100" },
    b: { tenantId: b.tenantId, vendorIds: b.vendorIds, emailDomain: "b.test", phonePrefix: "+9198200" },
  });

  return async () => {
    await Promise.all([pg.stop(), redis.stop(), s3.stop()]);
  };
}
