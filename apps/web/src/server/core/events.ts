import "server-only";
import { uuidv7 } from "@vms/domain";
import { type DataMode, requestContext } from "./context";
import { afterCommit, database, loggable, sys } from "./mongo";

// Port of EventsService (transactional outbox) + the BullMQ relay/consumers.
// Events are written to event_outbox inside the caller's transaction. After the transaction
// commits they are dispatched in-process to the registered consumers; each consumer records the
// event id in processed_events so a re-dispatch (housekeeping retry) is applied once.

export interface DomainEventInput {
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  vendorId?: string | null;
  schemaVersion?: number;
  causationId?: string;
  tenantId?: string | null;
}

export interface DomainEventEnvelope {
  eventId: string;
  type: string;
  version: number;
  tenantId: string | null;
  vendorId: string | null;
  aggregate: { type: string; id: string };
  occurredAt: string;
  recordedAt: string;
  actorId: string | null;
  correlationId: string | null;
  causationId: string | null;
  payload: Record<string, unknown>;
}

type Consumer = { name: string; handles: (type: string) => boolean; handle: (e: DomainEventEnvelope) => Promise<void> };
const consumers: Consumer[] = [];

/** Register an event consumer (the old worker consumers). `handles` filters event types. */
export function onDomainEvent(name: string, handles: (type: string) => boolean, handle: (e: DomainEventEnvelope) => Promise<void>): void {
  if (!consumers.some((c) => c.name === name)) consumers.push({ name, handles, handle });
}

export const eventsService = {
  /** Write the event in the current transaction; it is dispatched after commit. */
  async emit(event: DomainEventInput): Promise<string> {
    const ctx = requestContext.get();
    const id = uuidv7();
    const now = new Date();
    const row = {
      _id: id,
      id,
      tenantId: event.tenantId === undefined ? (ctx?.auth?.tenantId ?? null) : event.tenantId,
      type: event.type,
      schemaVersion: event.schemaVersion ?? 1,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      vendorId: event.vendorId ?? null,
      payload: event.payload,
      actorId: ctx?.auth?.system ? null : (ctx?.auth?.userId ?? null),
      correlationId: ctx?.correlationId ?? null,
      causationId: event.causationId ?? null,
      occurredAt: now,
      recordedAt: now,
      publishedAt: null,
      attempts: 0,
      lastError: null,
    };
    await sys("event_outbox").insertOne(row);
    const mode: DataMode = ctx?.dataMode ?? "live";
    afterCommit(() => dispatch(id, mode));
    return id;
  },
};

function envelope(r: Record<string, unknown>): DomainEventEnvelope {
  return {
    eventId: String(r._id),
    type: String(r.type),
    version: Number(r.schemaVersion),
    tenantId: (r.tenantId as string | null) ?? null,
    vendorId: (r.vendorId as string | null) ?? null,
    aggregate: { type: String(r.aggregateType), id: String(r.aggregateId) },
    occurredAt: (r.occurredAt as Date).toISOString(),
    recordedAt: (r.recordedAt as Date).toISOString(),
    actorId: (r.actorId as string | null) ?? null,
    correlationId: (r.correlationId as string | null) ?? null,
    causationId: (r.causationId as string | null) ?? null,
    payload: r.payload as Record<string, unknown>,
  };
}

/** Deliver one outbox event to every interested consumer, exactly once per consumer. */
export async function dispatch(eventId: string, mode: DataMode): Promise<void> {
  const db = await database(mode);
  const row = await db.collection("event_outbox").findOne({ _id: eventId as never });
  if (!row) return;
  const e = envelope(row);
  let failed: string | null = null;
  for (const c of consumers) {
    if (!c.handles(e.type)) continue;
    const key = `${c.name}:${e.eventId}`;
    const already = await db.collection("processed_events").findOne({ _id: key as never });
    if (already) continue;
    try {
      await requestContext.run({ correlationId: e.correlationId ?? e.eventId, ip: null, userAgent: null, auth: null, dataMode: mode }, () => c.handle(e));
      await db.collection("processed_events").insertOne({ _id: key as never, consumer: c.name, eventId: e.eventId, processedAt: new Date() });
    } catch (err) {
      failed = err instanceof Error ? err.message : String(err);
      console.error(`Event consumer ${c.name} failed for ${e.type} ${e.eventId}`, loggable(err));
    }
  }
  await db
    .collection("event_outbox")
    .updateOne({ _id: eventId as never }, failed ? { $inc: { attempts: 1 }, $set: { lastError: failed } } : { $set: { publishedAt: new Date() }, $inc: { attempts: 1 } });
}

/** Retry events that were not fully delivered (crash between commit and dispatch). Run by the scheduler. */
export async function relayPendingEvents(mode: DataMode, deadline = Infinity): Promise<number> {
  const db = await database(mode);
  const pending = await db
    .collection("event_outbox")
    .find({ publishedAt: null, attempts: { $lt: 10 }, recordedAt: { $lt: new Date(Date.now() - 30_000) } }, { sort: { recordedAt: 1 }, limit: 200 })
    .toArray();
  let relayed = 0;
  for (const r of pending) {
    if (Date.now() >= deadline) break;
    await dispatch(String(r._id), mode);
    relayed++;
  }
  return relayed;
}
