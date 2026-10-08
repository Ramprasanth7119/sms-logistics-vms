import "server-only";
import { createHash } from "node:crypto";
import {
  assignDriverRequest,
  documentInput,
  documentUpdate,
  driverUpdate,
  endAssignmentRequest,
  fuelTransactionInput,
  renewDocumentRequest,
  stopActionRequest,
  SYNC_ENTITIES,
  type SyncChange,
  type SyncCommand,
  type SyncEntity,
  type SyncMutation,
  type SyncMutationResult,
  type SyncPullResponse,
  type SyncStatusResponse,
  tripActionRequest,
  tripInput,
  tripUpdate,
  uuid,
  vehicleUpdate,
} from "@vms/contracts";
import type { Permission } from "@vms/permissions";
import { z, ZodError } from "zod";
import type { AuthContext } from "@/server/core/context";
import { AppError, Errors } from "@/server/core/errors";
import { col, sys, tx } from "@/server/core/mongo";
import { toProblem } from "@/server/core/router";
import { devicesService } from "@/server/modules/fleet/devices.service";
import { documentsService } from "@/server/modules/fleet/documents.service";
import { driversService } from "@/server/modules/fleet/drivers.service";
import { vehiclesService } from "@/server/modules/fleet/vehicles.service";
import { fuelService } from "@/server/modules/fuel/fuel.service";
import { branchesService } from "@/server/modules/master-data/branches.service";
import { customersService } from "@/server/modules/master-data/customers.service";
import { suppliersService } from "@/server/modules/master-data/suppliers.service";
import { vendorsService } from "@/server/modules/master-data/vendors.service";
import { tripsService } from "../trips/trips.service";

// Port of apps/api/src/modules/sync/sync.service.ts.

/** Permission needed to receive each record type; null = every user of the tenant. */
const READ_PERMISSION: Record<SyncEntity, Permission | null> = {
  vendor: "vendor.read",
  branch: null,
  customer: "customer.read",
  supplier: "supplier.read",
  vehicle: "vehicle.read",
  driver: "driver.read",
  device: "device.read",
  document: "document.read",
  trip: "trip.read",
  fuel: "fuel.read",
};

interface CommandSpec {
  permission: Permission;
  entity: SyncEntity;
  /** The existing record a conflict is reported against (null when the command creates one). */
  target(m: SyncMutation): string | null;
  run(actor: AuthContext, m: SyncMutation): Promise<unknown>;
}

type Outcome = Exclude<SyncMutationResult["status"], "blocked">;

interface MutationRow {
  _id: string;
  tenantId: string;
  mutationId: string;
  userId: string;
  command: string;
  entityId: string | null;
  status: string;
  result: unknown;
}

/**
 * Offline sync. Pull: records changed since the device's cursor, as recorded in sync_change_log
 * (written by core/mongo.ts for every synchronized collection), filtered by the change log's
 * visibility policy and the user's permissions. Push: commands queued on the device, applied
 * exactly once through the same service methods as the REST API.
 */
export class SyncService {
  private readonly commands: Record<SyncCommand, CommandSpec>;

  constructor() {
    const self = (m: SyncMutation) => m.entityId;
    this.commands = {
      "vehicle.update": {
        permission: "vehicle.update",
        entity: "vehicle",
        target: self,
        run: (actor, m) => vehiclesService.update(actor, m.entityId, vehicleUpdate.parse(m.payload)),
      },
      "vehicle.assignDriver": {
        permission: "vehicle.assign",
        entity: "vehicle",
        target: self,
        run: (actor, m) => {
          const input = assignDriverRequest.parse(m.payload);
          // The assignment starts when the user made it on the device, not when the device reconnected
          // (a device clock running ahead is capped at the server time).
          const startsAt = input.startsAt ?? new Date(Math.min(Date.parse(m.occurredAt), Date.now())).toISOString();
          return vehiclesService.assignDriver(actor, m.entityId, { ...input, startsAt });
        },
      },
      "vehicle.unassignDriver": {
        permission: "vehicle.assign",
        entity: "vehicle",
        target: self,
        run: (actor, m) => vehiclesService.unassignDriver(actor, m.entityId, endAssignmentRequest.parse(m.payload).reason ?? null),
      },
      "driver.update": {
        permission: "driver.update",
        entity: "driver",
        target: self,
        run: (actor, m) => driversService.update(actor, m.entityId, driverUpdate.parse(m.payload)),
      },
      "document.create": {
        permission: "document.manage",
        entity: "document",
        target: () => null,
        run: (actor, m) => documentsService.create(actor, { ...documentInput.parse(m.payload), id: m.entityId }),
      },
      "document.update": {
        permission: "document.manage",
        entity: "document",
        target: self,
        run: (actor, m) => documentsService.update(actor, m.entityId, documentUpdate.parse(m.payload)),
      },
      "document.renew": {
        // entityId is the new version; payload.documentId the version being replaced.
        permission: "document.manage",
        entity: "document",
        target: (m) => renewTarget(m),
        run: (actor, m) => documentsService.renew(actor, renewTarget(m), { ...renewDocumentRequest.parse(m.payload), newId: m.entityId }),
      },
      "trip.create": {
        permission: "trip.create",
        entity: "trip",
        target: () => null,
        run: (actor, m) => tripsService.create(actor, { ...tripInput.parse(m.payload), id: m.entityId }),
      },
      "trip.update": {
        permission: "trip.update",
        entity: "trip",
        target: self,
        run: (actor, m) => tripsService.update(actor, m.entityId, tripUpdate.parse(m.payload)),
      },
      "trip.action": {
        // The permission depends on the action (start, complete, cancel…): checked by the service.
        permission: "trip.read",
        entity: "trip",
        target: self,
        run: (actor, m) => {
          const { action, ...rest } = tripActionRequest.parse(m.payload);
          return tripsService.act(actor, m.entityId, action, { ...rest, at: rest.at ?? m.occurredAt });
        },
      },
      "fuel.create": {
        permission: "fuel.create",
        entity: "fuel",
        target: () => null,
        run: (actor, m) => fuelService.create(actor, { ...fuelTransactionInput.parse(m.payload), id: m.entityId }),
      },
      "trip.stop": {
        permission: "trip.read",
        entity: "trip",
        target: self,
        run: (actor, m) => {
          const { stopId } = z.object({ stopId: uuid }).parse(m.payload);
          const input = stopActionRequest.parse(m.payload);
          return tripsService.stopAction(actor, m.entityId, stopId, { ...input, at: input.at ?? m.occurredAt });
        },
      },
    };
  }

  // ── pull ──

  status(actor: AuthContext): Promise<SyncStatusResponse> {
    return tx(async () => {
      // max(seq) over the change-log rows the caller can see
      const [row] = await col("sync_change_log").find({}, { sort: { seq: -1 }, limit: 1, projection: { seq: 1 } }).toArray();
      return { cursor: Number(row?.seq ?? 0), scopeHash: await this.scopeHash(actor), serverTime: new Date().toISOString() };
    });
  }

  pull(actor: AuthContext, cursor: number, limit: number): Promise<SyncPullResponse> {
    return tx(async () => {
      const scopeHash = await this.scopeHash(actor);
      // sync_state(): the current tenant's counter and retention watermark.
      const state = actor.tenantId ? await sys("sync_counters").findOne({ _id: actor.tenantId }) : null;
      const head = Number(state?.seq ?? 0);
      // The cursor is from before a database restore, or older than the retained deletions.
      if (cursor > head || (cursor > 0 && cursor < Number(state?.prunedBefore ?? 0))) {
        return { changes: [], cursor: 0, hasMore: true, scopeHash, resync: true };
      }

      const rows = (await col("sync_change_log")
        .find({ seq: { $gt: cursor } }, { sort: { seq: 1 }, limit: limit + 1, projection: { seq: 1, entity: 1, entityId: 1, op: 1 } })
        .toArray()) as unknown as { seq: number; entity: string; entityId: string; op: string }[];
      const page = rows.slice(0, limit);

      // One change per record: the latest. Records the user may not read are skipped.
      const latest = new Map<string, { entity: SyncEntity; id: string; op: string }>();
      for (const r of page) {
        const entity = r.entity as SyncEntity;
        const perm = READ_PERMISSION[entity];
        if (perm && !actor.permissions.has(perm)) continue;
        const key = `${entity}:${r.entityId}`;
        latest.delete(key);
        latest.set(key, { entity, id: r.entityId, op: r.op });
      }

      const wanted = new Map<SyncEntity, string[]>();
      for (const c of latest.values()) if (c.op === "upsert") wanted.set(c.entity, [...(wanted.get(c.entity) ?? []), c.id]);
      const records = new Map<string, unknown>();
      for (const [entity, ids] of wanted) {
        for (const record of await this.load(actor, entity, ids)) records.set(`${entity}:${record.id}`, record);
      }

      // An upsert whose record cannot be loaded is skipped: whatever hid it (deletion, a move to
      // another vendor, a newer document version) wrote its own delete row, and a change of the
      // user's access changes the scope hash, which makes the device resync.
      const changes: SyncChange[] = [];
      for (const [key, c] of latest) {
        const record = records.get(key);
        if (c.op === "upsert" && record) changes.push({ entity: c.entity, id: c.id, op: "upsert", record });
        // A first sync starts empty, so it needs no deletions.
        else if (c.op === "delete" && cursor > 0) changes.push({ entity: c.entity, id: c.id, op: "delete", record: null });
      }
      return { changes, cursor: Number(page.at(-1)?.seq ?? cursor), hasMore: rows.length > limit, scopeHash, resync: false };
    });
  }

  /** Current records by id, as the caller is allowed to see them. Missing ids were deleted or are out of scope. */
  private load(actor: AuthContext, entity: SyncEntity, ids: string[], options: { includeHistory?: boolean } = {}): Promise<{ id: string }[]> {
    switch (entity) {
      case "vehicle":
        return vehiclesService.loadMany(ids);
      case "driver":
        return driversService.loadMany(ids);
      case "device":
        return devicesService.loadMany(ids);
      case "document":
        return documentsService.loadMany(actor, ids, options);
      case "vendor":
        return vendorsService.loadMany(ids);
      case "customer":
        return customersService.loadMany(ids);
      case "supplier":
        return suppliersService.loadMany(ids);
      case "branch":
        return branchesService.loadMany(ids);
      case "trip":
        return tripsService.loadMany(actor, ids, { eventLimit: 12, closedWithinDays: 7 });
      case "fuel":
        return fuelService.loadMany(actor, ids, { withinDays: 30 });
    }
  }

  /**
   * Identifies what the user can see. When it changes (role, permissions, vendor access, or for a
   * driver the vehicle they drive), the device discards its copy and syncs again from the start.
   */
  private async scopeHash(actor: AuthContext): Promise<string> {
    let driving: string | null = null;
    if (actor.scope === "self") {
      // drivers ⋈ vehicle_driver_assignments (open) where drivers.user_id = me
      const mine = await col("drivers").find({ userId: actor.userId }, { projection: { _id: 1 } }).toArray();
      if (mine.length) {
        const row = await col("vehicle_driver_assignments").findOne({ driverId: { $in: mine.map((d) => d._id) }, endsAt: null }, { projection: { vehicleId: 1 } });
        driving = (row?.vehicleId as string | undefined) ?? null;
      }
    }
    const readable = SYNC_ENTITIES.filter((e) => {
      const perm = READ_PERMISSION[e];
      return !perm || actor.permissions.has(perm);
    });
    const basis = JSON.stringify([actor.tenantId, actor.userId, actor.roleKey, actor.scope, [...actor.vendorIds].sort(), readable, driving]);
    return createHash("sha256").update(basis).digest("base64url").slice(0, 22);
  }

  // ── push ──

  /**
   * Apply mutations in order. After a mutation of a record fails, later mutations of the same
   * record in the batch are not attempted (they were made on top of the failed change).
   */
  async push(actor: AuthContext, mutations: SyncMutation[]): Promise<SyncMutationResult[]> {
    const failed = new Set<string>();
    const results: SyncMutationResult[] = [];
    for (const m of mutations) {
      if (failed.has(m.entityId)) {
        results.push({ mutationId: m.mutationId, status: "blocked" });
        continue;
      }
      const result = await this.apply(actor, m);
      if (result.status !== "accepted") failed.add(m.entityId);
      results.push(result);
    }
    return results;
  }

  private async apply(actor: AuthContext, m: SyncMutation): Promise<SyncMutationResult> {
    const spec = this.commands[m.command];
    const key = `${actor.tenantId}:${m.mutationId}`;
    const base = { _id: key, tenantId: actor.tenantId!, mutationId: m.mutationId, userId: actor.userId, command: m.command, entityId: m.entityId };
    try {
      // Claiming the mutation id and applying the command commit together: exactly once, even
      // when the device retries after a lost response or two pushes race.
      // (INSERT … ON CONFLICT DO NOTHING is a read-then-insert here: a duplicate-key error would
      // abort the MongoDB transaction. Two racing claims conflict on the same _id; the loser's
      // transaction is retried and then finds the winner's row.)
      return await tx(async () => {
        const claimed = (await sys("sync_mutations").findOne({ _id: key })) as unknown as MutationRow | null;
        if (claimed) return this.replay(actor, m, claimed);
        await col("sync_mutations").insertOne({ ...base, status: "accepted", result: null, receivedAt: new Date() });
        if (!actor.permissions.has(spec.permission)) throw Errors.forbidden();
        const record = await spec.run(actor, m);
        return { mutationId: m.mutationId, status: "accepted" as const, entity: spec.entity, record };
      });
    } catch (err) {
      const outcome = classify(err);
      const problem = toProblem(err);
      if (outcome === "retryable") {
        console.error("Sync mutation failed", { mutationId: m.mutationId, command: m.command }, err);
        return { mutationId: m.mutationId, status: outcome, problem };
      }
      return tx(async () => {
        const exists = await sys("sync_mutations").findOne({ _id: key }, { projection: { _id: 1 } });
        if (!exists) await col("sync_mutations").insertOne({ ...base, status: outcome, result: { problem }, receivedAt: new Date() });
        return this.failure(actor, m, outcome, problem);
      });
    }
  }

  /** The stored outcome of a mutation that was already processed. */
  private async replay(actor: AuthContext, m: SyncMutation, row: MutationRow): Promise<SyncMutationResult> {
    // Other users' mutations are not visible (old RLS): an id collision with someone else's is not a replay.
    if (row.userId !== actor.userId || row.command !== m.command || row.entityId !== m.entityId) {
      throw Errors.idempotencyConflict("This mutation id was already used for a different change.");
    }
    const spec = this.commands[m.command];
    if (row.status === "accepted") {
      const [record] = await this.load(actor, spec.entity, [m.entityId]);
      return { mutationId: m.mutationId, status: "accepted", entity: spec.entity, ...(record ? { record } : {}) };
    }
    const problem = (row.result as { problem?: SyncMutationResult["problem"] } | null)?.problem;
    return this.failure(actor, m, row.status as Outcome, problem);
  }

  /** A failed result; conflicts carry the record's current state so the device can show both versions. */
  private async failure(actor: AuthContext, m: SyncMutation, status: Outcome, problem: SyncMutationResult["problem"]): Promise<SyncMutationResult> {
    const spec = this.commands[m.command];
    let target: string | null = null;
    try {
      target = spec.target(m);
    } catch {
      // Malformed payload: there is no record to report.
    }
    // History included: a replaced document version (current: false) tells the device it was already renewed.
    const [record] = status === "conflict" && target ? await this.load(actor, spec.entity, [target], { includeHistory: true }) : [];
    return { mutationId: m.mutationId, status, entity: spec.entity, ...(record ? { record } : {}), ...(problem ? { problem } : {}) };
  }
}

export const syncService = new SyncService();

function renewTarget(m: SyncMutation): string {
  return z.object({ documentId: uuid }).parse(m.payload).documentId;
}

/** 409 → conflict; other client errors → rejected (retrying cannot help); anything else → retryable. */
function classify(err: unknown): Outcome {
  if (err instanceof ZodError) return "rejected";
  if (err instanceof AppError) {
    if (err.code === "idempotency_conflict") return "rejected";
    if (err.status === 409) return "conflict";
    if (err.status === 429) return "retryable";
    if (err.status >= 400 && err.status < 500) return "rejected";
  }
  return "retryable";
}

