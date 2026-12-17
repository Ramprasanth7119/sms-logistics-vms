import type { ClientSession, Db, Document, Filter, FindOptions, MongoClient } from "mongodb";
import { collectionSpec, derivedFields } from "../core/mongo";
import { type FieldSpec, TABLES, type TableName } from "./tables";

// Thin layer over the native driver for the seed. The old seed relied on PostgreSQL to fill column
// defaults, nulls and numeric scales; doc() does that from the frozen schema in tables.ts, so the
// documents look exactly like rows the ported services write (see PORTING.md, "Documents").

export type Row = Record<string, unknown>;
/** Seed documents use string ids (UUIDv7 or composite keys), never ObjectId. */
export type SeedDoc = Document & { _id: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

/** numeric(p, s) as PostgreSQL returns it: a decimal string with exactly `scale` digits (half away from zero). */
export function toNumeric(value: unknown, scale: number): string {
  const s = typeof value === "number" ? (Number.isInteger(value) ? String(value) : value.toFixed(Math.max(scale + 2, 6))) : String(value).trim();
  if (!DECIMAL.test(s)) throw new Error(`Not a decimal value: ${String(value)}`);
  const negative = s.startsWith("-");
  const [int, frac = ""] = (negative ? s.slice(1) : s).split(".");
  let digits = BigInt(int! + frac.padEnd(scale, "0").slice(0, scale));
  if (frac.length > scale && Number(frac[scale]) >= 5) digits += BigInt(1);
  const str = digits.toString().padStart(scale + 1, "0");
  const out = scale ? `${str.slice(0, -scale)}.${str.slice(-scale)}` : str;
  return negative && /[1-9]/.test(out) ? `-${out}` : out;
}

function convert(table: string, key: string, [type]: FieldSpec, value: unknown): unknown {
  if (value === null) return null;
  if (type.startsWith("num:")) return toNumeric(value, Number(type.slice(4)));
  switch (type) {
    case "date": {
      const s = value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
      if (!DATE.test(s)) throw new Error(`${table}.${key}: not a date: ${s}`);
      return s;
    }
    case "ts":
      return value instanceof Date ? value : new Date(value as string);
    case "int":
    case "float":
      return Number(value);
    case "uuid":
      return String(value);
    default:
      return value;
  }
}

function clone<T>(v: T): T {
  return v !== null && typeof v === "object" ? (structuredClone(v) as T) : v;
}

/** The `_id` of a row: the id, or the primary-key columns joined with ":" (timestamps as ISO strings). */
export function idOf(table: TableName, doc: Row): string {
  return TABLES[table].pk.map((k) => (doc[k] instanceof Date ? (doc[k] as Date).toISOString() : String(doc[k]))).join(":");
}

/** Build the document for an INSERT: every column present, defaults applied, types normalized. */
export function doc(table: TableName, values: Row, now: Date = new Date()): Document {
  const spec = TABLES[table].fields as Record<string, FieldSpec>;
  for (const k of Object.keys(values)) {
    if (!(k in spec) && values[k] !== undefined) throw new Error(`${table}.${k} is not a column`);
  }
  const out: Document = { _id: "" };
  for (const [key, field] of Object.entries(spec)) {
    let v = values[key];
    if (v === undefined) {
      const [, nullable, def] = field;
      if (def === "@now") v = now;
      else if (def !== undefined) v = clone(def);
      else if (nullable) v = null;
      else throw new Error(`${table}.${key} is required`);
    }
    out[key] = convert(table, key, field, v);
  }
  out._id = idOf(table, out);
  // Fields a ported module added on top of the old columns (e.g. an explicit flag for an exclusion
  // constraint) come from its collection defaults, when the module is loaded.
  try {
    const extra = collectionSpec(table).defaults?.() ?? {};
    for (const [k, v] of Object.entries(extra)) if (!(k in out)) out[k] = v;
  } catch {
    // collection not registered in this process: the Drizzle columns are the whole document
  }
  return out;
}

const CHUNK = 500;

/** The seed's view of one database, optionally inside a transaction. */
export class SeedDb {
  constructor(
    readonly client: MongoClient,
    readonly db: Db,
    readonly session?: ClientSession,
    readonly now: Date = new Date(),
  ) {}

  private opts<T extends object>(o?: T): T & { session?: ClientSession } {
    return { ...(o ?? ({} as T)), ...(this.session ? { session: this.session } : {}) };
  }

  collection(name: string) {
    return this.db.collection<SeedDoc>(name);
  }

  /** Run `fn` in one transaction (the old db.transaction()). The callback may be retried, so keep its state inside it. */
  async transaction<T>(fn: (tx: SeedDb) => Promise<T>): Promise<T> {
    if (this.session) return fn(this);
    const session = this.client.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await fn(new SeedDb(this.client, this.db, session, this.now));
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /** INSERT … VALUES: returns the stored documents. */
  async insert(table: TableName, rows: Row | Row[]): Promise<Document[]> {
    const docs = (Array.isArray(rows) ? rows : [rows]).map((r) => doc(table, r, this.now));
    for (let i = 0; i < docs.length; i += CHUNK) await this.collection(table).insertMany((docs as SeedDoc[]).slice(i, i + CHUNK), this.opts({ ordered: true }));
    await this.derive(table, { _id: { $in: docs.map((d) => d._id) } });
    return docs;
  }

  /** Re-apply the collection's derived fields (see CollectionSpec.derived) to the rows matching `filter`. */
  private async derive(table: string, filter: Filter<SeedDoc>): Promise<void> {
    const d = derivedFields(table);
    if (!d) return;
    await this.collection(table).updateMany(filter, [{ $set: d.set }], this.opts({}));
  }

  /** INSERT … ON CONFLICT DO NOTHING (on the primary key). Returns the number inserted. */
  async insertIgnore(table: TableName, rows: Row | Row[]): Promise<number> {
    const docs = (Array.isArray(rows) ? rows : [rows]).map((r) => doc(table, r, this.now));
    let inserted = 0;
    for (let i = 0; i < docs.length; i += CHUNK) {
      const ops = (docs as SeedDoc[]).slice(i, i + CHUNK).map((d) => ({ updateOne: { filter: { _id: d._id }, update: { $setOnInsert: d }, upsert: true } }));
      const res = await this.collection(table).bulkWrite(ops, this.opts({ ordered: false }));
      inserted += res.upsertedCount;
      if (res.upsertedCount) await this.derive(table, { _id: { $in: Object.values(res.upsertedIds) } });
    }
    return inserted;
  }

  async find<T extends Document = Document>(table: string, filter: Filter<SeedDoc> = {}, options: FindOptions = {}): Promise<T[]> {
    return (await this.collection(table).find(filter, this.opts<FindOptions>({ sort: { _id: 1 }, ...options })).toArray()) as unknown as T[];
  }

  async findOne<T extends Document = Document>(table: string, filter: Filter<SeedDoc>, options: FindOptions = {}): Promise<T | null> {
    return (await this.collection(table).findOne(filter, this.opts<FindOptions>({ sort: { _id: 1 }, ...options }))) as T | null;
  }

  async count(table: string, filter: Filter<SeedDoc>): Promise<number> {
    return this.collection(table).countDocuments(filter, this.opts({}));
  }

  /** UPDATE … SET: values are normalized like an insert; updatedAt is bumped (the set_updated_at trigger). */
  async update(table: TableName, filter: Filter<SeedDoc>, set: Row): Promise<number> {
    const spec = TABLES[table].fields as Record<string, FieldSpec>;
    const $set: Row = {};
    for (const [k, v] of Object.entries(set)) {
      if (!(k in spec)) throw new Error(`${table}.${k} is not a column`);
      $set[k] = convert(table, k, spec[k]!, v);
    }
    if ("updatedAt" in spec && !("updatedAt" in set)) $set.updatedAt = new Date();
    const touched = derivedFields(table)?.inputs.some((f) => f in $set) ? await this.collection(table).distinct("_id", filter, this.opts({})) : null;
    const res = await this.collection(table).updateMany(filter, { $set }, this.opts({}));
    if (touched?.length) await this.derive(table, { _id: { $in: touched } });
    return res.modifiedCount;
  }

  /** Reserve `n` numbers of a tenant counter; returns its value before (the import's range starts after it). */
  async reserveCounter(tenantId: string, key: string, n: number): Promise<number> {
    const d = doc("tenant_counters", { tenantId, key, value: 0 }, this.now);
    const before = await this.collection("tenant_counters").findOneAndUpdate(
      { _id: d._id },
      { $inc: { value: n }, $setOnInsert: { tenantId, key } },
      this.opts({ upsert: true, returnDocument: "before" }),
    );
    return Number(before?.value ?? 0);
  }

}

/** Small deterministic PRNG (mulberry32) so the demo data is identical on every seed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}

export type Rng = ReturnType<typeof rng>;

/** Per-tenant seed for a stage's PRNG (same formula as the old seed). */
export function tenantSeed(tenantId: string, mul: number, base: number): number {
  return [...tenantId].reduce((h, c) => (Math.imul(h, mul) + c.charCodeAt(0)) >>> 0, base);
}
