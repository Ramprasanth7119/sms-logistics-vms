import { Injectable } from "@nestjs/common";
import { eventOutbox, type Transaction } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { requestContext } from "../../common/context/request-context";

export interface DomainEventInput {
  /** Dotted event name, e.g. "user.invited". */
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  vendorId?: string | null;
  schemaVersion?: number;
  causationId?: string;
  /** Defaults to the caller's tenant. */
  tenantId?: string | null;
}

/** Envelope published to the queue by the outbox relay. */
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

export const DOMAIN_EVENTS_QUEUE = "domain-events";

/**
 * Transactional outbox writer: the event row is inserted in the same transaction as the state
 * change, so an event is published if and only if the change commits.
 */
@Injectable()
export class EventsService {
  async emit(tx: Transaction, event: DomainEventInput): Promise<string> {
    const ctx = requestContext.get();
    const id = uuidv7();
    await tx.insert(eventOutbox).values({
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
    });
    return id;
  }
}
