import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type AggregateOptions,
  type AnyBulkWriteOperation,
  type ClientSession,
  type Collection,
  type CountDocumentsOptions,
  type Db,
  type DeleteOptions,
  type Document,
  type Filter,
  type FindOneAndUpdateOptions,
  type FindOptions,
  type IndexDescription,
  MongoClient,
  MongoServerError,
  type OptionalUnlessRequiredId,
  type UpdateFilter,
  type UpdateOptions,
} from "mongodb";
import { type AuthContext, type DataMode, requestContext } from "./context";
import { env } from "./env";
import { AppError, Errors } from "./errors";

/* ═══════════════════════════════════════════════════════════════════════════════════════════
 * MongoDB access for the standalone backend. This file replaces three things from the old stack:
 *
 *  1. DatabaseService.tx()           → tx(fn): one MongoDB transaction; nested tx() calls join it.
 *  2. PostgreSQL row-level security  → every collection is registered with a Policy; col(name)
 *                                      adds the tenant/vendor filter to every read and write and
 *                                      checks inserted/updated documents (the WITH CHECK clause).
 *                                      An unregistered collection cannot be used (fail closed).
 *  3. sync_*_trigger() triggers      → collections registered with `sync` write sync_change_log
 *                                      entries automatically on insert/update, so no code path
 *                                      can forget them.
 *
 * Document conventions (mirror the Drizzle rows the old services used):
 *  - collection name = the SQL table name (snake_case), e.g. "vehicle_driver_assignments"
 *  - field names     = the Drizzle TypeScript property names (camelCase), e.g. tenantId, vendorId
 *  - _id === id      = the UUIDv7 string (insert sets _id from id automatically)
 *  - numeric → decimal string ("1234.50"); date → "YYYY-MM-DD" string; timestamptz → Date;
 *    jsonb → plain object/array; uuid → string; integer/bigint → number.
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */

/** Default document shape: string ids (UUIDv7) instead of ObjectId. */
export interface Doc extends Document {
  _id: string;
}

// ── Connection ───────────────────────────────────────────────────────────────────────────────

const g = globalThis as unknown as { _vmsMongo?: Promise<MongoClient>; _vmsIndexes?: Map<string, Promise<void>> };

export function mongoClient(): Promise<MongoClient> {
  g._vmsMongo ??= new MongoClient(env().MONGODB_URI, { maxPoolSize: 20, appName: "vms" }).connect().catch((err) => {
    // Forget the failed attempt so the next request reconnects instead of failing forever.
    g._vmsMongo = undefined;
    throw err;
  });
  return g._vmsMongo;
}

export function dbNameFor(mode: DataMode): string {
  void mode; // one database: the organization's own data
  return env().MONGODB_DB;
}

/** The database for the current request's data mode (live unless Demo Data is on). */
export async function database(mode?: DataMode): Promise<Db> {
  const m = mode ?? requestContext.get()?.dataMode ?? "live";
  const db = (await mongoClient()).db(dbNameFor(m));
  g._vmsIndexes ??= new Map();
  if (!g._vmsIndexes.has(db.databaseName)) g._vmsIndexes.set(db.databaseName, ensureIndexes(db));
  await g._vmsIndexes.get(db.databaseName);
  return db;
}

// ── Transactions ─────────────────────────────────────────────────────────────────────────────

const ambient = new AsyncLocalStorage<ClientSession>();

/** The session of the transaction in progress, if any. */
export function currentSession(): ClientSession | undefined {
  return ambient.getStore();
}

/**
 * Run `fn` in one transaction. Nested tx() calls join the outer transaction (like the old
 * DatabaseService.tx()). The callback may be retried on transient errors, so keep side effects
 * outside the database (mail, HTTP) out of it — use events.afterCommit() for those.
 */
export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  if (ambient.getStore()) return fn();
  const client = await mongoClient();
  await database(); // make sure indexes exist before the first transaction touches a collection
  const session = client.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      // A retried attempt starts clean: work queued by an aborted attempt must not run.
      afterCommitQueues.delete(session);
      result = await ambient.run(session, fn);
    });
    await runAfterCommit(session);
    return result;
  } finally {
    afterCommitQueues.delete(session);
    await session.endSession();
  }
}

/**
 * Serializes transactions over one thing (a vehicle, a driver): each writes the same lock row, so
 * when two run at once one conflicts and is retried, and its retry sees what the other committed.
 */
export async function lockFor(key: string): Promise<void> {
  if (!ambient.getStore()) throw new Error("lockFor() must run inside tx()");
  await sys("tx_locks").updateOne({ _id: key }, { $inc: { n: 1 } }, { upsert: true });
}

const afterCommitQueues = new WeakMap<ClientSession, (() => Promise<void> | void)[]>();

/** Run `fn` after the current transaction commits (immediately when there is none). */
export function afterCommit(fn: () => Promise<void> | void): void {
  const session = ambient.getStore();
  if (!session) {
    void Promise.resolve().then(fn).catch((err) => console.error("afterCommit job failed", loggable(err)));
    return;
  }
  const q = afterCommitQueues.get(session) ?? [];
  q.push(fn);
  afterCommitQueues.set(session, q);
}

async function runAfterCommit(session: ClientSession) {
  const q = afterCommitQueues.get(session);
  if (!q) return;
  afterCommitQueues.delete(session);
  for (const fn of q) {
    try {
      await fn();
    } catch (err) {
      console.error("afterCommit job failed", loggable(err));
    }
  }
}

// ── Policies (row-level security) ────────────────────────────────────────────────────────────

/**
 * How rows are scoped. Mirrors the CREATE POLICY clauses of the old migrations:
 *  tenant               tenant_id = current tenant
 *  tenantVendor         + app_vendor_visible(vendor_id)
 *  tenantVendorOrTenant + ((vendor_id IS NULL AND scope = 'tenant') OR app_vendor_visible(vendor_id))   [devices, documents, files]
 *  tenantVendorOrShared read: vendor_id IS NULL OR app_vendor_visible(vendor_id); write: CASE vendor_id NULL → scope='tenant'  [geofences, alert_rules, notification_targets]
 *  vendorSelf           vendors table: app_vendor_visible(id)
 *  user                 user_id = current user
 *  tenantUser           tenant_id = current tenant AND user_id = current user
 *  global               identity / platform tables: only reachable through sys()
 *  custom               anything else (memberships, tenants, roles, sync_change_log…)
 */
export type Policy =
  | { kind: "tenant" }
  | { kind: "tenantVendor"; /** Customer-scope logins see rows whose this field is one of their customers. Without it they see nothing. */ customerField?: string; /** Rows of theirs a customer-scope login still does not see. */ customerHides?: Filter<Document> }
  | { kind: "tenantVendorOrTenant" }
  | { kind: "tenantVendorOrShared" }
  | { kind: "vendorSelf" }
  | { kind: "user" }
  | { kind: "tenantUser" }
  | { kind: "global" }
  | { kind: "custom"; /** Filter for customer-scope logins; without it they see nothing. */ customerRead?: (auth: AuthContext) => Filter<Document>; read: (auth: AuthContext | null) => Filter<Document>; check?: (auth: AuthContext | null, doc: Document) => boolean };

/** Entity names used by the offline sync log (same as the old trigger arguments). */
export interface SyncSpec {
  entity: string;
  /** Where the vendor of a row comes from: its vendorId, its own id (vendors), or none (tenant-wide). */
  vendorMode: "vendorId" | "self" | "none";
  /** Tenant-wide records are visible to every user of the tenant. */
  wide: boolean;
  /** Parent records whose offline copy must refresh when this row changes (the old sync_dependent_trigger). */
  dependents?: (doc: Document) => { entity: string; id: string; vendorId: string | null; wide: boolean }[];
  /** Only log changes for this row as its parent (trip_stops → trip). */
  onlyDependents?: boolean;
}

export interface CollectionSpec {
  policy: Policy;
  /** Defaults applied on insert for missing fields (the SQL column defaults). */
  defaults?: () => Record<string, unknown>;
  /** createdAt/updatedAt are set on insert, updatedAt on every update (the set_updated_at trigger). */
  timestamps?: boolean;
  /** Writes are rejected (audit_logs is append-only). */
  appendOnly?: boolean;
  sync?: SyncSpec;
  indexes?: IndexDescription[];
  /**
   * Stored fields computed from other fields of the row (a generated column), so they can be indexed:
   * `set` is an update-pipeline `$set` stage, re-applied after every write that changes one of
   * `inputs`, and to rows that lack the fields when the index definitions change (backfill).
   */
  derived?: { inputs: string[]; set: Document };
  /** One-off fill of stored fields on rows written before they existed; must be idempotent. Runs before `derived`. */
  backfill?: { id: string; run: (db: Db) => Promise<void> };
}

const registry = new Map<string, CollectionSpec>();

/** Register a collection. Call at module load time from each module's `collections.ts`. */
export function defineCollection(name: string, spec: CollectionSpec): void {
  const existing = registry.get(name);
  if (existing && existing !== spec) {
    // Merge index lists when two modules touch the same collection definition (e.g. extra indexes).
    registry.set(name, { ...existing, ...spec, indexes: [...(existing.indexes ?? []), ...(spec.indexes ?? [])] });
    return;
  }
  registry.set(name, spec);
}

export function collectionSpec(name: string): CollectionSpec {
  const spec = registry.get(name);
  if (!spec) throw new Error(`Collection "${name}" is not registered — add it to a collections.ts with defineCollection()`);
  return spec;
}

/**
 * Creates the registered indexes. A new server process (every cold start on a serverless host)
 * first compares a signature of the index definitions with the one stored in `app_meta`, so it
 * costs one round trip when nothing changed; otherwise the collections are indexed in parallel.
 */
async function ensureIndexes(db: Db): Promise<void> {
  const specs = [...registry].filter(([, spec]) => spec.indexes?.length).map(([name, spec]) => [name, spec.indexes!] as const);
  const derived = [...registry].filter(([, spec]) => spec.derived).map(([name, spec]) => [name, spec.derived!] as const);
  const backfills = [...registry].filter(([, spec]) => spec.backfill).map(([name, spec]) => [name, spec.backfill!] as const);
  const signature = createHash("sha256")
    .update(JSON.stringify([specs, derived, backfills.map(([name, b]) => [name, b.id])]))
    .digest("hex");
  const meta = db.collection<{ _id: string; signature: string; at: Date }>("app_meta");
  if ((await meta.findOne({ _id: "indexes" }))?.signature === signature) return;
  const results = await Promise.all(
    specs.map(async ([name, indexes]) => {
      try {
        await db.collection(name).createIndexes(indexes);
        return true;
      } catch (err) {
        console.error(`Index creation failed for ${name}`, err);
        return false;
      }
    }),
  );
  for (const [name, b] of backfills) {
    try {
      await b.run(db);
    } catch (err) {
      console.error(`Backfill ${b.id} failed for ${name}`, err);
      results.push(false);
    }
  }
  // Backfill derived fields on rows written before they existed (idempotent: only rows without them).
  for (const [name, d] of derived) {
    try {
      await db.collection(name).updateMany({ $or: Object.keys(d.set).map((f) => ({ [f]: { $exists: false } })) }, [{ $set: d.set }]);
    } catch (err) {
      console.error(`Derived-field backfill failed for ${name}`, err);
      results.push(false);
    }
  }
  if (results.every(Boolean)) await meta.updateOne({ _id: "indexes" }, { $set: { signature, at: new Date() } }, { upsert: true });
}

/** Whether a write may change a derived field's inputs (a pipeline update always may). */
function touchesInputs(spec: CollectionSpec, update: Document | Document[]): boolean {
  if (!spec.derived) return false;
  if (Array.isArray(update)) return true;
  const fields = new Set([...Object.keys(update.$set ?? {}), ...Object.keys(update.$unset ?? {}), ...Object.keys(update.$setOnInsert ?? {}), ...Object.keys(update.$rename ?? {})]);
  return spec.derived.inputs.some((f) => fields.has(f));
}

/** A collection's derived fields (writers outside ScopedCollection, like the seed importer, apply them too). */
export function derivedFields(name: string): CollectionSpec["derived"] {
  return registry.get(name)?.derived;
}

/** Re-apply a collection's derived fields to the given rows (one pipeline update), in the caller's session. */
export async function refreshDerived(name: string, ids: unknown[]): Promise<void> {
  const d = registry.get(name)?.derived;
  if (!d || !ids.length) return;
  const session = ambient.getStore();
  await (await database()).collection(name).updateMany({ _id: { $in: ids } } as Filter<Document>, [{ $set: d.set }], session ? { session } : {});
}

/** Re-run index creation (after modules registered more collections, e.g. in the seed script). */
export async function syncIndexes(mode: DataMode = "live"): Promise<void> {
  await ensureIndexes((await mongoClient()).db(dbNameFor(mode)));
}

function vendorVisible(auth: AuthContext, field: string): Filter<Document> {
  if (auth.scope === "tenant") return {};
  if (auth.scope === "vendor" || auth.scope === "self") return { [field]: { $in: auth.vendorIds } };
  return { _id: { $exists: false } }; // no scope → nothing
}

const NOTHING: Filter<Document> = { _id: { $exists: false } };

/** The read filter for a policy (the USING clause). */
export function policyFilter(policy: Policy, auth: AuthContext | null): Filter<Document> {
  const tenantId = auth?.tenantId ?? null;
  // Client logins fail closed: only a collection that names how it relates to customers is readable.
  if (auth?.scope === "customer") {
    if (!tenantId) return NOTHING;
    if (policy.kind === "tenantVendor" && policy.customerField) {
      if (!auth.customerIds.length) return NOTHING;
      const own = { tenantId, [policy.customerField]: { $in: auth.customerIds } };
      return policy.customerHides ? { $and: [own, { $nor: [policy.customerHides] }] } : own;
    }
    if (policy.kind === "custom" && policy.customerRead) return policy.customerRead(auth);
    if (policy.kind === "user") return { userId: auth.userId };
    if (policy.kind === "tenantUser") return { tenantId, userId: auth.userId };
    return NOTHING;
  }
  switch (policy.kind) {
    case "tenant":
      return tenantId ? { tenantId } : NOTHING;
    case "tenantVendor":
      return tenantId ? { tenantId, ...vendorVisible(auth!, "vendorId") } : NOTHING;
    case "tenantVendorOrTenant":
      if (!tenantId) return NOTHING;
      if (auth!.scope === "tenant") return { tenantId };
      return { tenantId, vendorId: { $in: auth!.vendorIds } };
    case "tenantVendorOrShared":
      if (!tenantId) return NOTHING;
      if (auth!.scope === "tenant") return { tenantId };
      return { tenantId, $or: [{ vendorId: null }, { vendorId: { $in: auth!.vendorIds } }] };
    case "vendorSelf":
      return tenantId ? { tenantId, ...vendorVisible(auth!, "_id") } : NOTHING;
    case "user":
      return auth && !auth.system ? { userId: auth.userId } : NOTHING;
    case "tenantUser":
      return tenantId && !auth!.system ? { tenantId, userId: auth!.userId } : NOTHING;
    case "global":
      return NOTHING;
    case "custom":
      return policy.read(auth);
  }
}

/** The write check for a policy (the WITH CHECK clause). */
function policyAllows(policy: Policy, auth: AuthContext | null, doc: Document): boolean {
  // Client logins never write business data; only their own per-user rows.
  if (auth?.scope === "customer") return (policy.kind === "user" || policy.kind === "tenantUser") && doc.userId === auth.userId;
  const tenantId = auth?.tenantId ?? null;
  const visible = (v: unknown) =>
    auth?.scope === "tenant" || ((auth?.scope === "vendor" || auth?.scope === "self") && typeof v === "string" && auth.vendorIds.includes(v));
  switch (policy.kind) {
    case "tenant":
      return !!tenantId && doc.tenantId === tenantId;
    case "tenantVendor":
      return !!tenantId && doc.tenantId === tenantId && visible(doc.vendorId);
    case "tenantVendorOrTenant":
      return !!tenantId && doc.tenantId === tenantId && ((doc.vendorId == null && auth!.scope === "tenant") || visible(doc.vendorId));
    case "tenantVendorOrShared":
      return !!tenantId && doc.tenantId === tenantId && (doc.vendorId == null ? auth!.scope === "tenant" : visible(doc.vendorId));
    case "vendorSelf":
      return !!tenantId && doc.tenantId === tenantId && visible(doc._id ?? doc.id);
    case "user":
      return !!auth && doc.userId === auth.userId;
    case "tenantUser":
      return !!tenantId && doc.tenantId === tenantId && doc.userId === auth!.userId;
    case "global":
      return false;
    case "custom":
      return policy.check ? policy.check(auth, doc) : true;
  }
}

// ── Trip Desk (scope "desk") ─────────────────────────────────────────────────────────────────
// The desk branch runs before every policy kind, for reads and writes. A collection that is not
// named here returns nothing and cannot be written. Trips are limited to the ticked customers
// (3PL trips are hidden); children of trips and files are reached only through a visible trip.

type DeskRule = {
  read: "tenant" | "trips" | "customers" | "customerOf" | { viaTrip: string; extra?: Document };
  /** Operations a desk may do on the collection. */
  write?: readonly ("insert" | "update" | "delete")[];
};

const DESK_RULES: Record<string, DeskRule> = {
  trips: { read: "trips", write: ["insert", "update"] },
  trip_stops: { read: { viaTrip: "tripId" }, write: ["insert", "update", "delete"] },
  trip_segments: { read: { viaTrip: "tripId" }, write: ["insert", "update"] },
  trip_events: { read: { viaTrip: "tripId" }, write: ["insert"] },
  alerts: { read: { viaTrip: "tripId" } },
  files: { read: { viaTrip: "ownerId", extra: { ownerType: "trip" } }, write: ["insert", "update"] },
  vehicles: { read: "tenant", write: ["update"] },
  drivers: { read: "tenant" },
  vehicle_driver_assignments: { read: "tenant" },
  vehicle_states: { read: "tenant" },
  branches: { read: "tenant" },
  vendors: { read: "tenant" },
  customers: { read: "customers" },
  customer_sites: { read: "customerOf" },
  audit_logs: { read: "tenant", write: ["insert"] },
};

function deskTripFilter(auth: AuthContext): Filter<Document> {
  if (!auth.tenantId || !auth.customerIds.length) return NOTHING;
  // 3PL trips stay with SMS's own staff, except for a desk that was given that 3PL client.
  const external = auth.externalCustomerIds ?? [];
  const own = external.length ? { $or: [{ thirdParty: { $ne: true } }, { customerId: { $in: external } }] } : { thirdParty: { $ne: true } };
  return { tenantId: auth.tenantId, customerId: { $in: auth.customerIds }, ...own };
}

/** The ids a filter pins a field to (a string or $in), or null when it does not. */
function pinnedIds(filter: Document, field: string): string[] | null {
  const v = filter[field];
  if (typeof v === "string") return [v];
  if (v && typeof v === "object" && Array.isArray((v as { $in?: unknown }).$in)) return (v as { $in: unknown[] }).$in.filter((x): x is string => typeof x === "string");
  return null;
}

async function visibleTripIds(auth: AuthContext, only: string[] | null): Promise<string[]> {
  const f = deskTripFilter(auth);
  if (f === NOTHING || (only && !only.length)) return [];
  const session = ambient.getStore();
  const filter = (only ? { $and: [f, { deletedAt: null }, { _id: { $in: only } }] } : { $and: [f, { deletedAt: null }] }) as unknown as Filter<Document>;
  return (await (await database()).collection("trips").distinct("_id", filter as never, session ? { session } : {})) as unknown as string[];
}

async function deskReadFilter(name: string, auth: AuthContext, userFilter: Document): Promise<Filter<Document>> {
  const rule = DESK_RULES[name];
  const tenantId = auth.tenantId;
  if (!rule || !tenantId) return NOTHING;
  if (rule.read === "tenant") return { tenantId };
  if (rule.read === "trips") return deskTripFilter(auth);
  if (rule.read === "customers") return auth.customerIds.length ? ({ tenantId, _id: { $in: auth.customerIds } } as unknown as Filter<Document>) : NOTHING;
  if (rule.read === "customerOf") return auth.customerIds.length ? { tenantId, customerId: { $in: auth.customerIds } } : NOTHING;
  const ids = await visibleTripIds(auth, pinnedIds(userFilter, rule.read.viaTrip));
  return ids.length ? { tenantId, [rule.read.viaTrip]: { $in: ids }, ...(rule.read.extra ?? {}) } : NOTHING;
}

/** Whether a desk may store this document (the WITH CHECK clause). */
async function deskAllows(name: string, auth: AuthContext, doc: Document): Promise<boolean> {
  const rule = DESK_RULES[name];
  if (!rule || !auth.tenantId || doc.tenantId !== auth.tenantId) return false;
  if (rule.read === "trips") return typeof doc.customerId === "string" && auth.customerIds.includes(doc.customerId) && (doc.thirdParty !== true || !!auth.externalCustomerIds?.includes(doc.customerId));
  if (typeof rule.read === "object") {
    if (rule.read.extra && Object.entries(rule.read.extra).some(([k, v]) => doc[k] !== v)) return false;
    const id = doc[rule.read.viaTrip];
    return typeof id === "string" && (await visibleTripIds(auth, [id])).length === 1;
  }
  return true;
}

/** Thrown when a write would put a row outside the caller's tenant/vendor scope (old SQLSTATE 42501). */
export class ScopeViolation extends AppError {
  constructor(collection: string) {
    super(403, "forbidden", "Forbidden", `You cannot write this ${collection.replace(/_/g, " ")} record.`);
  }
}

// ── Scoped collection wrapper ────────────────────────────────────────────────────────────────

type Mode = "scoped" | "system";

function and(a: Filter<Document>, b: Filter<Document>): Filter<Document> {
  if (!Object.keys(a).length) return b;
  if (!Object.keys(b).length) return a;
  return { $and: [a, b] };
}

/**
 * A collection whose every operation joins the ambient transaction and, in "scoped" mode, is
 * limited to the caller's tenant and vendor scope. Use col() in services; sys() only where the
 * old code used db.global()/txAs()/the worker role (auth flows, platform admin, jobs, seeding).
 */
export class ScopedCollection<T extends Document = Doc> {
  constructor(
    readonly name: string,
    private readonly mode: Mode,
  ) {}

  private spec(): CollectionSpec {
    return collectionSpec(this.name);
  }

  async raw(): Promise<Collection<T>> {
    return (await database()).collection<T>(this.name);
  }

  private auth(): AuthContext | null {
    return requestContext.get()?.auth ?? null;
  }

  private async scope(filter: Filter<T> = {}): Promise<Filter<T>> {
    if (this.mode === "system") return filter;
    const auth = this.auth();
    const read = auth?.scope === "desk" ? await deskReadFilter(this.name, auth, filter as Document) : policyFilter(this.spec().policy, auth);
    return and(read, filter as Filter<Document>) as Filter<T>;
  }

  /** A desk login may only do the operations its rule names on a collection. */
  private denyDeskWrite(op: "insert" | "update" | "delete"): void {
    if (this.mode === "system" || this.auth()?.scope !== "desk") return;
    if (!DESK_RULES[this.name]?.write?.includes(op)) throw new ScopeViolation(this.name);
  }

  /** A client login (customer scope) never changes business data, whatever a service tries. */
  private denyClientWrite(): void {
    if (this.mode === "system" || this.auth()?.scope !== "customer") return;
    const kind = this.spec().policy.kind;
    if (kind !== "user" && kind !== "tenantUser") throw new ScopeViolation(this.name);
  }

  private async check(doc: Document): Promise<void> {
    if (this.mode === "system") return;
    const auth = this.auth();
    const ok = auth?.scope === "desk" ? await deskAllows(this.name, auth, doc) : policyAllows(this.spec().policy, auth, doc);
    if (!ok) throw new ScopeViolation(this.name);
  }

  private opts<O extends object>(o?: O): O & { session?: ClientSession } {
    const session = ambient.getStore();
    return { ...(o ?? ({} as O)), ...(session ? { session } : {}) };
  }

  private async prepareInsert(doc: Document): Promise<Document> {
    this.denyDeskWrite("insert");
    const spec = this.spec();
    if (spec.appendOnly === undefined || spec.appendOnly) {
      /* append-only collections still allow inserts */
    }
    const now = new Date();
    const out: Document = { ...(spec.defaults?.() ?? {}), ...stripUndefined(doc) };
    if (out._id === undefined && out.id !== undefined) out._id = out.id;
    if (out.id === undefined && typeof out._id === "string") out.id = out._id;
    if (spec.timestamps) {
      out.createdAt ??= now;
      out.updatedAt ??= now;
    }
    await this.check(out);
    return out;
  }

  private touch(update: UpdateFilter<T> | Document[]): UpdateFilter<T> | Document[] {
    if (Array.isArray(update)) return update;
    const spec = this.spec();
    if (spec.appendOnly) throw new Error(`${this.name} is append-only`);
    const u = { ...update } as Record<string, Record<string, unknown> | undefined>;
    if (u.$set) u.$set = stripUndefined(u.$set);
    if (spec.timestamps && !(u.$set && "updatedAt" in u.$set)) u.$set = { ...(u.$set ?? {}), updatedAt: new Date() };
    return u as UpdateFilter<T>;
  }

  /** WITH CHECK for updates: the vendor/tenant a $set moves a row to must be inside the scope. */
  private async checkUpdate(update: UpdateFilter<T> | Document[], before: Document): Promise<void> {
    if (this.mode === "system") return;
    // Removing, renaming or computing a scope field could move a row out of every scope check.
    const refuse = () => {
      throw Errors.forbidden("This change would move the record out of your organization or vendor.");
    };
    if (Array.isArray(update)) {
      for (const stage of update as Document[]) {
        if ("$replaceRoot" in stage || "$replaceWith" in stage) refuse();
        for (const op of ["$set", "$addFields", "$project"]) if (stage[op] && SCOPE_FIELDS.some((f) => f in stage[op])) refuse();
        if (stage.$unset && ([] as string[]).concat(stage.$unset).some((f) => SCOPE_FIELDS.includes(f))) refuse();
      }
      return;
    }
    const u = update as { $set?: Document; $unset?: Document; $rename?: Record<string, string> };
    if (u.$unset && SCOPE_FIELDS.some((f) => f in u.$unset!)) refuse();
    if (u.$rename && Object.entries(u.$rename).some(([from, to]) => SCOPE_FIELDS.includes(from) || SCOPE_FIELDS.includes(to))) refuse();
    if (u.$set && (this.auth()?.scope === "desk" || SCOPE_FIELDS.some((f) => f in u.$set!))) await this.check({ ...before, ...u.$set });
  }

  // reads

  find(filter: Filter<T> = {}, options?: FindOptions) {
    return {
      toArray: async () => (await this.raw()).find(await this.scope(filter), this.opts(options)).toArray(),
      /** Async iteration without loading everything (exports). */
      cursor: async () => (await this.raw()).find(await this.scope(filter), this.opts(options)),
    };
  }

  async findOne(filter: Filter<T> = {}, options?: FindOptions) {
    return (await this.raw()).findOne(await this.scope(filter), this.opts(options));
  }

  async countDocuments(filter: Filter<T> = {}, options?: CountDocumentsOptions) {
    return (await this.raw()).countDocuments(await this.scope(filter), this.opts(options));
  }

  async distinct(key: string, filter: Filter<T> = {}) {
    return (await this.raw()).distinct(key, await this.scope(filter), this.opts({}));
  }

  async aggregate<R extends Document = Document>(pipeline: Document[], options?: AggregateOptions): Promise<R[]> {
    const auth = this.auth();
    const scoped = this.mode === "system" ? pipeline : [{ $match: auth?.scope === "desk" ? await deskReadFilter(this.name, auth, {}) : policyFilter(this.spec().policy, auth) }, ...pipeline];
    return (await this.raw()).aggregate<R>(scoped, this.opts(options)).toArray();
  }

  // writes

  async insertOne(doc: OptionalUnlessRequiredId<T> | Document) {
    const prepared = await this.prepareInsert(doc as Document);
    const res = await (await this.raw()).insertOne(prepared as OptionalUnlessRequiredId<T>, this.opts({}));
    await refreshDerived(this.name, [prepared._id]);
    await this.logSync([], [prepared]);
    return res;
  }

  async insertMany(docs: (OptionalUnlessRequiredId<T> | Document)[]) {
    if (!docs.length) return { insertedCount: 0 };
    const prepared: Document[] = [];
    for (const d of docs) prepared.push(await this.prepareInsert(d as Document));
    const res = await (await this.raw()).insertMany(prepared as OptionalUnlessRequiredId<T>[], this.opts({}));
    await refreshDerived(this.name, prepared.map((d) => d._id));
    await this.logSync([], prepared);
    return res;
  }

  /**
   * Insert, or do nothing when a unique index already has the key (INSERT … ON CONFLICT DO NOTHING). Returns true when inserted.
   * Inside tx() a duplicate-key error would abort the whole MongoDB transaction, so there the _id is
   * checked first; conflicts on other unique indexes must be checked by the caller (find, then insert).
   */
  async insertIgnore(doc: OptionalUnlessRequiredId<T> | Document): Promise<boolean> {
    const d = doc as Document;
    if (ambient.getStore()) {
      const id = d._id ?? d.id;
      if (id !== undefined && (await (await this.raw()).findOne({ _id: id } as Filter<T>, this.opts({})))) return false;
      await this.insertOne(doc);
      return true;
    }
    try {
      await this.insertOne(doc);
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
  }

  async updateOne(filter: Filter<T>, update: UpdateFilter<T> | Document[], options?: UpdateOptions) {
    this.denyClientWrite();
    this.denyDeskWrite("update");
    const coll = await this.raw();
    const scoped = await this.scope(filter);
    const sync = this.syncEnabled();
    const before = sync || this.mode === "scoped" ? await coll.findOne(scoped, this.opts({})) : null;
    if (before) await this.checkUpdate(update, before);
    if (!before && options?.upsert) {
      const res = await coll.updateOne(scoped, this.touchUpsert(update), this.opts(options));
      if (res.upsertedId && touchesInputs(this.spec(), update)) await refreshDerived(this.name, [res.upsertedId]);
      if (res.upsertedId) {
        const after = await coll.findOne({ _id: res.upsertedId } as Filter<T>, this.opts({}));
        if (after) {
          await this.check(after);
          await this.logSync([], [after]);
        }
      }
      return res;
    }
    if (!before && (sync || this.mode === "scoped")) return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null };
    // The write repeats the caller's filter (a guard like status: "requested"), so a change made
    // between the read and the write outside a transaction is not overwritten.
    const guarded = before ? ({ $and: [scoped, { _id: before._id }] } as Filter<T>) : scoped;
    if (!(sync && before)) {
      const ids = touchesInputs(this.spec(), update) ? (before ? [before._id] : ((await coll.find(guarded, this.opts({ projection: { _id: 1 }, limit: 1 })).toArray()).map((d) => d._id))) : [];
      const res = await coll.updateOne(guarded, this.touch(update), this.opts(options));
      if (before && !res.matchedCount) throw Errors.conflict("The record changed while you were saving it. Refresh and try again.");
      await refreshDerived(this.name, ids);
      return res;
    }
    // The change log needs the row after the write: take it from the write itself (one round trip, not two).
    const extra = { ...(options?.arrayFilters ? { arrayFilters: options.arrayFilters } : {}), ...(options?.collation ? { collation: options.collation } : {}) };
    const after = await coll.findOneAndUpdate(guarded, this.touch(update), this.opts({ ...extra, returnDocument: "after" as const }));
    if (!after) throw Errors.conflict("The record changed while you were saving it. Refresh and try again.");
    if (touchesInputs(this.spec(), update)) await refreshDerived(this.name, [before._id]);
    await this.logSync([before], [after as Document]);
    return { acknowledged: true, matchedCount: 1, modifiedCount: isDeepStrictEqual(before, after) ? 0 : 1, upsertedCount: 0, upsertedId: null };
  }

  async updateMany(filter: Filter<T>, update: UpdateFilter<T> | Document[], options?: UpdateOptions) {
    this.denyClientWrite();
    this.denyDeskWrite("update");
    const coll = await this.raw();
    const scoped = await this.scope(filter);
    const sync = this.syncEnabled();
    const needsBefore = sync || (this.mode === "scoped" && touchesScopeFields(update));
    const before = needsBefore ? await coll.find(scoped, this.opts({})).toArray() : [];
    for (const b of before) await this.checkUpdate(update, b);
    // The rows to re-derive are fixed before the write: it may change the fields the filter matched on.
    const derive = touchesInputs(this.spec(), update) ? (needsBefore ? before.map((b) => b._id) : await coll.distinct("_id", scoped, this.opts({}))) : [];
    const res = await coll.updateMany(needsBefore ? ({ $and: [scoped, { _id: { $in: before.map((b) => b._id) } }] } as Filter<T>) : scoped, this.touch(update), this.opts(options));
    await refreshDerived(this.name, derive);
    if (sync && before.length) {
      const after = await coll.find({ _id: { $in: before.map((b) => b._id) } } as Filter<T>, this.opts({})).toArray();
      await this.logSync(before, after);
    }
    return res;
  }

  async findOneAndUpdate(filter: Filter<T>, update: UpdateFilter<T> | Document[], options: FindOneAndUpdateOptions = {}) {
    this.denyClientWrite();
    this.denyDeskWrite("update");
    const coll = await this.raw();
    const before = await coll.findOne(await this.scope(filter), this.opts({}));
    if (!before) {
      if (!options.upsert) return null;
      const res = await coll.findOneAndUpdate(await this.scope(filter), this.touchUpsert(update), this.opts({ ...options, returnDocument: "after" }));
      if (res && touchesInputs(this.spec(), update)) await refreshDerived(this.name, [res._id]);
      if (res) {
        await this.check(res);
        await this.logSync([], [res]);
      }
      return res;
    }
    await this.checkUpdate(update, before);
    const after = await coll.findOneAndUpdate({ $and: [await this.scope(filter), { _id: before._id }] } as Filter<T>, this.touch(update), this.opts({ ...options, returnDocument: "after" }));
    if (!after) throw Errors.conflict("The record changed while you were saving it. Refresh and try again.");
    if (touchesInputs(this.spec(), update)) await refreshDerived(this.name, [before._id]);
    await this.logSync([before], [after]);
    return options.returnDocument === "before" ? before : after;
  }

  async deleteOne(filter: Filter<T>, options?: DeleteOptions) {
    this.denyClientWrite();
    this.denyDeskWrite("delete");
    if (this.spec().appendOnly) throw new Error(`${this.name} is append-only`);
    return (await this.raw()).deleteOne(await this.scope(filter), this.opts(options));
  }

  async deleteMany(filter: Filter<T>, options?: DeleteOptions) {
    this.denyClientWrite();
    this.denyDeskWrite("delete");
    if (this.spec().appendOnly) throw new Error(`${this.name} is append-only`);
    return (await this.raw()).deleteMany(await this.scope(filter), this.opts(options));
  }

  /** Bulk writes are system-only (seeding, telemetry ingestion); they bypass sync logging. */
  async bulkWrite(ops: AnyBulkWriteOperation<T>[]) {
    this.denyClientWrite();
    if (this.mode !== "system") throw new Error("bulkWrite is only available through sys()");
    if (!ops.length) return null;
    return (await this.raw()).bulkWrite(ops, this.opts({ ordered: false }));
  }

  private touchUpsert(update: UpdateFilter<T> | Document[]) {
    const u = this.touch(update);
    if (Array.isArray(u)) return u;
    const spec = this.spec();
    const onInsert: Record<string, unknown> = { ...(spec.defaults?.() ?? {}), ...(spec.timestamps ? { createdAt: new Date() } : {}), ...((u as { $setOnInsert?: Document }).$setOnInsert ?? {}) };
    const set = (u as { $set?: Document }).$set ?? {};
    for (const k of Object.keys(set)) delete onInsert[k];
    return { ...u, $setOnInsert: onInsert } as UpdateFilter<T>;
  }

  // sync change log

  private syncEnabled(): boolean {
    return !!this.spec().sync;
  }

  private async logSync(before: Document[], after: Document[]) {
    const sync = this.spec().sync;
    if (!sync) return;
    const beforeById = new Map(before.map((b) => [String(b._id), b]));
    const changes: SyncChange[] = [];
    for (const n of after) {
      const o = beforeById.get(String(n._id));
      if (!sync.onlyDependents) {
        const vendorOf = (d: Document): string | null =>
          sync.vendorMode === "vendorId" ? ((d.vendorId as string | null) ?? null) : sync.vendorMode === "self" ? String(d._id) : null;
        const newVendor = vendorOf(n);
        if (o) {
          const oldVendor = vendorOf(o);
          if (oldVendor !== newVendor) changes.push({ tenantId: String(o.tenantId), entity: sync.entity, entityId: String(o._id), op: "delete", vendorId: oldVendor, tenantWide: sync.wide });
        }
        const op = n.deletedAt ? "delete" : n.isCurrent === false || n.isCurrent === 0 ? "delete" : "upsert";
        changes.push({ tenantId: String(n.tenantId), entity: sync.entity, entityId: String(n._id), op, vendorId: newVendor, tenantWide: sync.wide });
      }
      for (const d of sync.dependents?.(n) ?? []) changes.push({ tenantId: String(n.tenantId), entity: d.entity, entityId: d.id, op: "upsert", vendorId: d.vendorId, tenantWide: d.wide });
    }
    await syncLogMany(changes);
  }
}

const SCOPE_FIELDS = ["tenantId", "vendorId", "userId"];

/** Whether an update may change a scope field (then every matched row is checked first). */
function touchesScopeFields(update: Document | Document[]): boolean {
  if (Array.isArray(update)) return true;
  const u = update as { $set?: Document; $unset?: Document; $rename?: Record<string, string> };
  return (
    (!!u.$set && SCOPE_FIELDS.some((f) => f in u.$set!)) ||
    (!!u.$unset && SCOPE_FIELDS.some((f) => f in u.$unset!)) ||
    (!!u.$rename && Object.entries(u.$rename).some(([from, to]) => SCOPE_FIELDS.includes(from) || SCOPE_FIELDS.includes(to)))
  );
}

function stripUndefined<T extends Document>(doc: T): T {
  return Object.fromEntries(Object.entries(doc).filter(([, v]) => v !== undefined)) as T;
}

/** Tenant/vendor-scoped access for the current caller (the old vms_app role under RLS). */
export function col<T extends Document = Doc>(name: string): ScopedCollection<T> {
  collectionSpec(name);
  return new ScopedCollection<T>(name, "scoped");
}

/** Unscoped access (the old table-owner / db.global() / worker role). Use only where the old code bypassed RLS. */
export function sys<T extends Document = Doc>(name: string): ScopedCollection<T> {
  collectionSpec(name);
  return new ScopedCollection<T>(name, "system");
}

// ── Sync change log (port of sync_log()) ─────────────────────────────────────────────────────

interface SyncChange {
  tenantId: string;
  entity: string;
  entityId: string;
  op: "upsert" | "delete";
  vendorId: string | null;
  tenantWide: boolean;
}

/**
 * Append changes, keeping their order. Sequence numbers are per tenant and increase in commit order
 * within a transaction: each tenant's block of numbers is reserved with one `$inc`, and the rows are
 * written with one insertMany (two round trips per tenant instead of two per change).
 */
export async function syncLogMany(changes: SyncChange[]): Promise<void> {
  if (!changes.length) return;
  const db = await database();
  const session = ambient.getStore();
  const opts = session ? { session } : {};
  const counts = new Map<string, number>();
  for (const c of changes) counts.set(c.tenantId, (counts.get(c.tenantId) ?? 0) + 1);
  const next = new Map<string, number>();
  for (const [tenantId, n] of counts) {
    const counter = await db
      .collection<{ _id: string; seq: number }>("sync_counters")
      .findOneAndUpdate({ _id: tenantId }, { $inc: { seq: n } }, { upsert: true, returnDocument: "after", ...opts });
    next.set(tenantId, counter!.seq - n + 1);
  }
  const changedAt = new Date();
  await db.collection("sync_change_log").insertMany(
    changes.map((c) => {
      const seq = next.get(c.tenantId)!;
      next.set(c.tenantId, seq + 1);
      return { ...c, seq, changedAt };
    }),
    { ...opts, ordered: true },
  );
}

/** Append one change for a tenant. */
export async function syncLog(tenantId: string, entity: string, entityId: string, op: "upsert" | "delete", vendorId: string | null, tenantWide: boolean) {
  await syncLogMany([{ tenantId, entity, entityId, op, vendorId, tenantWide }]);
}

// ── Error helpers (port of common/pg-errors.ts) ──────────────────────────────────────────────

/** Duplicate key on a unique index (old SQLSTATE 23505). */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof MongoServerError && err.code === 11000;
}

/**
 * An error as it may be logged: a duplicate-key error carries the duplicated values (emails,
 * phone numbers, references) in its message and keyValue, so only its index name is kept.
 */
export function loggable(err: unknown): unknown {
  if (isUniqueViolation(err)) return { name: "MongoServerError", code: 11000, index: constraintName(err) ?? "unknown" };
  return err;
}

/** Name of the unique index that was violated, when reported. */
export function constraintName(err: unknown): string | undefined {
  if (!(err instanceof MongoServerError)) return undefined;
  return err.message.match(/index: (\S+)/)?.[1];
}

export { Errors };
