import "server-only";
import type { BranchInput, BranchItem, BranchUpdate } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { col, isUniqueViolation, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found } from "../../core/query";
import type { BranchRow } from "./collections";

// Port of apps/api/src/modules/master-data/branches.service.ts.

const ADDRESS_DEFAULTS = { line1: null, line2: null, city: null, state: null, postalCode: null, country: "IN" };

/** Branches: the tenant's operating locations. Readable by every user of the tenant. */
export class BranchesService {
  list(): Promise<BranchItem[]> {
    return this.loadMany();
  }

  /** All branches, or the given ones (missing ids are omitted). */
  async loadMany(ids?: string[]): Promise<BranchItem[]> {
    if (ids && !ids.length) return [];
    const filter: Filter<BranchRow> = ids ? { deletedAt: null, _id: { $in: ids } } : { deletedAt: null };
    const rows = await col<BranchRow>("branches").find(filter, { sort: { name: 1 } }).toArray();
    // Counts respect the caller's vendor scope (RLS on vehicles/drivers).
    const vCounts = await col("vehicles").aggregate<{ _id: string | null; n: number }>([
      { $match: { deletedAt: null, lifecycleStatus: { $ne: "archived" } } },
      { $group: { _id: "$branchId", n: { $sum: 1 } } },
    ]);
    const dCounts = await col("drivers").aggregate<{ _id: string | null; n: number }>([
      { $match: { deletedAt: null } },
      { $group: { _id: "$branchId", n: { $sum: 1 } } },
    ]);
    return rows.map((b) => ({
      id: b.id,
      code: b.code,
      name: b.name,
      address: { ...ADDRESS_DEFAULTS, ...(b.address as object) },
      gstin: b.gstin,
      phone: b.phone,
      status: b.status as BranchItem["status"],
      counts: { vehicles: vCounts.find((c) => c._id === b.id)?.n ?? 0, drivers: dCounts.find((c) => c._id === b.id)?.n ?? 0 },
      version: b.version,
    }));
  }

  async create(actor: AuthContext, input: BranchInput): Promise<BranchItem> {
    const id = uuidv7();
    await tx(async () => {
      try {
        await col("branches").insertOne({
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
      await auditService.record({ action: "branch.created", entityType: "branch", entityId: id, after: input });
    });
    return (await this.list()).find((b) => b.id === id)!;
  }

  async update(actor: AuthContext, id: string, input: BranchUpdate): Promise<BranchItem> {
    const { version, ...fields } = input;
    await tx(async () => {
      const current = found(await col<BranchRow>("branches").findOne({ _id: id, deletedAt: null }), "Branch");
      assertVersion(current, version);
      const patch = definedOnly(fields);
      try {
        await col("branches").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A branch with code ${fields.code} already exists.`);
        throw err;
      }
      await auditService.record({ action: "branch.updated", entityType: "branch", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
    });
    return found((await this.list()).find((b) => b.id === id), "Branch");
  }
}

export const branchesService = new BranchesService();
