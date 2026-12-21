import "server-only";
import type { CustomerDetail, CustomerInput, CustomerUpdate, Page } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { col, isUniqueViolation, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeRegex } from "../../core/query";
import { accessService } from "../auth/access.service";
import type { CustomerRow, CustomerSiteRow } from "./collections";

// Port of apps/api/src/modules/master-data/customers.service.ts (customers + customer_sites).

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

export class CustomersService {
  async list(query: { search?: string; status?: string; cursor?: string; limit: number }): Promise<Page<CustomerListItem>> {
    const filter: Filter<CustomerRow> = { deletedAt: null };
    if (query.search) filter.$or = [{ name: likeRegex(query.search) }, { code: likeRegex(query.search) }];
    if (query.status) filter.status = query.status;
    if (query.cursor) filter.name = { $gt: query.cursor };
    const rows = await col<CustomerRow>("customers").find(filter, { sort: { name: 1 }, limit: query.limit + 1 }).toArray();
    const page = rows.slice(0, query.limit);
    const siteRows = page.length
      ? await col<CustomerSiteRow>("customer_sites")
          .find({ customerId: { $in: page.map((c) => c.id) }, deletedAt: null }, { projection: { customerId: 1 } })
          .toArray()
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
  }

  get(id: string): Promise<CustomerDetail> {
    return this.load(id);
  }

  async create(actor: AuthContext, input: CustomerInput): Promise<CustomerDetail> {
    const id = uuidv7();
    await tx(async () => {
      await this.assertParent(id, input.parentCustomerId ?? null);
      try {
        await col("customers").insertOne({
          parentCustomerId: input.parentCustomerId ?? null,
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
      await this.replaceSites(actor, id, input.sites ?? []);
      // A new child widens what its parent's client logins may see.
      if (input.parentCustomerId) await accessService.refreshCustomerScopes(actor.tenantId!);
      await auditService.record({ action: "customer.created", entityType: "customer", entityId: id, after: input });
      await eventsService.emit({ type: "customer.created", aggregateType: "customer", aggregateId: id, payload: { customerId: id, code: input.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: CustomerUpdate): Promise<CustomerDetail> {
    const { version, sites, ...fields } = input;
    await tx(async () => {
      const current = found(await col<CustomerRow>("customers").findOne({ _id: id, deletedAt: null }), "Customer");
      assertVersion(current, version);
      if (fields.parentCustomerId !== undefined) await this.assertParent(id, fields.parentCustomerId);
      const patch = definedOnly(fields);
      try {
        await col("customers").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A customer with code ${fields.code} already exists.`);
        throw err;
      }
      if (sites) await this.replaceSites(actor, id, sites);
      const parentBefore = (current.parentCustomerId as string | null | undefined) ?? null;
      const parentChanged = patch.parentCustomerId !== undefined && (patch.parentCustomerId ?? null) !== parentBefore;
      // The name decides which customers are main clients (lib/clients.ts), so it changes what a desk sees too.
      const renamed = patch.name !== undefined && patch.name !== current.name;
      if (parentChanged || renamed || (patch.status !== undefined && patch.status !== current.status)) await accessService.refreshCustomerScopes(actor.tenantId!);
      // changes() keeps the old and new parent (null for none) whenever the parent moves.
      await auditService.record({
        action: "customer.updated",
        entityType: "customer",
        entityId: id,
        ...changes(current as unknown as Record<string, unknown>, { ...patch, ...(sites ? { sites } : {}) }),
      });
      await eventsService.emit({ type: "customer.updated", aggregateType: "customer", aggregateId: id, payload: { customerId: id } });
    });
    return this.get(id);
  }

  /** A parent must be another live customer of this tenant and must not be one of this customer's own descendants. */
  private async assertParent(id: string, parentId: string | null): Promise<void> {
    if (!parentId) return;
    const bad = () => Errors.validation([{ path: "parentCustomerId", message: "Choose a different parent customer" }]);
    if (parentId === id) throw bad();
    let cursor: string | null = parentId;
    for (let depth = 0; cursor && depth < 5; depth++) {
      const row: CustomerRow | null = await col<CustomerRow>("customers").findOne({ _id: cursor, deletedAt: null });
      if (!row) throw bad();
      if (row.parentCustomerId === id) throw bad();
      cursor = (row.parentCustomerId as string | null | undefined) ?? null;
    }
  }

  /** Upsert the submitted sites and soft-delete those no longer listed. */
  private async replaceSites(actor: AuthContext, customerId: string, sites: SiteInput[]): Promise<void> {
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
        const updated = await col("customer_sites").updateOne({ _id: s.id, customerId, deletedAt: null }, { $set: values, $inc: bumpVersion });
        if (!updated.matchedCount) throw Errors.validation([{ path: "sites", message: "A site does not belong to this customer" }]);
        keep.push(s.id);
      } else {
        const id = uuidv7();
        await col("customer_sites").insertOne({ id, tenantId: actor.tenantId!, customerId, ...values, createdBy: actor.userId });
        keep.push(id);
      }
    }
    await col("customer_sites").updateMany(
      { customerId, deletedAt: null, ...(keep.length ? { _id: { $nin: keep } } : {}) },
      { $set: { deletedAt: new Date(), updatedBy: actor.userId } },
    );
  }

  private async load(id: string): Promise<CustomerDetail> {
    return found((await this.loadMany([id]))[0], "Customer");
  }

  /** The given customers with their sites (missing ids are omitted). */
  async loadMany(ids: string[]): Promise<CustomerDetail[]> {
    if (!ids.length) return [];
    const rows = await col<CustomerRow>("customers").find({ _id: { $in: ids }, deletedAt: null }).toArray();
    if (!rows.length) return [];
    const allSites = await col<CustomerSiteRow>("customer_sites")
      .find({ customerId: { $in: rows.map((c) => c.id) }, deletedAt: null }, { sort: { name: 1 } })
      .toArray();
    return rows.map((c) => this.toDetail(c, allSites.filter((s) => s.customerId === c.id)));
  }

  private toDetail(c: CustomerRow, sites: CustomerSiteRow[]): CustomerDetail {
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
      parentCustomerId: (c.parentCustomerId as string | null | undefined) ?? null,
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

export const customersService = new CustomersService();
