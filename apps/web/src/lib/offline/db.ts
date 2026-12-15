import type { ProblemDetails, SyncCommand, SyncEntity } from "@vms/contracts";
import Dexie, { type Table } from "dexie";

/** A server record kept on the device, exactly as the API returned it. */
export interface LocalRecord<T = Record<string, unknown>> {
  entity: SyncEntity;
  id: string;
  record: T;
}

/**
 * pending  – waiting to be sent (or waiting behind an earlier change to the same record)
 * conflict – the server changed the record meanwhile; the user decides
 * rejected – the server refused the change (permission, validation); the user discards or edits it
 */
export type OutboxStatus = "pending" | "conflict" | "rejected";

/** A change made on the device, queued until the server accepts it. */
export interface OutboxItem {
  seq?: number;
  mutationId: string;
  command: SyncCommand;
  entity: SyncEntity;
  entityId: string;
  /** Changes with the same key are sent one at a time, in order (see the sync engine). */
  chainKey: string;
  payload: Record<string, unknown>;
  occurredAt: string;
  /** Shown in the Sync Center, e.g. "Edit vehicle TN01AB1234". */
  label: string;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: number;
  problem?: ProblemDetails;
  /** For conflicts: the record as the server has it now. */
  serverRecord?: unknown;
  /** A file chosen offline, uploaded before the change is sent. */
  blobId?: string;
}

export interface QueuedBlob {
  id: string;
  ownerType: string;
  ownerId: string;
  file: Blob;
  name: string;
  type: string;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

/** One IndexedDB database per tenant and user, so a shared device never mixes organizations or people. */
export class OfflineDb extends Dexie {
  records!: Table<LocalRecord, [SyncEntity, string]>;
  outbox!: Table<OutboxItem, number>;
  meta!: Table<MetaRow, string>;
  blobs!: Table<QueuedBlob, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      records: "[entity+id], entity",
      outbox: "++seq, &mutationId, chainKey, status",
      meta: "&key",
      blobs: "&id",
    });
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.meta.get(key))?.value as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.meta.put({ key, value });
  }
}

export const DB_PREFIX = "vms-offline";

export function dbName(tenantId: string, userId: string): string {
  return `${DB_PREFIX}:${tenantId}:${userId}`;
}

/** Remove every offline database on this device (sign-out), except `keep` (another user's unsent changes). */
export async function deleteAllOfflineData(keep?: string | null): Promise<void> {
  const names = await Dexie.getDatabaseNames();
  await Promise.all(names.filter((n) => n.startsWith(`${DB_PREFIX}:`) && n !== keep).map((n) => Dexie.delete(n)));
}

/** Remove one user's offline database. */
export async function deleteOfflineData(name: string): Promise<void> {
  await Dexie.delete(name);
}
