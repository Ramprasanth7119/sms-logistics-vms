import { Injectable } from "@nestjs/common";
import type { Page, SupplierDetail, SupplierInput, SupplierUpdate } from "@vms/contracts";
import { suppliers, type Transaction } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, arrayContains, asc, eq, gt, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeTerm } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";

const ADDRESS_DEFAULTS = { line1: null, line2: null, city: null, state: null, postalCode: null, country: "IN" };

function toDetail(s: typeof suppliers.$inferSelect): SupplierDetail {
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

@Injectable()
export class SuppliersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  list(query: { search?: string; status?: string; type?: string; cursor?: string; limit: number }): Promise<Page<SupplierDetail>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(suppliers.deletedAt)];
      if (query.search) filters.push(or(ilike(suppliers.name, likeTerm(query.search)), ilike(suppliers.code, likeTerm(query.search)))!);
      if (query.status) filters.push(eq(suppliers.status, query.status));
      if (query.type) filters.push(arrayContains(suppliers.types, [query.type]));
      if (query.cursor) filters.push(gt(suppliers.name, query.cursor));
      const rows = await tx.select().from(suppliers).where(and(...filters)).orderBy(asc(suppliers.name)).limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      return { items: page.map(toDetail), nextCursor: rows.length > query.limit ? page[page.length - 1]!.name : null };
    });
  }

  get(id: string): Promise<SupplierDetail> {
    return this.db.tx(async (tx) =>
      toDetail(found((await tx.select().from(suppliers).where(and(eq(suppliers.id, id), isNull(suppliers.deletedAt))))[0], "Supplier")),
    );
  }

  /** The given suppliers (missing ids are omitted). */
  async loadMany(tx: Transaction, ids: string[]): Promise<SupplierDetail[]> {
    if (!ids.length) return [];
    return (await tx.select().from(suppliers).where(and(inArray(suppliers.id, ids), isNull(suppliers.deletedAt)))).map(toDetail);
  }

  async create(actor: AuthContext, input: SupplierInput): Promise<SupplierDetail> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      try {
        await tx.insert(suppliers).values({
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
      await this.audit.record(tx, { action: "supplier.created", entityType: "supplier", entityId: id, after: input });
      await this.events.emit(tx, { type: "supplier.created", aggregateType: "supplier", aggregateId: id, payload: { supplierId: id, code: input.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: SupplierUpdate): Promise<SupplierDetail> {
    const { version, ...fields } = input;
    await this.db.tx(async (tx) => {
      const current = found((await tx.select().from(suppliers).where(and(eq(suppliers.id, id), isNull(suppliers.deletedAt))).for("update"))[0], "Supplier");
      assertVersion(current, version);
      const patch = definedOnly({ ...fields, types: fields.types ? [...new Set(fields.types)] : undefined });
      try {
        await tx.update(suppliers).set({ ...patch, updatedBy: actor.userId, version: bumpVersion(suppliers.version) }).where(eq(suppliers.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A supplier with code ${fields.code} already exists.`);
        throw err;
      }
      await this.audit.record(tx, { action: "supplier.updated", entityType: "supplier", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
      await this.events.emit(tx, { type: "supplier.updated", aggregateType: "supplier", aggregateId: id, payload: { supplierId: id } });
    });
    return this.get(id);
  }
}
