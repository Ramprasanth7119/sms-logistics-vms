import "server-only";
import { createHash } from "node:crypto";
import type { AuditLogItem, ListAuditLogsQuery, Page } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import type { Doc } from "./mongo";
import { requestContext } from "./context";
import { col, currentSession, database, sys } from "./mongo";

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

function digest(prev: string | null, r: Document): string {
  return createHash("sha256")
    .update(
      [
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
      ].join("|"),
      "utf8",
    )
    .digest("hex");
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

  /** Seq of the first row whose hash does not verify, or null when the chain is intact (audit_verify_chain). */
  async verifyChain(tenantId: string | null): Promise<number | null> {
    const rows = await sys("audit_logs").find({ tenantId }, { sort: { seq: 1 } }).toArray();
    let prev: string | null = null;
    for (const r of rows) {
      if ((r.prevHash ?? null) !== prev || r.hash !== digest(prev, r)) return r.seq as number;
      prev = r.hash as string;
    }
    return null;
  },
};
