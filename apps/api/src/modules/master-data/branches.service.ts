import { Injectable } from "@nestjs/common";
import type { BranchInput, BranchItem, BranchUpdate } from "@vms/contracts";
import { branches, drivers, type Transaction, vehicles } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";

const ADDRESS_DEFAULTS = { line1: null, line2: null, city: null, state: null, postalCode: null, country: "IN" };

/** Branches: the tenant's operating locations. Readable by every user of the tenant. */
@Injectable()
export class BranchesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  list(): Promise<BranchItem[]> {
    return this.db.tx((tx) => this.loadMany(tx));
  }

  /** All branches, or the given ones (missing ids are omitted). */
  async loadMany(tx: Transaction, ids?: string[]): Promise<BranchItem[]> {
    if (ids && !ids.length) return [];
    const filter = ids ? and(isNull(branches.deletedAt), inArray(branches.id, ids)) : isNull(branches.deletedAt);
    const rows = await tx.select().from(branches).where(filter).orderBy(asc(branches.name));
    // Counts respect the caller's vendor scope (RLS on vehicles/drivers).
    const vCounts = await tx
      .select({ branchId: vehicles.branchId, n: sql<number>`count(*)::int` })
      .from(vehicles)
      .where(and(isNull(vehicles.deletedAt), ne(vehicles.lifecycleStatus, "archived")))
      .groupBy(vehicles.branchId);
    const dCounts = await tx
      .select({ branchId: drivers.branchId, n: sql<number>`count(*)::int` })
      .from(drivers)
      .where(isNull(drivers.deletedAt))
      .groupBy(drivers.branchId);
    return rows.map((b) => ({
      id: b.id,
      code: b.code,
      name: b.name,
      address: { ...ADDRESS_DEFAULTS, ...(b.address as object) },
      gstin: b.gstin,
      phone: b.phone,
      status: b.status as BranchItem["status"],
      counts: { vehicles: vCounts.find((c) => c.branchId === b.id)?.n ?? 0, drivers: dCounts.find((c) => c.branchId === b.id)?.n ?? 0 },
      version: b.version,
    }));
  }

  async create(actor: AuthContext, input: BranchInput): Promise<BranchItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      try {
        await tx.insert(branches).values({
          id,
          tenantId: actor.tenantId!,
          code: input.code,
          name: input.name,
          address: input.address ?? {},
          gstin: input.gstin ?? null,
          phone: input.phone ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A branch with code ${input.code} already exists.`);
        throw err;
      }
      await this.audit.record(tx, { action: "branch.created", entityType: "branch", entityId: id, after: input });
    });
    return (await this.list()).find((b) => b.id === id)!;
  }

  async update(actor: AuthContext, id: string, input: BranchUpdate): Promise<BranchItem> {
    const { version, ...fields } = input;
    await this.db.tx(async (tx) => {
      const current = found((await tx.select().from(branches).where(and(eq(branches.id, id), isNull(branches.deletedAt))).for("update"))[0], "Branch");
      assertVersion(current, version);
      const patch = definedOnly(fields);
      try {
        await tx.update(branches).set({ ...patch, updatedBy: actor.userId, version: bumpVersion(branches.version) }).where(eq(branches.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A branch with code ${fields.code} already exists.`);
        throw err;
      }
      await this.audit.record(tx, { action: "branch.updated", entityType: "branch", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
    });
    return found((await this.list()).find((b) => b.id === id), "Branch");
  }
}
