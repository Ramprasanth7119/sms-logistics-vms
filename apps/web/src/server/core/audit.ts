import "server-only";
import { createHash, createHmac } from "node:crypto";
import type { AuditLogItem, ListAuditLogsQuery, Page } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import type { Doc } from "./mongo";
import type { DataMode } from "./context";
import { requestContext } from "./context";
import { env } from "./env";
import { col, currentSession, database } from "./mongo";

// Port of apps/api/src/modules/audit/audit.service.ts plus the audit_logs_chain() trigger:
// rows are append-only and hash-chained per tenant (null tenant = platform chain).

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Defaults to the caller's tenant. Pass null for platform/anonymous events. */
  tenantId?: string | null;
  /** Override the actor (e.g. a sign-in attempt before the request is authenticated). */
  actor?: { type: "user" | "system" | "platform" | "anonymous"; id: string | null; name: string | null };
}

const SENSITIVE_KEY = /password|secret|token|hash|otp/i;

/** Remove secrets from snapshots before they are written to the (immutable) audit log. */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 6) return value ?? null;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  }
  return value;
}

/** Rows written with AUDIT_HMAC_KEY set carry this; older rows (no `alg`) are plain SHA-256. */
const HMAC = "hmac-sha256";

/** null when the row is keyed but there is no key to check it with. */
function digest(prev: string | null, r: Document): string | null {
  const keyed = r.alg === HMAC;
  const key = env().AUDIT_HMAC_KEY;
  if (keyed && !key) return null;
  const fields = [
    prev ?? "",
    r._id,
    r.tenantId ?? "",
    (r.occurredAt as Date).toISOString(),
    r.actorType,
    r.actorId ?? "",
    r.action,
    r.entityType,
    r.entityId ?? "",
    r.before == null ? "" : JSON.stringify(r.before),
    r.after == null ? "" : JSON.stringify(r.after),
  ];
  // The algorithm is part of a keyed row's hash, so it cannot be flipped back to plain SHA-256.
  return (keyed ? createHmac("sha256", key!).update([...fields, HMAC].join("|"), "utf8") : createHash("sha256").update(fields.join("|"), "utf8")).digest("hex");
}

export interface ChainCheck {
  /** tenant id, or "platform" */
  chain: string;
  rows: number;
  /** "ok"; "broken" (a row, or the chain head, does not match); "unverifiable" (keyed rows, no key set); "incomplete" (out of time) */
  status: "ok" | "broken" | "unverifiable" | "incomplete";
  /** seq of the first row that does not verify */
  brokenAt: number | null;
  reason: string | null;
}

export const auditService = {
  /** Append an audit entry inside the caller's transaction, so it commits or rolls back with the change. */
  async record(entry: AuditEntry): Promise<void> {
    const ctx = requestContext.get();
    const auth = ctx?.auth ?? null;
    const actor =
      entry.actor ??
      (auth?.system
        ? { type: "system" as const, id: null, name: auth.userName }
        : auth
          ? { type: auth.isPlatformAdmin && !auth.tenantId ? ("platform" as const) : ("user" as const), id: auth.userId, name: auth.userName }
          : { type: "system" as const, id: null, name: null });
    const tenantId = entry.tenantId === undefined ? (auth?.tenantId ?? null) : entry.tenantId;
    const chain = tenantId ?? "platform";

    // The chain counter serializes appends: two concurrent transactions conflict on it and one retries.
    const db = await database();
    const session = currentSession();
    const counter = await db
      .collection<{ _id: string; seq: number; hash: string | null }>("audit_chain")
      .findOneAndUpdate({ _id: chain }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "before", ...(session ? { session } : {}) });
    const prevHash = counter?.hash ?? null;
    const row: Document = {
      _id: uuidv7(),
      seq: (counter?.seq ?? 0) + 1,
      tenantId,
      occurredAt: new Date(),
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      before: entry.before === undefined ? null : redact(entry.before),
      after: entry.after === undefined ? null : redact(entry.after),
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      correlationId: ctx?.correlationId ?? null,
      prevHash,
      ...(env().AUDIT_HMAC_KEY ? { alg: HMAC } : {}),
    };
    row.id = row._id;
    row.hash = digest(prevHash, row);
    await db.collection("audit_logs").insertOne(row, session ? { session } : {});
    await db.collection("audit_chain").updateOne({ _id: chain as never }, { $set: { hash: row.hash } }, session ? { session } : {});
  },

  /** Tenant audit trail, newest first. Scoped to the caller's tenant. */
  async list(query: ListAuditLogsQuery): Promise<Page<AuditLogItem>> {
    const filter: Filter<Doc> = {};
    if (query.entityType) filter.entityType = query.entityType;
    if (query.entityId) filter.entityId = query.entityId;
    if (query.actorId) filter.actorId = query.actorId;
    if (query.action) filter.action = query.action;
    if (query.from || query.to) filter.occurredAt = { ...(query.from ? { $gte: new Date(query.from) } : {}), ...(query.to ? { $lte: new Date(query.to) } : {}) };
    if (query.cursor) {
      const seq = Number(query.cursor);
      if (Number.isSafeInteger(seq)) filter.seq = { $lt: seq };
    }
    const rows = await col("audit_logs").find(filter, { sort: { seq: -1 }, limit: query.limit + 1 }).toArray();
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((r) => ({
        id: String(r._id),
        occurredAt: (r.occurredAt as Date).toISOString(),
        actor: { type: r.actorType, id: r.actorId, name: r.actorName },
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        before: r.before,
        after: r.after,
        ip: r.ip,
        userAgent: r.userAgent,
        correlationId: r.correlationId,
      })),
      nextCursor: rows.length > query.limit ? String(page[page.length - 1]!.seq) : null,
    };
  },

  /**
   * Port of audit_verify_chain: walks one chain in order and checks each row's link and hash, then
   * that the chain head (audit_chain) points at the last row, so deleting the newest rows is caught
   * too. A plain SHA-256 row after a keyed one counts as tampering (a downgrade). Stops at `deadline`.
   */
  async verifyChain(tenantId: string | null, mode: DataMode = "live", deadline = Number.POSITIVE_INFINITY): Promise<ChainCheck> {
    const db = await database(mode);
    const chain = tenantId ?? "platform";
    const result = (status: ChainCheck["status"], rows: number, brokenAt: number | null = null, reason: string | null = null): ChainCheck => ({ chain, rows, status, brokenAt, reason });
    // The head first, then only the rows up to it: rows appended during the walk are left for the next check.
    const head = await db.collection<{ _id: string; seq: number; hash: string | null }>("audit_chain").findOne({ _id: chain });
    const headSeq = head?.seq ?? 0;
    const cursor = db.collection("audit_logs").find({ tenantId, seq: { $lte: headSeq } }, { sort: { seq: 1 } });
    let prev: string | null = null;
    let keyedSeen = false;
    let lastSeq = 0;
    let rows = 0;
    try {
      for await (const r of cursor) {
        if (Date.now() > deadline) return result("incomplete", rows);
        rows++;
        const seq = r.seq as number;
        if ((r.prevHash ?? null) !== prev) return result("broken", rows, seq, "link to the previous row does not match");
        if (keyedSeen && r.alg !== HMAC) return result("broken", rows, seq, "unkeyed row after keyed rows");
        keyedSeen ||= r.alg === HMAC;
        const expected = digest(prev, r);
        if (expected === null) return result("unverifiable", rows, null, "AUDIT_HMAC_KEY is not set");
        if (r.hash !== expected) return result("broken", rows, seq, "hash does not match the row");
        prev = r.hash as string;
        lastSeq = seq;
      }
    } finally {
      await cursor.close();
    }
    if (headSeq !== lastSeq || (head?.hash ?? null) !== prev) return result("broken", rows, lastSeq + 1, "rows after the last one found are missing");
    return result("ok", rows);
  },

  /** Every chain: one per tenant, plus the platform chain. */
  async verifyAllChains(mode: DataMode = "live", deadline = Number.POSITIVE_INFINITY): Promise<ChainCheck[]> {
    const db = await database(mode);
    const chains = await db.collection<{ _id: string }>("audit_chain").find({}, { projection: { _id: 1 } }).toArray();
    const out: ChainCheck[] = [];
    for (const { _id } of chains) {
      if (Date.now() > deadline) out.push({ chain: _id, rows: 0, status: "incomplete", brokenAt: null, reason: null });
      else out.push(await auditService.verifyChain(_id === "platform" ? null : _id, mode, deadline));
    }
    return out;
  },
};
