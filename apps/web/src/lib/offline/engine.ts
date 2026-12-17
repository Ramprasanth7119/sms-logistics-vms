"use client";

import type { QueryClient } from "@tanstack/react-query";
import { type MeResponse, type ProblemDetails, SYNC_ENTITIES, type SyncEntity, type SyncMutationResult, type SyncPullResponse, type SyncPushResponse } from "@vms/contracts";
import { todayIn } from "@vms/domain";
import { toast } from "sonner";
import { create } from "zustand";
import { api, ApiError, isNetworkError, type OfflineHandler, setOfflineHandler } from "@/lib/api/client";
import { familiesFor } from "@/lib/api/keys";
import { describe, toCommand } from "./commands";
import { dbName, OfflineDb, type OutboxItem } from "./db";
import { resolveLocal } from "./local-api";
import { applyOutbox, buildSnapshot, derive, type Snapshot } from "./model";

export interface SyncStatus {
  /** The server was reachable at the last attempt. */
  online: boolean;
  syncing: boolean;
  /** The first full download has completed: screens can work offline. */
  ready: boolean;
  lastSyncAt: number | null;
  /** Changes waiting to be sent. */
  pending: number;
  /** Changes that need the user: conflicts and rejections. */
  attention: number;
  error: string | null;
}

export const useSyncStatus = create<SyncStatus>(() => ({
  online: true,
  syncing: false,
  ready: false,
  lastSyncAt: null,
  pending: 0,
  attention: 0,
  error: null,
}));

const PULL_LIMIT = 500;
const PUSH_BATCH = 100;
const MAX_ATTEMPTS = 10;
const POLL_MS = 30_000;

/** Exponential backoff with jitter: about 2 s, 4 s, 8 s … capped at 5 minutes. */
export function backoffMs(attempts: number, random = Math.random): number {
  const base = Math.min(2_000 * 2 ** Math.max(0, attempts - 1), 300_000);
  return Math.round(base * (0.5 + random()));
}

/**
 * Pick what to send: at most one change per chain (record), oldest first, skipping chains that
 * are waiting on a conflict or rejection and changes still backing off.
 */
export function nextBatch(items: OutboxItem[], now: number, max = PUSH_BATCH): OutboxItem[] {
  const held = new Set(items.filter((i) => i.status !== "pending").map((i) => i.chainKey));
  const seen = new Set<string>();
  const batch: OutboxItem[] = [];
  for (const item of [...items].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))) {
    if (item.status !== "pending") continue;
    const first = !seen.has(item.chainKey);
    seen.add(item.chainKey);
    if (!first || held.has(item.chainKey) || item.nextAttemptAt > now) continue;
    batch.push(item);
    if (batch.length >= max) break;
  }
  return batch;
}

/**
 * Keeps a copy of the user's records on the device, sends changes made offline, and answers
 * requests from the device when the server cannot be reached.
 */
export class SyncEngine implements OfflineHandler {
  readonly db: OfflineDb;
  private version = 0;
  private cached: { version: number; today: string; snapshot: Promise<Snapshot> } | null = null;
  private running = false;
  private again = false;
  private networkDown = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private readonly channel: BroadcastChannel | null;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly me: MeResponse,
    private readonly queryClient: QueryClient | null,
    name = dbName(me.tenant!.id, me.user.id),
  ) {
    this.db = new OfflineDb(name);
    this.channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(name) : null;
    if (this.channel) this.channel.onmessage = (e: MessageEvent<{ entities?: SyncEntity[] }>) => void this.changed(e.data?.entities ?? SYNC_ENTITIES, false);
  }

  // ── lifecycle ──

  async start(): Promise<void> {
    await this.db.open();
    await this.refreshStatus();
    if (typeof window !== "undefined") {
      const online = () => this.schedule(0);
      const visible = () => document.visibilityState === "visible" && this.schedule(0);
      window.addEventListener("online", online);
      document.addEventListener("visibilitychange", visible);
      this.cleanup.push(() => window.removeEventListener("online", online), () => document.removeEventListener("visibilitychange", visible));
      this.poll = setInterval(() => document.visibilityState === "visible" && this.schedule(0), POLL_MS);
    }
    this.schedule(0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.poll) clearInterval(this.poll);
    this.cleanup.forEach((f) => f());
    this.channel?.close();
    this.db.close();
  }

  schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.syncNow(), delayMs);
  }

  // ── local view ──

  private today(): string {
    return todayIn(this.me.tenant?.timezone ?? "Asia/Kolkata");
  }

  /** Server records with pending changes applied, for today's date. Cached until something changes. */
  view(): Promise<Snapshot> {
    const today = this.today();
    if (this.cached && this.cached.version === this.version && this.cached.today === today) return this.cached.snapshot;
    const snapshot = (async () => {
      const [records, outbox] = await Promise.all([this.db.records.toArray(), this.db.outbox.toArray()]);
      return derive(applyOutbox(buildSnapshot(records), outbox), today);
    })();
    this.cached = { version: this.version, today, snapshot };
    return snapshot;
  }

  /**
   * Local data changed (here or in another tab): refresh counts and the screens that show these
   * record types. No record changed (only the queue): counts only.
   */
  private async changed(entities: Iterable<SyncEntity>, broadcast = true): Promise<void> {
    const list = [...new Set(entities)];
    this.version += 1;
    if (broadcast) this.channel?.postMessage({ entities: list });
    await this.refreshStatus();
    const tenant = this.me.tenant?.id;
    if (!this.queryClient || !tenant) return;
    for (const family of familiesFor(list)) void this.queryClient.invalidateQueries({ queryKey: [tenant, family] });
  }

  private async refreshStatus(): Promise<void> {
    if (this.stopped) return;
    const [pending, attention, ready, lastSyncAt] = await Promise.all([
      this.db.outbox.where("status").equals("pending").count(),
      this.db.outbox.where("status").anyOf("conflict", "rejected").count(),
      this.db.getMeta<boolean>("ready"),
      this.db.getMeta<number>("lastSyncAt"),
    ]);
    useSyncStatus.setState({ pending, attention, ready: !!ready, lastSyncAt: lastSyncAt ?? null });
  }

  // ── OfflineHandler: used by api() ──

  preferLocal(): boolean {
    const s = useSyncStatus.getState();
    return s.ready && (!s.online || s.pending > 0);
  }

  async read(path: string, query: Record<string, string>): Promise<unknown> {
    if (!useSyncStatus.getState().ready) return undefined;
    const perms = new Set(this.me.permissions);
    return resolveLocal(await this.view(), path, query, { today: this.today(), can: (p) => perms.has(p) });
  }

  async write(method: string, path: string, body: unknown, mustQueue: boolean): Promise<unknown> {
    const command = toCommand(method, path, body);
    if (!command || !useSyncStatus.getState().ready) return undefined;
    const fileId = command.payload.fileId;
    const blob = typeof fileId === "string" ? await this.db.blobs.get(fileId) : undefined;
    const behind = (await this.db.outbox.where("chainKey").equals(command.chainKey).count()) > 0;
    if (!mustQueue && !behind && !blob && useSyncStatus.getState().online) return undefined;

    const before = await this.view();
    const target =
      command.command === "document.create"
        ? (command.payload.ownerType === "vehicle" ? before.vehicle : command.payload.ownerType === "driver" ? before.driver : before.vendor).has(String(command.payload.ownerId))
        : command.command === "document.renew"
          ? before.document.has(String(command.payload.documentId))
          : command.command === "trip.create"
            ? before.vendor.has(String(command.payload.vendorId))
            : command.command === "fuel.create"
              ? true
            : before[command.entity].has(command.entityId);
    // Without the record on the device the change cannot be shown or checked: report the network error.
    if (!target) return undefined;

    await this.db.outbox.add({
      mutationId: crypto.randomUUID(),
      ...command,
      payload: blob ? { ...command.payload, fileName: blob.name } : command.payload,
      occurredAt: new Date().toISOString(),
      label: describe(command, before),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      ...(blob ? { blobId: blob.id } : {}),
    });
    await this.changed([command.entity]);
    if (!behind) toast.info("Saved on this device", { description: "It will be sent to the server when the connection is back.", id: "offline-saved" });
    this.schedule(300);
    return (await this.view())[command.entity].get(command.entityId);
  }

  networkFailed(): void {
    if (this.networkDown) return;
    this.networkDown = true;
    useSyncStatus.setState({ online: false });
  }

  networkOk(): void {
    if (!this.networkDown) return;
    this.networkDown = false;
    useSyncStatus.setState({ online: true });
    this.schedule(0); // back online: send what was queued
  }

  /** Keep a file chosen offline until it can be uploaded; returns the id to use as fileId. */
  async queueFile(ownerType: string, ownerId: string, file: File): Promise<string> {
    const id = crypto.randomUUID();
    await this.db.blobs.put({ id, ownerType, ownerId, file, name: file.name, type: file.type });
    return id;
  }

  // ── synchronization ──

  async syncNow(): Promise<void> {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    useSyncStatus.setState({ syncing: true });
    try {
      const run = async () => {
        await this.push();
        await this.pull();
      };
      // One tab syncs at a time; the others see its writes through IndexedDB and the broadcast channel.
      if (typeof navigator !== "undefined" && "locks" in navigator) {
        await navigator.locks.request(`sync:${this.db.name}`, { ifAvailable: true }, async (lock) => (lock ? run() : undefined));
      } else {
        await run();
      }
      useSyncStatus.setState({ error: null });
    } catch (err) {
      if (isNetworkError(err)) this.networkFailed();
      else if (err instanceof ApiError && err.status === 401) useSyncStatus.setState({ error: "Sign in again to sync." });
      else useSyncStatus.setState({ error: err instanceof Error ? err.message : "Sync failed" });
    } finally {
      this.running = false;
      if (!this.stopped) {
        useSyncStatus.setState({ syncing: false });
        await this.refreshStatus();
        if (this.again) {
          this.again = false;
          this.schedule(0);
        } else {
          // Wake up for the next change that is backing off.
          const next = (await this.db.outbox.where("status").equals("pending").toArray()).map((i) => i.nextAttemptAt).filter((t) => t > Date.now());
          if (next.length) this.schedule(Math.min(...next) - Date.now());
        }
      }
    }
  }

  /** Send queued changes, one per record per round so that each builds on the server's result for the previous one. */
  async push(): Promise<void> {
    for (let round = 0; round < 50; round++) {
      const batch = nextBatch(await this.db.outbox.toArray(), Date.now());
      if (!batch.length) return;
      for (const item of batch) await this.uploadBlob(item);
      const { results } = await api<SyncPushResponse>("/sync/push", {
        method: "POST",
        online: true,
        body: { mutations: batch.map(({ mutationId, command, entityId, payload, occurredAt }) => ({ mutationId, command, entityId, payload: stripLocal(payload), occurredAt })) },
      });
      for (const result of results) {
        const item = batch.find((b) => b.mutationId === result.mutationId);
        if (item) await this.settle(item, result);
      }
      await this.changed([...batch.map((b) => b.entity), ...results.flatMap((r) => (r.entity ? [r.entity] : []))]);
    }
  }

  private async uploadBlob(item: OutboxItem): Promise<void> {
    if (!item.blobId) return;
    const blob = await this.db.blobs.get(item.blobId);
    if (!blob) return;
    const { uploadFile } = await import("@/lib/upload");
    const uploaded = await uploadFile(blob.ownerType, blob.ownerId, new File([blob.file], blob.name, { type: blob.type }));
    item.payload = { ...item.payload, fileId: uploaded.id };
    delete item.blobId;
    await this.db.transaction("rw", this.db.outbox, this.db.blobs, async () => {
      await this.db.outbox.update(item.seq!, { payload: item.payload, blobId: undefined });
      await this.db.blobs.delete(blob.id);
    });
  }

  private async settle(item: OutboxItem, result: SyncMutationResult): Promise<void> {
    const db = this.db;
    const record = result.record as { id: string; version?: number } | undefined;
    await db.transaction("rw", db.outbox, db.records, async () => {
      if (record && result.entity) await db.records.put({ entity: result.entity, id: record.id, record: record as Record<string, unknown> });
      switch (result.status) {
        case "accepted": {
          await db.outbox.delete(item.seq!);
          // Later changes to the same record were made on top of this one: they now build on the server's version.
          if (record?.version !== undefined) {
            const later = await db.outbox.where("chainKey").equals(item.chainKey).toArray();
            for (const next of later) {
              if ((next.seq ?? 0) > (item.seq ?? 0) && typeof next.payload.version === "number") {
                await db.outbox.update(next.seq!, { payload: { ...next.payload, version: record.version } });
              }
            }
          }
          return;
        }
        case "conflict":
        case "rejected":
          await db.outbox.update(item.seq!, { status: result.status, problem: result.problem, serverRecord: result.record });
          return;
        case "retryable": {
          const attempts = item.attempts + 1;
          if (attempts >= MAX_ATTEMPTS) {
            await db.outbox.update(item.seq!, { status: "rejected", attempts, problem: gaveUp(result.problem) });
          } else {
            await db.outbox.update(item.seq!, { attempts, nextAttemptAt: Date.now() + backoffMs(attempts), problem: result.problem });
          }
          return;
        }
        case "blocked":
          return; // not attempted; sent again in the next round
      }
    });
  }

  /** Download changes since the last cursor. Starts over when the server asks, or when the user's access changed. */
  async pull(): Promise<void> {
    let cursor = (await this.db.getMeta<number>("cursor")) ?? 0;
    let scopeHash = await this.db.getMeta<string>("scopeHash");
    let restarted = false;
    for (let page = 0; page < 1000; page++) {
      const res = await api<SyncPullResponse>("/sync/pull", { online: true, query: { cursor, limit: PULL_LIMIT } });
      if ((res.resync || (scopeHash !== undefined && res.scopeHash !== scopeHash)) && !restarted) {
        restarted = true;
        await this.db.transaction("rw", this.db.records, this.db.meta, async () => {
          await this.db.records.clear();
          await this.db.meta.bulkPut([
            { key: "cursor", value: 0 },
            { key: "scopeHash", value: res.scopeHash },
            { key: "ready", value: false },
          ]);
        });
        cursor = 0;
        scopeHash = res.scopeHash;
        await this.changed(SYNC_ENTITIES);
        continue;
      }
      await this.db.transaction("rw", this.db.records, this.db.meta, async () => {
        for (const c of res.changes) {
          if (c.op === "upsert") await this.db.records.put({ entity: c.entity, id: c.id, record: c.record as Record<string, unknown> });
          else await this.db.records.delete([c.entity, c.id]);
        }
        await this.db.meta.bulkPut([
          { key: "cursor", value: res.cursor },
          { key: "scopeHash", value: res.scopeHash },
          ...(res.hasMore ? [] : [{ key: "ready", value: true }, { key: "lastSyncAt", value: Date.now() }]),
        ]);
      });
      cursor = res.cursor;
      scopeHash = res.scopeHash;
      if (res.changes.length || restarted) await this.changed(restarted ? SYNC_ENTITIES : res.changes.map((c) => c.entity));
      if (!res.hasMore) {
        await this.refreshStatus();
        return;
      }
    }
  }

  // ── Sync Center actions ──

  /** Send again: a new mutation id, since the server remembers the outcome of the old one. */
  async retry(seq: number): Promise<void> {
    await this.db.outbox.update(seq, { mutationId: crypto.randomUUID(), status: "pending", attempts: 0, nextAttemptAt: 0, problem: undefined, serverRecord: undefined });
    await this.changed([]);
    this.schedule(0);
  }

  /** Apply my change on top of the server's current version. */
  async keepMine(seq: number): Promise<void> {
    const item = await this.db.outbox.get(seq);
    const serverVersion = (item?.serverRecord as { version?: number } | undefined)?.version;
    if (!item || serverVersion === undefined) return;
    await this.db.outbox.update(seq, {
      payload: { ...item.payload, version: serverVersion },
      mutationId: crypto.randomUUID(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      problem: undefined,
      serverRecord: undefined,
    });
    await this.changed([item.entity]);
    this.schedule(0);
  }

  async discard(seq: number): Promise<void> {
    const item = await this.db.outbox.get(seq);
    if (!item) return;
    await this.db.transaction("rw", this.db.outbox, this.db.blobs, async () => {
      await this.db.outbox.delete(seq);
      if (item.blobId) await this.db.blobs.delete(item.blobId);
    });
    await this.changed([item.entity]);
  }
}

/** Fields kept only for display on the device. */
function stripLocal(payload: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...payload };
  delete rest.fileName;
  return rest;
}

function gaveUp(problem?: ProblemDetails): ProblemDetails {
  return {
    type: "about:blank",
    title: "Could not be synced",
    status: problem?.status ?? 500,
    code: problem?.code ?? "internal_error",
    detail: "The server could not apply this change after several attempts. Try again later or discard it.",
  };
}

// ── the engine for the signed-in user ──

let current: SyncEngine | null = null;

export function getSyncEngine(): SyncEngine | null {
  return current;
}

export async function startSync(me: MeResponse, queryClient: QueryClient): Promise<SyncEngine | null> {
  if (!me.tenant || typeof indexedDB === "undefined") return null;
  const name = dbName(me.tenant.id, me.user.id);
  if (current?.db.name === name) return current;
  stopSync();
  const engine = new SyncEngine(me, queryClient, name);
  current = engine;
  setOfflineHandler(engine);
  await engine.start();
  return engine;
}

export function stopSync(): void {
  if (!current) return;
  current.stop();
  setOfflineHandler(null);
  current = null;
  useSyncStatus.setState({ online: true, syncing: false, ready: false, lastSyncAt: null, pending: 0, attention: 0, error: null });
}
