import { Injectable } from "@nestjs/common";
import type { Page, VendorDetail, VendorInput, VendorSummary, VendorUpdate } from "@vms/contracts";
import { drivers, membershipVendors, memberships, type Transaction, vehicles, vendors } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, asc, count, eq, gt, ilike, inArray, isNull, ne, or, type SQL } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeTerm } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";

type VendorRow = typeof vendors.$inferSelect;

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

@Injectable()
export class VendorsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  list(query: { search?: string; status?: string; cursor?: string; limit: number }): Promise<Page<VendorSummary>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(vendors.deletedAt)];
      if (query.search) filters.push(or(ilike(vendors.name, likeTerm(query.search)), ilike(vendors.code, likeTerm(query.search)))!);
      if (query.status) filters.push(eq(vendors.status, query.status));
      if (query.cursor) filters.push(gt(vendors.name, query.cursor));
      const rows = await tx
        .select({ id: vendors.id, code: vendors.code, name: vendors.name, status: vendors.status })
        .from(vendors)
        .where(and(...filters))
        .orderBy(asc(vendors.name))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      return { items: page, nextCursor: rows.length > query.limit ? page[page.length - 1]!.name : null };
    });
  }

  get(id: string): Promise<VendorDetail> {
    return this.db.tx(async (tx) => {
      const v = found((await tx.select().from(vendors).where(and(eq(vendors.id, id), isNull(vendors.deletedAt))))[0], "Vendor");
      return toDetail(v, await this.counts(tx, id));
    });
  }

  async create(actor: AuthContext, input: VendorInput & { address?: unknown }): Promise<VendorDetail> {
    if (actor.scope !== "tenant") throw Errors.forbidden("Only organization-wide users can add vendors.");
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      try {
        await tx.insert(vendors).values({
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
      await this.audit.record(tx, { action: "vendor.created", entityType: "vendor", entityId: id, after: input });
      await this.events.emit(tx, { type: "vendor.created", aggregateType: "vendor", aggregateId: id, vendorId: id, payload: { vendorId: id, code: input.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: VendorUpdate): Promise<VendorDetail> {
    const { version, status, ...fields } = input;
    if (status !== undefined && !actor.permissions.has("vendor.delete")) {
      throw Errors.forbidden("You cannot change a vendor's status.");
    }
    await this.db.tx(async (tx) => {
      const current = found((await tx.select().from(vendors).where(and(eq(vendors.id, id), isNull(vendors.deletedAt))).for("update"))[0], "Vendor");
      assertVersion(current, version);
      if (status === "inactive" && current.status !== "inactive") {
        const c = await this.counts(tx, id);
        if (c.vehicles > 0) throw Errors.conflict("Move or deactivate this vendor's vehicles first.");
      }
      const patch = definedOnly({ ...fields, status });
      try {
        await tx
          .update(vendors)
          .set({ ...patch, updatedBy: actor.userId, version: bumpVersion(vendors.version) })
          .where(eq(vendors.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A vendor with code ${fields.code} already exists.`);
        throw err;
      }
      const diff = changes(current as unknown as Record<string, unknown>, patch as Record<string, unknown>);
      await this.audit.record(tx, { action: "vendor.updated", entityType: "vendor", entityId: id, ...diff });
      await this.events.emit(tx, { type: "vendor.updated", aggregateType: "vendor", aggregateId: id, vendorId: id, payload: { vendorId: id, changed: Object.keys(diff.after) } });
    });
    return this.get(id);
  }

  /** The given vendors that the caller can see (missing ids are omitted). */
  async loadMany(tx: Transaction, ids: string[]): Promise<VendorDetail[]> {
    if (!ids.length) return [];
    const rows = await tx.select().from(vendors).where(and(inArray(vendors.id, ids), isNull(vendors.deletedAt)));
    if (!rows.length) return [];
    const visible = rows.map((v) => v.id);
    const v = await tx
      .select({ id: vehicles.vendorId, n: count() })
      .from(vehicles)
      .where(and(inArray(vehicles.vendorId, visible), isNull(vehicles.deletedAt), ne(vehicles.lifecycleStatus, "archived")))
      .groupBy(vehicles.vendorId);
    const d = await tx
      .select({ id: drivers.vendorId, n: count() })
      .from(drivers)
      .where(and(inArray(drivers.vendorId, visible), isNull(drivers.deletedAt)))
      .groupBy(drivers.vendorId);
    const u = await tx
      .select({ id: membershipVendors.vendorId, n: count() })
      .from(membershipVendors)
      .innerJoin(memberships, eq(memberships.id, membershipVendors.membershipId))
      .where(and(inArray(membershipVendors.vendorId, visible), ne(memberships.status, "disabled")))
      .groupBy(membershipVendors.vendorId);
    const n = (list: { id: string; n: number }[], id: string) => list.find((x) => x.id === id)?.n ?? 0;
    return rows.map((row) => toDetail(row, { vehicles: n(v, row.id), drivers: n(d, row.id), users: n(u, row.id) }));
  }

  private async counts(tx: Transaction, vendorId: string): Promise<VendorDetail["counts"]> {
    const [v] = await tx
      .select({ n: count() })
      .from(vehicles)
      .where(and(eq(vehicles.vendorId, vendorId), isNull(vehicles.deletedAt), ne(vehicles.lifecycleStatus, "archived")));
    const [d] = await tx.select({ n: count() }).from(drivers).where(and(eq(drivers.vendorId, vendorId), isNull(drivers.deletedAt)));
    const [u] = await tx
      .select({ n: count() })
      .from(membershipVendors)
      .innerJoin(memberships, eq(memberships.id, membershipVendors.membershipId))
      .where(and(eq(membershipVendors.vendorId, vendorId), ne(memberships.status, "disabled")));
    return { vehicles: v?.n ?? 0, drivers: d?.n ?? 0, users: u?.n ?? 0 };
  }
}
