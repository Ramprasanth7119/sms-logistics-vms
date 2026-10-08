import { AsyncLocalStorage } from "node:async_hooks";
import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import {
  applyRlsContext,
  createDb,
  createPool,
  type Database,
  EMPTY_RLS_CONTEXT,
  type RlsContext,
  type Transaction,
} from "@vms/db";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import { requestContext } from "../../common/context/request-context";
import { ENV, type Env } from "../../config/env";

/** The transaction opened by runInTransaction(); nested tx() calls join it instead of opening their own. */
const ambient = new AsyncLocalStorage<Transaction>();

export interface TxOptions {
  /** Enable platform-wide visibility (tenants table). Only for routes guarded by a platform permission. */
  platform?: boolean;
}

/**
 * All data access goes through `tx()`: a transaction whose row-level-security context is taken
 * from the authenticated request. The connection role (vms_app) cannot bypass RLS, so a missing
 * WHERE clause can never leak another tenant's rows.
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly pool: Pool;
  readonly db: Database;

  constructor(@Inject(ENV) env: Env) {
    this.pool = createPool({
      connectionString: env.DATABASE_URL,
      max: env.DATABASE_POOL_MAX,
      applicationName: "vms-api",
    });
    this.db = createDb(this.pool);
  }

  /** Transaction scoped to the current request's tenant, vendor scope and user. */
  tx<T>(fn: (tx: Transaction) => Promise<T>, options: TxOptions = {}): Promise<T> {
    const joined = ambient.getStore();
    if (joined && !options.platform) return fn(joined);
    return this.txAs(this.currentRlsContext(), fn, options);
  }

  /**
   * Run `fn` in one transaction that every nested tx() call joins. Used by offline sync so that
   * recording a mutation id and applying the mutation commit (or roll back) together.
   */
  runInTransaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await applyRlsContext(tx, this.currentRlsContext());
      return ambient.run(tx, () => fn(tx));
    });
  }

  /** Transaction with an explicit RLS context — used by sign-in flows before a request is authenticated. */
  txAs<T>(ctx: RlsContext, fn: (tx: Transaction) => Promise<T>, options: TxOptions = {}): Promise<T> {
    return this.db.transaction(async (tx) => {
      await applyRlsContext(tx, ctx);
      if (options.platform) {
        const auth = requestContext.get()?.auth;
        if (!auth?.isPlatformAdmin) throw new Error("Platform transaction requested without a platform admin");
        await tx.execute(sql`select set_config('app.platform', 'on', true)`);
      }
      return fn(tx);
    });
  }

  /** Transaction without tenant context: only global identity tables are reachable. */
  global<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.txAs(EMPTY_RLS_CONTEXT, fn);
  }

  currentRlsContext(): RlsContext {
    const auth = requestContext.get()?.auth;
    if (!auth) return EMPTY_RLS_CONTEXT;
    return { tenantId: auth.tenantId, userId: auth.system ? null : auth.userId, scope: auth.scope, vendorIds: auth.vendorIds };
  }

  async ping(): Promise<void> {
    await this.pool.query("select 1");
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
