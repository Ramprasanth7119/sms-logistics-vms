import { applyRlsContext, createDb, createPool, type Database, vendors } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectDbError, seeds } from "./helpers";

/**
 * Database-level isolation, independent of the API: the vms_app role must not see or write
 * another tenant's rows regardless of what the application code does.
 */
describe("row-level security (database layer)", () => {
  let appPool: Pool;
  let ownerPool: Pool;
  let app: Database;
  let owner: Database;
  const a = () => seeds().a;
  const b = () => seeds().b;

  beforeAll(() => {
    appPool = createPool({ connectionString: process.env.DATABASE_URL!, max: 2 });
    ownerPool = createPool({ connectionString: process.env.DATABASE_OWNER_URL!, max: 2 });
    app = createDb(appPool);
    owner = createDb(ownerPool);
  });
  afterAll(async () => {
    await appPool.end();
    await ownerPool.end();
  });

  const asTenant = <T>(tenantId: string | null, fn: (tx: Parameters<Parameters<Database["transaction"]>[0]>[0]) => Promise<T>, scope: "tenant" | "vendor" = "tenant", vendorIds: string[] = []) =>
    app.transaction(async (tx) => {
      await applyRlsContext(tx, { tenantId, userId: null, scope, vendorIds });
      return fn(tx);
    });

  it("connects as the non-owner application role", async () => {
    const r = await appPool.query("select current_user, (select rolbypassrls from pg_roles where rolname = current_user) as bypass");
    expect(r.rows[0]).toEqual({ current_user: "vms_app", bypass: false });
  });

  it("returns no tenant rows without a tenant context", async () => {
    const rows = await asTenant(null, (tx) => tx.select().from(vendors));
    expect(rows).toHaveLength(0);
  });

  it("returns only the current tenant's vendors", async () => {
    const rows = await asTenant(a().tenantId, (tx) => tx.select({ tenantId: vendors.tenantId }).from(vendors));
    expect(rows.length).toBe(4);
    expect(new Set(rows.map((r) => r.tenantId))).toEqual(new Set([a().tenantId]));
  });

  it("limits vendor-scoped context to its vendors", async () => {
    const mrf = a().vendorIds.MRF!;
    const rows = await asTenant(a().tenantId, (tx) => tx.select({ id: vendors.id }).from(vendors), "vendor", [mrf]);
    expect(rows.map((r) => r.id)).toEqual([mrf]);
  });

  it("rejects writing a row into another tenant", async () => {
    await expect(
      asTenant(a().tenantId, (tx) =>
        tx.insert(vendors).values({ id: uuidv7(), tenantId: b().tenantId, code: "EVIL", name: "Evil" }),
      ),
    ).rejects.toThrow();
  });

  it("cannot update or delete another tenant's rows (zero rows affected)", async () => {
    const victim = b().vendorIds.MRF!;
    const updated = await asTenant(a().tenantId, (tx) =>
      tx.update(vendors).set({ name: "hacked" }).where(sql`${vendors.id} = ${victim}`).returning({ id: vendors.id }),
    );
    expect(updated).toHaveLength(0);
    const name = await owner.execute<{ name: string }>(sql`select name from vendors where id = ${victim}`);
    expect(name.rows[0]!.name).toBe("MRF");
  });

  it("enables RLS on every table that carries tenant_id", async () => {
    const r = await owner.execute<{ table_name: string; rls: boolean }>(sql`
      select c.table_name, cls.relrowsecurity as rls
      from information_schema.columns c
      join pg_class cls on cls.relname = c.table_name and cls.relnamespace = 'public'::regnamespace
      where c.table_schema = 'public' and c.column_name = 'tenant_id'
    `);
    const missing = r.rows.filter((row) => !row.rls).map((row) => row.table_name);
    // sessions carry tenant_id only as the user's active tenant; they are accessed by the auth service alone.
    expect(missing.filter((t) => t !== "sessions")).toEqual([]);
  });

  it("keeps the audit log append-only and hash-chained", async () => {
    await asTenant(a().tenantId, (tx) =>
      tx.execute(sql`insert into audit_logs (id, tenant_id, actor_type, action, entity_type) values (${uuidv7()}, ${a().tenantId}, 'system', 'test.event', 'test')`),
    );
    const broken = await owner.execute<{ seq: string | null }>(sql`select audit_verify_chain(${a().tenantId}::uuid) as seq`);
    expect(broken.rows[0]!.seq).toBeNull();

    await expectDbError(owner.execute(sql`update audit_logs set action = 'tampered' where tenant_id = ${a().tenantId}`), /append-only/);
    await expectDbError(owner.execute(sql`delete from audit_logs where tenant_id = ${a().tenantId}`), /append-only/);
  });

  it("detects tampering with the audit chain", async () => {
    // Simulate an attacker with owner rights who disables the guard trigger and edits a row.
    const tenant = b().tenantId;
    await asTenant(tenant, (tx) =>
      tx.execute(sql`insert into audit_logs (id, tenant_id, actor_type, action, entity_type) values (${uuidv7()}, ${tenant}, 'system', 'test.event', 'test')`),
    );
    await owner.transaction(async (tx) => {
      await tx.execute(sql`alter table audit_logs disable trigger audit_logs_immutable_trg`);
      await tx.execute(sql`update audit_logs set action = 'tampered' where seq = (select min(seq) from audit_logs where tenant_id = ${tenant})`);
      const broken = await tx.execute<{ seq: string | null }>(sql`select audit_verify_chain(${tenant}::uuid) as seq`);
      expect(broken.rows[0]!.seq).not.toBeNull();
      tx.rollback();
    }).catch((err: Error) => {
      if (!/rollback/i.test(err.message)) throw err;
    });
  });
});
