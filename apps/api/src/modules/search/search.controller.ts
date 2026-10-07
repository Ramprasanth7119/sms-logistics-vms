import { Controller, Get, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { customers, drivers, vehicles, vendors } from "@vms/db";
import { normalizeRegistration } from "@vms/domain";
import { and, asc, ilike, isNull, or } from "drizzle-orm";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { likeTerm } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { Authenticated, CurrentAuth } from "../auth/decorators";

class SearchQueryDto extends createZodDto(z.object({ q: z.string().trim().min(2).max(60) })) {}

export interface SearchResult {
  type: "vehicle" | "driver" | "vendor" | "customer";
  id: string;
  title: string;
  subtitle: string | null;
}

const PER_TYPE = 5;

/** Quick search for the top bar. Only searches what the caller may read; RLS limits rows to their scope. */
@ApiTags("search")
@Controller("search")
export class SearchController {
  constructor(private readonly db: DatabaseService) {}

  @Authenticated()
  @Get()
  search(@CurrentAuth() auth: AuthContext, @Query() { q }: SearchQueryDto): Promise<SearchResult[]> {
    const term = likeTerm(q);
    const can = (p: Parameters<AuthContext["permissions"]["has"]>[0]) => auth.permissions.has(p);
    return this.db.tx(async (tx) => {
      const results: SearchResult[] = [];
      if (can("vehicle.read")) {
        const rows = await tx
          .select({ id: vehicles.id, reg: vehicles.registrationNumber, make: vehicles.make, model: vehicles.model })
          .from(vehicles)
          .where(and(isNull(vehicles.deletedAt), or(ilike(vehicles.registrationNumber, likeTerm(normalizeRegistration(q))), ilike(vehicles.model, term))))
          .orderBy(asc(vehicles.registrationNumber))
          .limit(PER_TYPE);
        results.push(...rows.map((r) => ({ type: "vehicle" as const, id: r.id, title: r.reg, subtitle: [r.make, r.model].filter(Boolean).join(" ") || null })));
      }
      if (can("driver.read")) {
        const rows = await tx
          .select({ id: drivers.id, name: drivers.name, code: drivers.code, phone: drivers.phone })
          .from(drivers)
          .where(and(isNull(drivers.deletedAt), or(ilike(drivers.name, term), ilike(drivers.code, term), ilike(drivers.phone, term))))
          .orderBy(asc(drivers.name))
          .limit(PER_TYPE);
        results.push(...rows.map((r) => ({ type: "driver" as const, id: r.id, title: r.name, subtitle: `${r.code} · ${r.phone}` })));
      }
      if (can("vendor.read")) {
        const rows = await tx
          .select({ id: vendors.id, name: vendors.name, code: vendors.code })
          .from(vendors)
          .where(and(isNull(vendors.deletedAt), or(ilike(vendors.name, term), ilike(vendors.code, term))))
          .limit(PER_TYPE);
        results.push(...rows.map((r) => ({ type: "vendor" as const, id: r.id, title: r.name, subtitle: r.code })));
      }
      if (can("customer.read")) {
        const rows = await tx
          .select({ id: customers.id, name: customers.name, code: customers.code })
          .from(customers)
          .where(and(isNull(customers.deletedAt), or(ilike(customers.name, term), ilike(customers.code, term))))
          .limit(PER_TYPE);
        results.push(...rows.map((r) => ({ type: "customer" as const, id: r.id, title: r.name, subtitle: r.code })));
      }
      return results;
    });
  }
}
