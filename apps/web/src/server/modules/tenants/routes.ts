import "server-only";
import { type CreateTenantRequest, createTenantRequest, listTenantsQuery, type Page, type TenantItem } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import type { z } from "zod";
import { auditService } from "../../core/audit";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { type Doc, isUniqueViolation, sys, tx } from "../../core/mongo";
import { likeRegex } from "../../core/query";
import { route } from "../../core/router";
import { authService } from "../auth/auth.service";
import { EMAIL_COLLATION } from "../auth/user-directory.service";

// Port of apps/api/src/modules/tenants/platform.controller.ts.
// Platform administration: tenant onboarding. Platform admins never see tenant business data.
// The old code ran with { platform: true } (RLS bypass for the tenants table) → sys().

function toItem(t: Document): TenantItem {
  return {
    id: String(t._id),
    name: t.name,
    slug: t.slug,
    countryCode: t.countryCode,
    currency: t.currency,
    timezone: t.timezone,
    status: t.status as TenantItem["status"],
    createdAt: (t.createdAt as Date).toISOString(),
  };
}

route<unknown, z.infer<typeof listTenantsQuery>>({
  method: "GET",
  path: "/platform/tenants",
  access: "platform",
  allowWithoutTenant: true,
  query: listTenantsQuery,
  handler: async ({ auth, query }): Promise<Page<TenantItem>> => {
    if (!auth!.permissions.has("platform.tenant.read")) throw Errors.forbidden();
    const filter: Filter<Doc> = { deletedAt: null };
    if (query.search) filter.$or = [{ name: likeRegex(query.search) }, { slug: likeRegex(query.search) }];
    if (query.cursor) filter.slug = { $gt: query.cursor };
    const rows = await sys("tenants").find(filter, { sort: { slug: 1 }, limit: query.limit + 1 }).toArray();
    const page = rows.slice(0, query.limit);
    return { items: page.map(toItem), nextCursor: rows.length > query.limit ? page[page.length - 1]!.slug : null };
  },
});

/** Create a tenant and invite its first Tenant Admin. */
route<CreateTenantRequest>({
  method: "POST",
  path: "/platform/tenants",
  access: "platform",
  allowWithoutTenant: true,
  body: createTenantRequest,
  handler: async ({ auth, body }): Promise<TenantItem> => {
    const actor = auth!;
    if (!actor.permissions.has("platform.tenant.manage")) throw Errors.forbidden();
    const result = await tx(async () => {
      // A duplicate-key error aborts the transaction, so check the slug first (the unique index still guards races).
      if (await sys("tenants").findOne({ slug: body.slug })) throw Errors.conflict("A tenant with this slug already exists.");
      const tenantId = uuidv7();
      try {
        await sys("tenants").insertOne({
          id: tenantId,
          name: body.name,
          slug: body.slug,
          countryCode: body.countryCode,
          currency: body.currency,
          timezone: body.timezone,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict("A tenant with this slug already exists.");
        throw err;
      }

      let admin = await sys("users").findOne({ email: body.admin.email }, { collation: EMAIL_COLLATION });
      if (!admin) {
        const id = uuidv7();
        await sys("users").insertOne({ id, name: body.admin.name, email: body.admin.email });
        admin = (await sys("users").findOne({ _id: id }))!;
      }
      const role = (await sys("roles").findOne({ key: "tenant_admin", tenantId: null }))!;
      const membershipId = uuidv7();
      await sys("memberships").insertOne({
        id: membershipId,
        tenantId,
        userId: admin._id,
        roleId: role._id,
        scopeType: "tenant",
        vendorIds: [],
        status: admin.passwordHash ? "active" : "invited",
        createdBy: actor.userId,
      });

      const tenant = (await sys("tenants").findOne({ _id: tenantId }))!;
      await auditService.record({ tenantId, action: "tenant.created", entityType: "tenant", entityId: tenantId, after: toItem(tenant) });
      await eventsService.emit({
        tenantId,
        type: "tenant.created",
        aggregateType: "tenant",
        aggregateId: tenantId,
        payload: { tenantId, slug: tenant.slug, adminUserId: admin._id },
      });
      return { tenant, admin, membershipId };
    });

    if (!result.admin.passwordHash && result.admin.email) {
      await authService.sendInvite(String(result.admin._id), result.admin.email, result.admin.name, result.tenant.name, result.membershipId);
    }
    return toItem(result.tenant);
  },
});
