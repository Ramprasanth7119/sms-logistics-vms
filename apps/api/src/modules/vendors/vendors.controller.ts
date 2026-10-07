import { Controller, Get, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { cursorPageQuery, type Page, type VendorSummary } from "@vms/contracts";
import { vendors } from "@vms/db";
import { and, asc, eq, gt, ilike, isNull, or, type SQL } from "drizzle-orm";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { Errors } from "../../common/errors";
import { DatabaseService } from "../../infra/database/database.service";
import { RequirePermissions } from "../auth/decorators";

class ListVendorsQueryDto extends createZodDto(cursorPageQuery.extend({ search: z.string().trim().max(100).optional() })) {}

/**
 * Read-only vendor directory used by access management. Full vendor management (create, edit,
 * archive, vendor profile) arrives in Phase 2. Vendor-scoped users only ever see their own vendors (RLS).
 */
@ApiTags("vendors")
@Controller("vendors")
export class VendorsController {
  constructor(private readonly db: DatabaseService) {}

  @RequirePermissions("vendor.read")
  @Get()
  list(@Query() query: ListVendorsQueryDto): Promise<Page<VendorSummary>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(vendors.deletedAt)];
      if (query.search) {
        const term = `%${query.search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
        filters.push(or(ilike(vendors.name, term), ilike(vendors.code, term))!);
      }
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

  @RequirePermissions("vendor.read")
  @Get(":id")
  async get(@Param("id", new ParseUUIDPipe()) id: string): Promise<VendorSummary> {
    const row = await this.db.tx(async (tx) =>
      (await tx
        .select({ id: vendors.id, code: vendors.code, name: vendors.name, status: vendors.status })
        .from(vendors)
        .where(and(eq(vendors.id, id), isNull(vendors.deletedAt))))[0],
    );
    if (!row) throw Errors.notFound("Vendor");
    return row;
  }
}
