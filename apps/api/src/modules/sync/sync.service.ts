import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import {
  assignDriverRequest,
  documentInput,
  documentUpdate,
  driverUpdate,
  endAssignmentRequest,
  renewDocumentRequest,
  stopActionRequest,
  tripActionRequest,
  fuelTransactionInput,
  tripInput,
  tripUpdate,
  SYNC_ENTITIES,
  type SyncChange,
  type SyncCommand,
  type SyncEntity,
  type SyncMutation,
  type SyncMutationResult,
  type SyncPullResponse,
  type SyncStatusResponse,
  uuid,
  vehicleUpdate,
} from "@vms/contracts";
import { drivers as driverTable, syncChangeLog, syncMutations, type Transaction, vehicleDriverAssignments } from "@vms/db";
import type { Permission } from "@vms/permissions";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { z, ZodError } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { AppError, Errors } from "../../common/errors";
import { toProblem } from "../../common/http/problem-details.filter";
import { DatabaseService } from "../../infra/database/database.service";
import { DevicesService } from "../fleet/devices.service";
import { DocumentsService } from "../fleet/documents.service";
import { DriversService } from "../fleet/drivers.service";
import { VehiclesService } from "../fleet/vehicles.service";
import { BranchesService } from "../master-data/branches.service";
import { CustomersService } from "../master-data/customers.service";
import { SuppliersService } from "../master-data/suppliers.service";
import { VendorsService } from "../master-data/vendors.service";
import { TripsService } from "../trips/trips.service";
import { FuelService } from "../fuel/fuel.service";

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

/**
 * Offline sync. Pull: records changed since the device's cursor, as recorded by database triggers
 * (sync_change_log), filtered by row-level security and the user's permissions. Push: commands
 * queued on the device, applied exactly once through the same service methods as the REST API.
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  private readonly commands: Record<SyncCommand, CommandSpec>;

  constructor(
    private readonly db: DatabaseService,
    private readonly vehicles: VehiclesService,
    private readonly drivers: DriversService,
    private readonly devices: DevicesService,
    private readonly documents: DocumentsService,
    private readonly vendors: VendorsService,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
    private readonly branches: BranchesService,
    private readonly trips: TripsService,
    private readonly fuel: FuelService,
  ) {
    const self = (m: SyncMutation) => m.entityId;
    this.commands = {
      "vehicle.update": {
        permission: "vehicle.update",
        entity: "vehicle",
        target: self,
        run: (actor, m) => this.vehicles.update(actor, m.entityId, vehicleUpdate.parse(m.payload)),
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
          return this.vehicles.assignDriver(actor, m.entityId, { ...input, startsAt });
        },
      },
      "vehicle.unassignDriver": {
        permission: "vehicle.assign",
        entity: "vehicle",
        target: self,
        run: (actor, m) => this.vehicles.unassignDriver(actor, m.entityId, endAssignmentRequest.parse(m.payload).reason ?? null),
      },
      "driver.update": {
        permission: "driver.update",
        entity: "driver",
        target: self,
        run: (actor, m) => this.drivers.update(actor, m.entityId, driverUpdate.parse(m.payload)),
      },
      "document.create": {
        permission: "document.manage",
        entity: "document",
        target: () => null,
        run: (actor, m) => this.documents.create(actor, { ...documentInput.parse(m.payload), id: m.entityId }),
      },
      "document.update": {
        permission: "document.manage",
        entity: "document",
        target: self,
        run: (actor, m) => this.documents.update(actor, m.entityId, documentUpdate.parse(m.payload)),
      },
      "document.renew": {
        // entityId is the new version; payload.documentId the version being replaced.
        permission: "document.manage",
        entity: "document",
        target: (m) => renewTarget(m),
        run: (actor, m) => this.documents.renew(actor, renewTarget(m), { ...renewDocumentRequest.parse(m.payload), newId: m.entityId }),
      },
      "trip.create": {
        permission: "trip.create",
        entity: "trip",
        target: () => null,
        run: (actor, m) => this.trips.create(actor, { ...tripInput.parse(m.payload), id: m.entityId }),
      },
      "trip.update": {
        permission: "trip.update",
        entity: "trip",
        target: self,
        run: (actor, m) => this.trips.update(actor, m.entityId, tripUpdate.parse(m.payload)),
      },
      "trip.action": {
        // The permission depends on the action (start, complete, cancel…): checked by the service.
        permission: "trip.read",
        entity: "trip",
        target: self,
        run: (actor, m) => {
          const { action, ...rest } = tripActionRequest.parse(m.payload);
          return this.trips.act(actor, m.entityId, action, { ...rest, at: rest.at ?? m.occurredAt });
        },
      },
      "fuel.create": {
        permission: "fuel.create",
        entity: "fuel",
        target: () => null,
        run: (actor, m) => this.fuel.create(actor, { ...fuelTransactionInput.parse(m.payload), id: m.entityId }),
      },
      "trip.stop": {
        permission: "trip.read",
        entity: "trip",
        target: self,
        run: (actor, m) => {
          const { stopId } = z.object({ stopId: uuid }).parse(m.payload);
          const input = stopActionRequest.parse(m.payload);
          return this.trips.stopAction(actor, m.entityId, stopId, { ...input, at: input.at ?? m.occurredAt });
        },
      },
    };
  }

  // ── pull ──

  status(actor: AuthContext): Promise<SyncStatusResponse> {
    return this.db.tx(async (tx) => {
      const [row] = await tx.select({ seq: sql<string | null>`max(${syncChangeLog.seq})` }).from(syncChangeLog);
      return { cursor: Number(row?.seq ?? 0), scopeHash: await this.scopeHash(tx, actor), serverTime: new Date().toISOString() };
    });
  }

  pull(actor: AuthContext, cursor: number, limit: number): Promise<SyncPullResponse> {
    return this.db.tx(async (tx) => {
      const scopeHash = await this.scopeHash(tx, actor);
      const state = (await tx.execute<{ seq: string; pruned_before: string }>(sql`select seq, pruned_before from sync_state()`)).rows[0];
      const head = Number(state?.seq ?? 0);
      // The cursor is from before a database restore, or older than the retained deletions.
      if (cursor > head || (cursor > 0 && cursor < Number(state?.pruned_before ?? 0))) {
        return { changes: [], cursor: 0, hasMore: true, scopeHash, resync: true };
      }

      const rows = await tx
        .select({ seq: syncChangeLog.seq, entity: syncChangeLog.entity, id: syncChangeLog.entityId, op: syncChangeLog.op })
        .from(syncChangeLog)
        .where(gt(syncChangeLog.seq, cursor))
        .orderBy(asc(syncChangeLog.seq))
        .limit(limit + 1);
      const page = rows.slice(0, limit);

      // One change per record: the latest. Records the user may not read are skipped.
      const latest = new Map<string, { entity: SyncEntity; id: string; op: string }>();
      for (const r of page) {
        const entity = r.entity as SyncEntity;
        const perm = READ_PERMISSION[entity];
        if (perm && !actor.permissions.has(perm)) continue;
        const key = `${entity}:${r.id}`;
        latest.delete(key);
        latest.set(key, { entity, id: r.id, op: r.op });
      }

      const wanted = new Map<SyncEntity, string[]>();
      for (const c of latest.values()) if (c.op === "upsert") wanted.set(c.entity, [...(wanted.get(c.entity) ?? []), c.id]);
      const records = new Map<string, unknown>();
      for (const [entity, ids] of wanted) {
        for (const record of await this.load(tx, actor, entity, ids)) records.set(`${entity}:${record.id}`, record);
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
      return { changes, cursor: page.at(-1)?.seq ?? cursor, hasMore: rows.length > limit, scopeHash, resync: false };
    });
  }

  /** Current records by id, as the caller is allowed to see them. Missing ids were deleted or are out of scope. */
  private load(tx: Transaction, actor: AuthContext, entity: SyncEntity, ids: string[], options: { includeHistory?: boolean } = {}): Promise<{ id: string }[]> {
    switch (entity) {
      case "vehicle":
        return this.vehicles.loadMany(tx, ids);
      case "driver":
        return this.drivers.loadMany(tx, ids);
      case "device":
        return this.devices.loadMany(tx, ids);
      case "document":
        return this.documents.loadMany(tx, actor, ids, options);
      case "vendor":
        return this.vendors.loadMany(tx, ids);
      case "customer":
        return this.customers.loadMany(tx, ids);
      case "supplier":
        return this.suppliers.loadMany(tx, ids);
      case "branch":
        return this.branches.loadMany(tx, ids);
      case "trip":
        return this.trips.loadMany(tx, actor, ids, { eventLimit: 12, closedWithinDays: 7 });
      case "fuel":
        return this.fuel.loadMany(tx, actor, ids, { withinDays: 30 });
    }
  }

  /**
   * Identifies what the user can see. When it changes (role, permissions, vendor access, or for a
   * driver the vehicle they drive), the device discards its copy and syncs again from the start.
   */
  private async scopeHash(tx: Transaction, actor: AuthContext): Promise<string> {
    let driving: string | null = null;
    if (actor.scope === "self") {
      const [row] = await tx
        .select({ vehicleId: vehicleDriverAssignments.vehicleId })
        .from(driverTable)
        .innerJoin(vehicleDriverAssignments, and(eq(vehicleDriverAssignments.driverId, driverTable.id), isNull(vehicleDriverAssignments.endsAt)))
        .where(eq(driverTable.userId, actor.userId));
      driving = row?.vehicleId ?? null;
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
    const base = { tenantId: actor.tenantId!, mutationId: m.mutationId, userId: actor.userId, command: m.command, entityId: m.entityId };
    try {
      // Claiming the mutation id and applying the command commit together: exactly once, even
      // when the device retries after a lost response or two pushes race.
      return await this.db.runInTransaction(async (tx) => {
        const [claimed] = await tx
          .insert(syncMutations)
          .values({ ...base, status: "accepted" })
          .onConflictDoNothing()
          .returning({ id: syncMutations.mutationId });
        if (!claimed) return this.replay(tx, actor, m);
        if (!actor.permissions.has(spec.permission)) throw Errors.forbidden();
        const record = await spec.run(actor, m);
        return { mutationId: m.mutationId, status: "accepted" as const, entity: spec.entity, record };
      });
    } catch (err) {
      const outcome = classify(err);
      const problem = toProblem(err);
      if (outcome === "retryable") {
        this.logger.error({ err, mutationId: m.mutationId, command: m.command }, "Sync mutation failed");
        return { mutationId: m.mutationId, status: outcome, problem };
      }
      return this.db.tx(async (tx) => {
        await tx
          .insert(syncMutations)
          .values({ ...base, status: outcome, result: { problem } })
          .onConflictDoNothing();
        return this.failure(tx, actor, m, outcome, problem);
      });
    }
  }

  /** The stored outcome of a mutation that was already processed. */
  private async replay(tx: Transaction, actor: AuthContext, m: SyncMutation): Promise<SyncMutationResult> {
    const [row] = await tx.select().from(syncMutations).where(eq(syncMutations.mutationId, m.mutationId));
    // RLS hides other users' mutations: an id collision with someone else's is not a replay.
    if (!row || row.command !== m.command || row.entityId !== m.entityId) {
      throw Errors.idempotencyConflict("This mutation id was already used for a different change.");
    }
    const spec = this.commands[m.command];
    if (row.status === "accepted") {
      const [record] = await this.load(tx, actor, spec.entity, [m.entityId]);
      return { mutationId: m.mutationId, status: "accepted", entity: spec.entity, ...(record ? { record } : {}) };
    }
    const problem = (row.result as { problem?: SyncMutationResult["problem"] } | null)?.problem;
    return this.failure(tx, actor, m, row.status as Outcome, problem);
  }

  /** A failed result; conflicts carry the record's current state so the device can show both versions. */
  private async failure(
    tx: Transaction,
    actor: AuthContext,
    m: SyncMutation,
    status: Outcome,
    problem: SyncMutationResult["problem"],
  ): Promise<SyncMutationResult> {
    const spec = this.commands[m.command];
    let target: string | null = null;
    try {
      target = spec.target(m);
    } catch {
      // Malformed payload: there is no record to report.
    }
    // History included: a replaced document version (current: false) tells the device it was already renewed.
    const [record] = status === "conflict" && target ? await this.load(tx, actor, spec.entity, [target], { includeHistory: true }) : [];
    return { mutationId: m.mutationId, status, entity: spec.entity, ...(record ? { record } : {}), ...(problem ? { problem } : {}) };
  }
}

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
