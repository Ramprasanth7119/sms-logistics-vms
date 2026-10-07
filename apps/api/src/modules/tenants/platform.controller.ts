import { Body, Controller, Get, Query } from "@nestjs/common";
import { Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { createTenantRequest, listTenantsQuery, type Page, type TenantItem } from "@vms/contracts";
import { applyRlsContext, memberships, roles, tenants, users } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, asc, eq, gt, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { createZodDto } from "nestjs-zod";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { AllowWithoutTenant, CurrentAuth, PlatformOnly, RequirePermissions } from "../auth/decorators";
import { EventsService } from "../events/events.service";

class ListTenantsQueryDto extends createZodDto(listTenantsQuery) {}
class CreateTenantDto extends createZodDto(createTenantRequest) {}

function toItem(t: typeof tenants.$inferSelect): TenantItem {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    countryCode: t.countryCode,
    currency: t.currency,
    timezone: t.timezone,
    status: t.status as TenantItem["status"],
    createdAt: t.createdAt.toISOString(),
  };
}

/** Platform administration: tenant onboarding. Platform admins never see tenant business data. */
@ApiTags("platform")
@Controller("platform/tenants")
export class PlatformController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly auth: AuthService,
  ) {}

  @PlatformOnly()
  @AllowWithoutTenant()
  @RequirePermissions("platform.tenant.read")
  @Get()
  list(@Query() query: ListTenantsQueryDto): Promise<Page<TenantItem>> {
    return this.db.tx(
      async (tx) => {
        const filters: SQL[] = [isNull(tenants.deletedAt)];
        if (query.search) {
          const term = `%${query.search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
          filters.push(or(ilike(tenants.name, term), ilike(tenants.slug, term))!);
        }
        if (query.cursor) filters.push(gt(tenants.slug, query.cursor));
        const rows = await tx.select().from(tenants).where(and(...filters)).orderBy(asc(tenants.slug)).limit(query.limit + 1);
        const page = rows.slice(0, query.limit);
        return { items: page.map(toItem), nextCursor: rows.length > query.limit ? page[page.length - 1]!.slug : null };
      },
      { platform: true },
    );
  }

  /** Create a tenant and invite its first Tenant Admin. */
  @PlatformOnly()
  @AllowWithoutTenant()
  @RequirePermissions("platform.tenant.manage")
  @Post()
  async create(@CurrentAuth() actor: AuthContext, @Body() body: CreateTenantDto): Promise<TenantItem> {
    const result = await this.db.tx(
      async (tx) => {
        const tenantId = uuidv7();
        try {
          await tx.insert(tenants).values({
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
        // Continue inside the new tenant so its membership and audit rows pass row-level security.
        await applyRlsContext(tx, { tenantId, userId: actor.userId, scope: "tenant", vendorIds: [] });

        let admin = (await tx.select().from(users).where(sql`lower(${users.email}) = ${body.admin.email}`))[0];
        if (!admin) {
          const id = uuidv7();
          await tx.insert(users).values({ id, name: body.admin.name, email: body.admin.email });
          admin = (await tx.select().from(users).where(eq(users.id, id)))[0]!;
        }
        const role = (await tx.select({ id: roles.id }).from(roles).where(and(eq(roles.key, "tenant_admin"), isNull(roles.tenantId))))[0]!;
        const membershipId = uuidv7();
        await tx.insert(memberships).values({
          id: membershipId,
          tenantId,
          userId: admin.id,
          roleId: role.id,
          scopeType: "tenant",
          status: admin.passwordHash ? "active" : "invited",
          createdBy: actor.userId,
        });

        const tenant = (await tx.select().from(tenants).where(eq(tenants.id, tenantId)))[0]!;
        await this.audit.record(tx, { tenantId, action: "tenant.created", entityType: "tenant", entityId: tenantId, after: toItem(tenant) });
        await this.events.emit(tx, {
          tenantId,
          type: "tenant.created",
          aggregateType: "tenant",
          aggregateId: tenantId,
          payload: { tenantId, slug: tenant.slug, adminUserId: admin.id },
        });
        return { tenant, admin };
      },
      { platform: true },
    );

    if (!result.admin.passwordHash && result.admin.email) {
      await this.auth.sendInvite(result.admin.id, result.admin.email, result.admin.name, result.tenant.name);
    }
    return toItem(result.tenant);
  }
}
