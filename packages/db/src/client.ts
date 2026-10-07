import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
/** A database handle or an open transaction — repositories accept either. */
export type DbExecutor = Pick<Database, "select" | "insert" | "update" | "delete" | "execute" | "query">;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface CreateDbOptions {
  connectionString: string;
  max?: number;
  applicationName?: string;
  statementTimeoutMs?: number;
}

export function createPool(options: CreateDbOptions): pg.Pool {
  return new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? "vms",
    statement_timeout: options.statementTimeoutMs ?? 30_000,
    idle_in_transaction_session_timeout: 60_000,
  });
}

export function createDb(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}

/**
 * Row-level-security context. Every tenant-scoped query must run inside a transaction
 * where this context has been applied with SET LOCAL semantics (it ends with the transaction).
 */
export interface RlsContext {
  tenantId: string | null;
  userId: string | null;
  /** 'tenant' sees all vendors; 'vendor' and 'self' see only `vendorIds`. */
  scope: "tenant" | "vendor" | "self" | null;
  vendorIds: readonly string[];
}

export const EMPTY_RLS_CONTEXT: RlsContext = { tenantId: null, userId: null, scope: null, vendorIds: [] };

export async function applyRlsContext(tx: Pick<Database, "execute">, ctx: RlsContext): Promise<void> {
  const vendorArray = `{${ctx.vendorIds.join(",")}}`;
  await tx.execute(sql`
    select
      set_config('app.tenant_id', ${ctx.tenantId ?? ""}, true),
      set_config('app.user_id', ${ctx.userId ?? ""}, true),
      set_config('app.scope', ${ctx.scope ?? ""}, true),
      set_config('app.vendor_ids', ${vendorArray}, true)
  `);
}

/** Run `fn` in a transaction with the given RLS context applied. */
export async function withRls<T>(db: Database, ctx: RlsContext, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await applyRlsContext(tx, ctx);
    return fn(tx);
  });
}
