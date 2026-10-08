import { Injectable } from "@nestjs/common";
import type { AuditLogItem, ListAuditLogsQuery, Page } from "@vms/contracts";
import { auditLogs, type Transaction } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, desc, eq, gte, lt, lte, type SQL } from "drizzle-orm";
import { requestContext } from "../../common/context/request-context";
import { DatabaseService } from "../../infra/database/database.service";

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

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  /** Append an audit entry inside the caller's transaction, so it commits or rolls back with the change. */
  async record(tx: Transaction, entry: AuditEntry): Promise<void> {
    const ctx = requestContext.get();
    const auth = ctx?.auth ?? null;
    const actor =
      entry.actor ??
      (auth?.system
        ? { type: "system" as const, id: null, name: auth.userName }
        : auth
        ? { type: auth.isPlatformAdmin && !auth.tenantId ? ("platform" as const) : ("user" as const), id: auth.userId, name: auth.userName }
        : { type: "system" as const, id: null, name: null });

    await tx.insert(auditLogs).values({
      id: uuidv7(),
      tenantId: entry.tenantId === undefined ? (auth?.tenantId ?? null) : entry.tenantId,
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
    });
  }

  /** Tenant audit trail, newest first. RLS limits rows to the caller's tenant. */
  async list(query: ListAuditLogsQuery): Promise<Page<AuditLogItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [];
      if (query.entityType) filters.push(eq(auditLogs.entityType, query.entityType));
      if (query.entityId) filters.push(eq(auditLogs.entityId, query.entityId));
      if (query.actorId) filters.push(eq(auditLogs.actorId, query.actorId));
      if (query.action) filters.push(eq(auditLogs.action, query.action));
      if (query.from) filters.push(gte(auditLogs.occurredAt, new Date(query.from)));
      if (query.to) filters.push(lte(auditLogs.occurredAt, new Date(query.to)));
      if (query.cursor) {
        const seq = Number(query.cursor);
        if (Number.isSafeInteger(seq)) filters.push(lt(auditLogs.seq, seq));
      }
      const rows = await tx
        .select()
        .from(auditLogs)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(auditLogs.seq))
        .limit(query.limit + 1);

      const page = rows.slice(0, query.limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          occurredAt: r.occurredAt.toISOString(),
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
    });
  }
}
