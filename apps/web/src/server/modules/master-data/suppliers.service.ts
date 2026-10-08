import "server-only";
import type { Page, SupplierDetail, SupplierInput, SupplierUpdate } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { col, isUniqueViolation, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeRegex } from "../../core/query";
import type { SupplierRow } from "./collections";

// Port of apps/api/src/modules/master-data/suppliers.service.ts.

const ADDRESS_DEFAULTS = { line1: null, line2: null, city: null, state: null, postalCode: null, country: "IN" };

function toDetail(s: SupplierRow): SupplierDetail {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    types: s.types as SupplierDetail["types"],
    gstin: s.gstin,
    pan: s.pan,
    contactName: s.contactName,
    contactPhone: s.contactPhone,
    contactEmail: s.contactEmail,
    address: { ...ADDRESS_DEFAULTS, ...(s.address as object) },
    notes: s.notes,
    status: s.status as SupplierDetail["status"],
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    version: s.version,
  };
}

export class SuppliersService {
  async list(query: { search?: string; status?: string; type?: string; cursor?: string; limit: number }): Promise<Page<SupplierDetail>> {
    const filter: Filter<SupplierRow> = { deletedAt: null };
    if (query.search) filter.$or = [{ name: likeRegex(query.search) }, { code: likeRegex(query.search) }];
    if (query.status) filter.status = query.status;
    // types @> ARRAY[type]
    if (query.type) filter.types = query.type;
    if (query.cursor) filter.name = { $gt: query.cursor };
    const rows = await col<SupplierRow>("suppliers").find(filter, { sort: { name: 1 }, limit: query.limit + 1 }).toArray();
    const page = rows.slice(0, query.limit);
    return { items: page.map(toDetail), nextCursor: rows.length > query.limit ? page[page.length - 1]!.name : null };
  }

  async get(id: string): Promise<SupplierDetail> {
    return toDetail(found(await col<SupplierRow>("suppliers").findOne({ _id: id, deletedAt: null }), "Supplier"));
  }

  /** The given suppliers (missing ids are omitted). */
  async loadMany(ids: string[]): Promise<SupplierDetail[]> {
    if (!ids.length) return [];
    return (await col<SupplierRow>("suppliers").find({ _id: { $in: ids }, deletedAt: null }).toArray()).map(toDetail);
  }

  async create(actor: AuthContext, input: SupplierInput): Promise<SupplierDetail> {
    const id = uuidv7();
    await tx(async () => {
      try {
        await col("suppliers").insertOne({
          id,
          tenantId: actor.tenantId!,
          code: input.code,
          name: input.name,
          types: [...new Set(input.types)],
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
        if (isUniqueViolation(err)) throw Errors.conflict(`A supplier with code ${input.code} already exists.`);
        throw err;
      }
      await auditService.record({ action: "supplier.created", entityType: "supplier", entityId: id, after: input });
      await eventsService.emit({ type: "supplier.created", aggregateType: "supplier", aggregateId: id, payload: { supplierId: id, code: input.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: SupplierUpdate): Promise<SupplierDetail> {
    const { version, ...fields } = input;
    await tx(async () => {
      const current = found(await col<SupplierRow>("suppliers").findOne({ _id: id, deletedAt: null }), "Supplier");
      assertVersion(current, version);
      const patch = definedOnly({ ...fields, types: fields.types ? [...new Set(fields.types)] : undefined });
      try {
        await col("suppliers").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A supplier with code ${fields.code} already exists.`);
        throw err;
      }
      await auditService.record({ action: "supplier.updated", entityType: "supplier", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
      await eventsService.emit({ type: "supplier.updated", aggregateType: "supplier", aggregateId: id, payload: { supplierId: id } });
    });
    return this.get(id);
  }
}

export const suppliersService = new SuppliersService();
