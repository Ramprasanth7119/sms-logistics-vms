import "server-only";
import { type ComplianceCalendar, type ComplianceSettings, REQUIRED_DOCUMENTS } from "@vms/contracts";
import { DEFAULT_REMINDER_DAYS } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { col, type Doc, sys, tx } from "@/server/core/mongo";
import { addDays, tenantSettings } from "@/server/core/tenant-settings";

// Port of apps/api/src/modules/maintenance/compliance.service.ts.

/** documents.is_current = 1 (integer column; accept a boolean too in case the documents port stores one). */
const CURRENT = { $in: [1, true] };

/** Reminder days of an organization (tenants.settings.compliance.reminderDays). */
export async function reminderDays(tenantId: string): Promise<number[]> {
  const t = await sys("tenants").findOne({ _id: tenantId });
  const days = (t?.settings as { compliance?: { reminderDays?: number[] } } | null | undefined)?.compliance?.reminderDays;
  return days?.length ? days : [...DEFAULT_REMINDER_DAYS];
}

/** Compliance calendar (expiries by day), missing documents, and reminder settings. */
export class ComplianceService {
  async calendar(q: { days: number; vendorId?: string }): Promise<ComplianceCalendar> {
    const { today } = await tenantSettings();
    const to = addDays(today, q.days);
    const filter: Filter<Doc> = { isCurrent: CURRENT, deletedAt: null, expiresOn: { $ne: null, $lte: to } };
    if (q.vendorId) filter.vendorId = q.vendorId;
    const rows = (await col("documents").find(filter, { sort: { expiresOn: 1 }, limit: 2000 }).toArray()).map((r) => ({
      id: String(r._id),
      ownerType: String(r.ownerType),
      ownerId: String(r.ownerId),
      docType: String(r.docType),
      number: (r.number as string | null) ?? null,
      expiresOn: r.expiresOn as string | null,
    }));
    const names = await this.ownerNames(rows);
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
    const vFilter: Filter<Doc> = { lifecycleStatus: "active", deletedAt: null };
    if (q.vendorId) vFilter.vendorId = q.vendorId;
    const fleet = (await col("vehicles").find(vFilter).toArray()).map((v) => ({ id: String(v._id), reg: String(v.registrationNumber) }));
    const have = fleet.length
      ? await col("documents")
          .find({ ownerType: "vehicle", isCurrent: CURRENT, deletedAt: null, docType: { $in: [...required] } })
          .toArray()
      : [];
    const held = new Set(have.map((h) => `${h.ownerId}:${h.docType}`));
    const missing = fleet.flatMap((v) => required.filter((d) => !held.has(`${v.id}:${d}`)).map((d) => ({ ownerType: "vehicle" as const, ownerId: v.id, ownerName: v.reg, docType: d })));
    return { from: today, to, days, expired: items.filter((i) => i.daysLeft < 0).length, items, missing };
  }

  async settings(actor: AuthContext): Promise<ComplianceSettings> {
    return { reminderDays: await reminderDays(actor.tenantId!) };
  }

  async updateSettings(actor: AuthContext, input: ComplianceSettings): Promise<ComplianceSettings> {
    const days = [...new Set(input.reminderDays)].sort((a, b) => b - a);
    await tx(async () => {
      // jsonb_set(settings, '{compliance}', coalesce(settings -> 'compliance', '{}') || {reminderDays}).
      // The old UPDATE ran under the caller's tenant (RLS); here the filter is the caller's own tenant.
      await sys("tenants").updateOne({ _id: actor.tenantId! }, [
        {
          $set: {
            settings: {
              $mergeObjects: [
                { $ifNull: ["$settings", {}] },
                { compliance: { $mergeObjects: [{ $ifNull: ["$settings.compliance", {}] }, { reminderDays: { $literal: days } }] } },
              ],
            },
            updatedAt: "$$NOW",
          },
        },
      ]);
      await auditService.record({ action: "compliance.settings_updated", entityType: "tenant", entityId: actor.tenantId!, after: { reminderDays: days } });
    });
    return { reminderDays: days };
  }

  private async ownerNames(rows: { ownerType: string; ownerId: string }[]): Promise<Map<string, string>> {
    const ids = (t: string) => [...new Set(rows.filter((r) => r.ownerType === t).map((r) => r.ownerId))];
    const out = new Map<string, string>();
    const v = ids("vehicle");
    const d = ids("driver");
    const n = ids("vendor");
    if (v.length) for (const r of await col("vehicles").find({ _id: { $in: v } }).toArray()) out.set(String(r._id), String(r.registrationNumber));
    if (d.length) for (const r of await col("drivers").find({ _id: { $in: d } }).toArray()) out.set(String(r._id), String(r.name));
    if (n.length) for (const r of await col("vendors").find({ _id: { $in: n } }).toArray()) out.set(String(r._id), String(r.name));
    return out;
  }
}

export const complianceService = new ComplianceService();
