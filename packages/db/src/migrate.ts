import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { syncCatalog } from "./catalog-sync";
import { createDb, createPool } from "./client";

/**
 * The migrations folder ships next to src/ and dist/. Walk up from this file so the lookup works
 * from source (tsx), the library build (dist/) and the bundled CLI (dist/cli/).
 */
function findMigrationsFolder(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    const candidate = join(dir, "migrations");
    if (existsSync(join(candidate, "meta", "_journal.json"))) return candidate;
    dir = dirname(dir);
  }
  throw new Error("Could not locate the migrations folder");
}

export const MIGRATIONS_FOLDER = findMigrationsFolder();

/** Apply all pending migrations as the schema owner, then sync the permission catalog. */
export async function runMigrations(ownerUrl: string): Promise<void> {
  const pool = createPool({ connectionString: ownerUrl, max: 1, applicationName: "vms-migrate" });
  try {
    const db = createDb(pool);
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    await syncCatalog(db);
  } finally {
    await pool.end();
  }
}

export interface LoginRoleConfig {
  /** Login role used by the API: member of vms_app, subject to row-level security. */
  api: { user: string; password: string };
  /** Login role used by background workers: member of vms_worker. */
  worker: { user: string; password: string };
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Create (or update the password of) the login roles the services connect with.
 * In managed environments these are usually provisioned by infrastructure code instead.
 */
export async function ensureLoginRoles(ownerUrl: string, config: LoginRoleConfig): Promise<void> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    for (const [login, group] of [
      [config.api, "vms_app"],
      [config.worker, "vms_worker"],
    ] as const) {
      if (!IDENTIFIER.test(login.user)) throw new Error(`Invalid role name: ${login.user}`);
      const quotedPassword = client.escapeLiteral(login.password);
      const exists = await client.query("select 1 from pg_roles where rolname = $1", [login.user]);
      if (exists.rowCount === 0) {
        await client.query(`create role ${login.user} login password ${quotedPassword} noinherit`);
      } else {
        await client.query(`alter role ${login.user} with login password ${quotedPassword}`);
      }
      await client.query(`grant ${group} to ${login.user}`);
      // Act as the group role for the whole session so its grants and policies apply.
      await client.query(`alter role ${login.user} set role ${group}`);
    }
  } finally {
    await client.end();
  }
}
