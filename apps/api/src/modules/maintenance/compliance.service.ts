import { Injectable } from "@nestjs/common";
import { type ComplianceCalendar, type ComplianceSettings, REQUIRED_DOCUMENTS } from "@vms/contracts";
import { documents, drivers, tenants, type Transaction, vehicles, vendors } from "@vms/db";
import { DEFAULT_REMINDER_DAYS } from "@vms/domain";
import { and, eq, inArray, isNull, lte, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";

/** Reminder days of an organization (tenants.settings.compliance.reminderDays). */
export async function reminderDays(tx: Transaction, tenantId: string): Promise<number[]> {
  const [t] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId));
  const days = (t?.settings as { compliance?: { reminderDays?: number[] } } | null)?.compliance?.reminderDays;
  return days?.length ? days : [...DEFAULT_REMINDER_DAYS];
}

/** Compliance calendar (expiries by day), missing documents, and reminder settings. */
@Injectable()
export class ComplianceService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  calendar(q: { days: number; vendorId?: string }): Promise<ComplianceCalendar> {
    return this.db.tx(async (tx) => {
      const { today } = await tenantSettings(tx);
      const to = addDays(today, q.days);
      const filters: SQL[] = [eq(documents.isCurrent, 1), isNull(documents.deletedAt), lte(documents.expiresOn, to)];
      if (q.vendorId) filters.push(eq(documents.vendorId, q.vendorId));
      const rows = await tx
        .select({ id: documents.id, ownerType: documents.ownerType, ownerId: documents.ownerId, docType: documents.docType, number: documents.number, expiresOn: documents.expiresOn })
        .from(documents)
        .where(and(...filters))
        .orderBy(documents.expiresOn)
        .limit(2000);
      const names = await this.ownerNames(tx, rows);
      const items = rows.map((r) => ({
        id: r.id,
        ownerType: r.ownerType as "vehicle" | "driver" | "vendor",
        ownerId: r.ownerId,
        ownerName: names.get(r.ownerId) ?? "—",
        docType: r.docType,
        number: r.number,
        expiresOn: r.expiresOn!,
        daysLeft: Math.round((Date.parse(r.expiresOn!) - Date.parse(today)) / 86_400_000),
      }));
      const counts = new Map<string, number>();
      for (const i of items) if (i.daysLeft >= 0) counts.set(i.expiresOn, (counts.get(i.expiresOn) ?? 0) + 1);
      const days = Array.from({ length: q.days + 1 }, (_, i) => {
        const date = addDays(today, i);
        return { date, count: counts.get(date) ?? 0 };
      });

      // Active vehicles without a current required document.
      const required = REQUIRED_DOCUMENTS.vehicle ?? [];
      const vFilters: SQL[] = [eq(vehicles.lifecycleStatus, "active"), isNull(vehicles.deletedAt)];
      if (q.vendorId) vFilters.push(eq(vehicles.vendorId, q.vendorId));
      const fleet = await tx.select({ id: vehicles.id, reg: vehicles.registrationNumber }).from(vehicles).where(and(...vFilters));
      const have = fleet.length
        ? await tx
            .select({ ownerId: documents.ownerId, docType: documents.docType })
            .from(documents)
            .where(and(eq(documents.ownerType, "vehicle"), eq(documents.isCurrent, 1), isNull(documents.deletedAt), inArray(documents.docType, [...required])))
        : [];
      const held = new Set(have.map((h) => `${h.ownerId}:${h.docType}`));
      const missing = fleet.flatMap((v) => required.filter((d) => !held.has(`${v.id}:${d}`)).map((d) => ({ ownerType: "vehicle" as const, ownerId: v.id, ownerName: v.reg, docType: d })));
      return { from: today, to, days, expired: items.filter((i) => i.daysLeft < 0).length, items, missing };
    });
  }

  settings(actor: AuthContext): Promise<ComplianceSettings> {
    return this.db.tx(async (tx) => ({ reminderDays: await reminderDays(tx, actor.tenantId!) }));
  }

  async updateSettings(actor: AuthContext, input: ComplianceSettings): Promise<ComplianceSettings> {
    const days = [...new Set(input.reminderDays)].sort((a, b) => b - a);
    await this.db.tx(async (tx) => {
      await tx
        .update(tenants)
        .set({ settings: sql`jsonb_set(coalesce(${tenants.settings}, '{}'::jsonb), '{compliance}', coalesce(${tenants.settings} -> 'compliance', '{}'::jsonb) || ${JSON.stringify({ reminderDays: days })}::jsonb)` })
        .where(eq(tenants.id, actor.tenantId!));
      await this.audit.record(tx, { action: "compliance.settings_updated", entityType: "tenant", entityId: actor.tenantId!, after: { reminderDays: days } });
    });
    return { reminderDays: days };
  }

  private async ownerNames(tx: Transaction, rows: { ownerType: string; ownerId: string }[]): Promise<Map<string, string>> {
    const ids = (t: string) => [...new Set(rows.filter((r) => r.ownerType === t).map((r) => r.ownerId))];
    const out = new Map<string, string>();
    const v = ids("vehicle");
    const d = ids("driver");
    const n = ids("vendor");
    if (v.length) for (const r of await tx.select({ id: vehicles.id, name: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, v))) out.set(r.id, r.name);
    if (d.length) for (const r of await tx.select({ id: drivers.id, name: drivers.name }).from(drivers).where(inArray(drivers.id, d))) out.set(r.id, r.name);
    if (n.length) for (const r of await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, n))) out.set(r.id, r.name);
    return out;
  }
}
