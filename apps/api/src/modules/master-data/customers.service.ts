import { Injectable } from "@nestjs/common";
import type { CustomerDetail, CustomerInput, CustomerUpdate, Page } from "@vms/contracts";
import { customerSites, customers, type Transaction } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, asc, eq, gt, ilike, inArray, isNull, notInArray, or, type SQL } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeTerm } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";

const ADDRESS_DEFAULTS = { line1: null, line2: null, city: null, state: null, postalCode: null, country: "IN" };
type SiteInput = NonNullable<CustomerInput["sites"]>[number];

export interface CustomerListItem {
  id: string;
  code: string;
  name: string;
  city: string | null;
  gstin: string | null;
  status: string;
  sites: number;
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  list(query: { search?: string; status?: string; cursor?: string; limit: number }): Promise<Page<CustomerListItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(customers.deletedAt)];
      if (query.search) filters.push(or(ilike(customers.name, likeTerm(query.search)), ilike(customers.code, likeTerm(query.search)))!);
      if (query.status) filters.push(eq(customers.status, query.status));
      if (query.cursor) filters.push(gt(customers.name, query.cursor));
      const rows = await tx.select().from(customers).where(and(...filters)).orderBy(asc(customers.name)).limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const siteRows = page.length
        ? await tx
            .select({ customerId: customerSites.customerId })
            .from(customerSites)
            .where(and(inArray(customerSites.customerId, page.map((c) => c.id)), isNull(customerSites.deletedAt)))
        : [];
      return {
        items: page.map((c) => ({
          id: c.id,
          code: c.code,
          name: c.name,
          city: ((c.billingAddress as { city?: string }).city ?? null) || null,
          gstin: c.gstin,
          status: c.status,
          sites: siteRows.filter((s) => s.customerId === c.id).length,
        })),
        nextCursor: rows.length > query.limit ? page[page.length - 1]!.name : null,
      };
    });
  }

  get(id: string): Promise<CustomerDetail> {
    return this.db.tx((tx) => this.load(tx, id));
  }

  async create(actor: AuthContext, input: CustomerInput): Promise<CustomerDetail> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      try {
        await tx.insert(customers).values({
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
          billingAddress: input.billingAddress ?? {},
          paymentTermsDays: input.paymentTermsDays ?? 30,
          notes: input.notes ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A customer with code ${input.code} already exists.`);
        throw err;
      }
      await this.replaceSites(tx, actor, id, input.sites ?? []);
      await this.audit.record(tx, { action: "customer.created", entityType: "customer", entityId: id, after: input });
      await this.events.emit(tx, { type: "customer.created", aggregateType: "customer", aggregateId: id, payload: { customerId: id, code: input.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: CustomerUpdate): Promise<CustomerDetail> {
    const { version, sites, ...fields } = input;
    await this.db.tx(async (tx) => {
      const current = found((await tx.select().from(customers).where(and(eq(customers.id, id), isNull(customers.deletedAt))).for("update"))[0], "Customer");
      assertVersion(current, version);
      const patch = definedOnly(fields);
      try {
        await tx.update(customers).set({ ...patch, updatedBy: actor.userId, version: bumpVersion(customers.version) }).where(eq(customers.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A customer with code ${fields.code} already exists.`);
        throw err;
      }
      if (sites) await this.replaceSites(tx, actor, id, sites);
      await this.audit.record(tx, {
        action: "customer.updated",
        entityType: "customer",
        entityId: id,
        ...changes(current as unknown as Record<string, unknown>, { ...patch, ...(sites ? { sites } : {}) }),
      });
      await this.events.emit(tx, { type: "customer.updated", aggregateType: "customer", aggregateId: id, payload: { customerId: id } });
    });
    return this.get(id);
  }

  /** Upsert the submitted sites and soft-delete those no longer listed. */
  private async replaceSites(tx: Transaction, actor: AuthContext, customerId: string, sites: SiteInput[]): Promise<void> {
    const keep: string[] = [];
    for (const s of sites) {
      const values = {
        name: s.name,
        address: s.address ?? {},
        latitude: s.latitude ?? null,
        longitude: s.longitude ?? null,
        contactName: s.contactName ?? null,
        contactPhone: s.contactPhone ?? null,
        updatedBy: actor.userId,
      };
      if (s.id) {
        const updated = await tx
          .update(customerSites)
          .set({ ...values, version: bumpVersion(customerSites.version) })
          .where(and(eq(customerSites.id, s.id), eq(customerSites.customerId, customerId), isNull(customerSites.deletedAt)))
          .returning({ id: customerSites.id });
        if (!updated.length) throw Errors.validation([{ path: "sites", message: "A site does not belong to this customer" }]);
        keep.push(s.id);
      } else {
        const id = uuidv7();
        await tx.insert(customerSites).values({ id, tenantId: actor.tenantId!, customerId, ...values, createdBy: actor.userId });
        keep.push(id);
      }
    }
    await tx
      .update(customerSites)
      .set({ deletedAt: new Date(), updatedBy: actor.userId })
      .where(
        and(
          eq(customerSites.customerId, customerId),
          isNull(customerSites.deletedAt),
          keep.length ? notInArray(customerSites.id, keep) : undefined,
        ),
      );
  }

  private async load(tx: Transaction, id: string): Promise<CustomerDetail> {
    return found((await this.loadMany(tx, [id]))[0], "Customer");
  }

  /** The given customers with their sites (missing ids are omitted). */
  async loadMany(tx: Transaction, ids: string[]): Promise<CustomerDetail[]> {
    if (!ids.length) return [];
    const rows = await tx.select().from(customers).where(and(inArray(customers.id, ids), isNull(customers.deletedAt)));
    if (!rows.length) return [];
    const allSites = await tx
      .select()
      .from(customerSites)
      .where(and(inArray(customerSites.customerId, rows.map((c) => c.id)), isNull(customerSites.deletedAt)))
      .orderBy(asc(customerSites.name));
    return rows.map((c) => this.toDetail(c, allSites.filter((s) => s.customerId === c.id)));
  }

  private toDetail(c: typeof customers.$inferSelect, sites: (typeof customerSites.$inferSelect)[]): CustomerDetail {
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      legalName: c.legalName,
      gstin: c.gstin,
      pan: c.pan,
      contactName: c.contactName,
      contactPhone: c.contactPhone,
      contactEmail: c.contactEmail,
      billingAddress: { ...ADDRESS_DEFAULTS, ...(c.billingAddress as object) },
      paymentTermsDays: c.paymentTermsDays,
      notes: c.notes,
      status: c.status as CustomerDetail["status"],
      sites: sites.map((s) => ({
        id: s.id,
        name: s.name,
        address: { ...ADDRESS_DEFAULTS, ...(s.address as object) },
        latitude: s.latitude,
        longitude: s.longitude,
        contactName: s.contactName,
        contactPhone: s.contactPhone,
      })),
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      version: c.version,
    };
  }
}
