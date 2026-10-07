import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";

export const auditLogItem = z.object({
  id: uuid,
  occurredAt: isoDateTime,
  actor: z.object({ type: z.string(), id: uuid.nullable(), name: z.string().nullable() }),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  correlationId: z.string().nullable(),
});
export type AuditLogItem = z.infer<typeof auditLogItem>;

export const listAuditLogsQuery = cursorPageQuery.extend({
  entityType: z.string().max(60).optional(),
  entityId: z.string().max(60).optional(),
  actorId: uuid.optional(),
  action: z.string().max(80).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
});
export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuery>;
