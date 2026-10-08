import "server-only";
import type { Page, VendorDetail, VendorInput, VendorSummary, VendorUpdate } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { type Doc, col, isUniqueViolation, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeRegex } from "../../core/query";
import type { VendorRow } from "./collections";

// Port of apps/api/src/modules/master-data/vendors.service.ts.

function toDetail(v: VendorRow, counts: VendorDetail["counts"]): VendorDetail {
  return {
    id: v.id,
    code: v.code,
    name: v.name,
    legalName: v.legalName,
    gstin: v.gstin,
    pan: v.pan,
    contactName: v.contactName,
    contactPhone: v.contactPhone,
    contactEmail: v.contactEmail,
    address: { line1: null, line2: null, city: null, state: null, postalCode: null, country: "IN", ...(v.address as object) },
    notes: v.notes,
    status: v.status as VendorDetail["status"],
    counts,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
    version: v.version,
  };
}

export class VendorsService {
  async list(query: { search?: string; status?: string; cursor?: string; limit: number }): Promise<Page<VendorSummary>> {
    const filter: Filter<VendorRow> = { deletedAt: null };
    const and: Filter<VendorRow>[] = [];
    if (query.search) and.push({ $or: [{ name: likeRegex(query.search) }, { code: likeRegex(query.search) }] });
    if (query.status) filter.status = query.status;
    if (query.cursor) filter.name = { $gt: query.cursor };
    if (and.length) filter.$and = and;
    const rows = await col<VendorRow>("vendors")
      .find(filter, { sort: { name: 1 }, limit: query.limit + 1, projection: { id: 1, code: 1, name: 1, status: 1 } })
      .toArray();
    const page = rows.slice(0, query.limit).map((r) => ({ id: r.id, code: r.code, name: r.name, status: r.status as VendorSummary["status"] }));
    return { items: page, nextCursor: rows.length > query.limit ? page[page.length - 1]!.name : null };
  }

  async get(id: string): Promise<VendorDetail> {
    const v = found(await col<VendorRow>("vendors").findOne({ _id: id, deletedAt: null }), "Vendor");
    return toDetail(v, await this.counts(id));
  }

  async create(actor: AuthContext, input: VendorInput & { address?: unknown }): Promise<VendorDetail> {
    if (actor.scope !== "tenant") throw Errors.forbidden("Only organization-wide users can add vendors.");
    const id = uuidv7();
    await tx(async () => {
      try {
        await col("vendors").insertOne({
          id,
          tenantId: actor.tenantId!,
          code: input.code,
          name: input.name,
          legalName: input.legalName ?? null,
          gstin: input.gstin ?? null,
          pan: input.pan ?? null,
          contactName: input.contactName ?? null,
          contactPhone: input.contactPhone ?? null,
          contactEmail: input.contactEmail ?? null,
          address: input.address ?? {},
          notes: input.notes ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A vendor with code ${input.code} already exists.`);
        throw err;
      }
      await auditService.record({ action: "vendor.created", entityType: "vendor", entityId: id, after: input });
      await eventsService.emit({ type: "vendor.created", aggregateType: "vendor", aggregateId: id, vendorId: id, payload: { vendorId: id, code: input.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: VendorUpdate): Promise<VendorDetail> {
    const { version, status, ...fields } = input;
    if (status !== undefined && !actor.permissions.has("vendor.delete")) {
      throw Errors.forbidden("You cannot change a vendor's status.");
    }
    await tx(async () => {
      const current = found(await col<VendorRow>("vendors").findOne({ _id: id, deletedAt: null }), "Vendor");
      assertVersion(current, version);
      if (status === "inactive" && current.status !== "inactive") {
        const c = await this.counts(id);
        if (c.vehicles > 0) throw Errors.conflict("Move or deactivate this vendor's vehicles first.");
      }
      const patch = definedOnly({ ...fields, status });
      try {
        await col("vendors").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A vendor with code ${fields.code} already exists.`);
        throw err;
      }
      const diff = changes(current as unknown as Record<string, unknown>, patch as Record<string, unknown>);
      await auditService.record({ action: "vendor.updated", entityType: "vendor", entityId: id, ...diff });
      await eventsService.emit({ type: "vendor.updated", aggregateType: "vendor", aggregateId: id, vendorId: id, payload: { vendorId: id, changed: Object.keys(diff.after) } });
    });
    return this.get(id);
  }

  /** The given vendors that the caller can see (missing ids are omitted). */
  async loadMany(ids: string[]): Promise<VendorDetail[]> {
    if (!ids.length) return [];
    const rows = await col<VendorRow>("vendors").find({ _id: { $in: ids }, deletedAt: null }).toArray();
    if (!rows.length) return [];
    const visible = rows.map((v) => v.id);
    const v = await col("vehicles").aggregate<{ _id: string; n: number }>([
      { $match: { vendorId: { $in: visible }, deletedAt: null, lifecycleStatus: { $ne: "archived" } } },
      { $group: { _id: "$vendorId", n: { $sum: 1 } } },
    ]);
    const d = await col("drivers").aggregate<{ _id: string; n: number }>([
      { $match: { vendorId: { $in: visible }, deletedAt: null } },
      { $group: { _id: "$vendorId", n: { $sum: 1 } } },
    ]);
    const u = await this.userCounts(visible);
    const n = (list: { _id: string; n: number }[], id: string) => list.find((x) => x._id === id)?.n ?? 0;
    return rows.map((row) => toDetail(row, { vehicles: n(v, row.id), drivers: n(d, row.id), users: u.get(row.id) ?? 0 }));
  }

  private async counts(vendorId: string): Promise<VendorDetail["counts"]> {
    const vehicles = await col("vehicles").countDocuments({ vendorId, deletedAt: null, lifecycleStatus: { $ne: "archived" } });
    const drivers = await col("drivers").countDocuments({ vendorId, deletedAt: null });
    const users = (await this.userCounts([vendorId])).get(vendorId) ?? 0;
    return { vehicles, drivers, users };
  }

  /** membership_vendors ⋈ memberships (not disabled), counted per vendor. Both sides respect the caller's scope. */
  private async userCounts(vendorIds: string[]): Promise<Map<string, number>> {
    const links = await col<Doc>("membership_vendors").find({ vendorId: { $in: vendorIds } }).toArray();
    const out = new Map<string, number>();
    if (!links.length) return out;
    const active = new Set(
      (await col<Doc>("memberships").find({ _id: { $in: [...new Set(links.map((l) => String(l.membershipId)))] }, status: { $ne: "disabled" } }, { projection: { _id: 1 } }).toArray()).map(
        (m) => m._id,
      ),
    );
    for (const l of links) {
      if (!active.has(String(l.membershipId))) continue;
      out.set(String(l.vendorId), (out.get(String(l.vendorId)) ?? 0) + 1);
    }
    return out;
  }
}

export const vendorsService = new VendorsService();
