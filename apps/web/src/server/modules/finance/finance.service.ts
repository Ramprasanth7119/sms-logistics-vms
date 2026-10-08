import "server-only";
import type { CategoryItem, EntryInput, EntryItem, Page, PnlLine, PnlResponse } from "@vms/contracts";
import { addAmounts, allocateAmount, subtractAmounts, uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { eventsService } from "@/server/core/events";
import { col, type Doc, sys, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, definedOnly, found } from "@/server/core/query";
import { tenantSettings } from "@/server/core/tenant-settings";
import { cmpDec, decOut, fixed, fixedOrNull } from "./decimal";
import { assertOpenPeriod, closedUntil, ensureCategories } from "./postings";

// Port of apps/api/src/modules/finance/finance.service.ts.

type EntryRow = Doc;
const num = (s: string) => Number(s);
const round2 = (n: number) => Math.round(n * 100) / 100;

function categoryItem(c: Doc): CategoryItem {
  return { id: c._id, kind: c.kind as CategoryItem["kind"], code: c.code, name: c.name, gstRate: c.gstRate ?? null, allocate: c.allocate, system: c.system, status: c.status as CategoryItem["status"], version: c.version };
}

/** Keyset cursor "(date, id) < (d, id)" for lists ordered by date desc, id desc. */
export function beforeCursor(field: string, cursor: string): Filter<Doc> {
  const [d, id] = cursor.split("|");
  return { $or: [{ [field]: { $lt: d } }, { [field]: d, _id: { $lt: id } }] } as Filter<Doc>;
}

export class FinanceService {
  // ── categories ──

  categories(actor: AuthContext): Promise<CategoryItem[]> {
    return tx(async () => {
      await ensureCategories(actor.tenantId!);
      return (await col("finance_categories").find({}, { sort: { kind: 1, sortOrder: 1, name: 1 } }).toArray()).map(categoryItem);
    });
  }

  async createCategory(actor: AuthContext, input: { kind: "income" | "expense"; code: string; name: string; gstRate?: string | null; allocate?: boolean }): Promise<CategoryItem> {
    return tx(async () => {
      await ensureCategories(actor.tenantId!);
      const exists = await col("finance_categories").findOne({ code: input.code }, { projection: { _id: 1 } });
      if (exists) throw Errors.conflict(`A category with code ${input.code} already exists.`);
      const id = uuidv7();
      await col("finance_categories").insertOne({ id, tenantId: actor.tenantId!, kind: input.kind, code: input.code, name: input.name, gstRate: fixedOrNull(input.gstRate), allocate: input.allocate ?? false });
      const row = (await col("finance_categories").findOne({ _id: id }))!;
      await auditService.record({ action: "finance.category_created", entityType: "finance_category", entityId: id, after: input });
      return categoryItem(row);
    });
  }

  async updateCategory(actor: AuthContext, id: string, input: { name?: string; gstRate?: string | null; allocate?: boolean; status?: "active" | "inactive"; version: number }): Promise<CategoryItem> {
    return tx(async () => {
      const current = found(await col("finance_categories").findOne({ _id: id }), "Category");
      assertVersion(current as unknown as { version: number }, input.version);
      const { version: _v, ...patch } = input;
      const set = definedOnly(patch) as Record<string, unknown>;
      if ("gstRate" in set) set.gstRate = fixedOrNull(set.gstRate as string | null);
      const row = await col("finance_categories").findOneAndUpdate({ _id: id }, { $set: set, $inc: bumpVersion });
      await auditService.record({ action: "finance.category_updated", entityType: "finance_category", entityId: id, after: patch });
      return categoryItem(row!);
    });
  }

  // ── entries ──

  async list(q: { kind?: string; status?: string; source?: string; categoryId?: string; vendorId?: string; vehicleId?: string; tripId?: string; from?: string; to?: string; cursor?: string; limit: number }): Promise<Page<EntryItem>> {
    const filters: Filter<Doc>[] = [{ deletedAt: null }];
    for (const [field, v] of [
      ["kind", q.kind],
      ["status", q.status],
      ["source", q.source],
      ["categoryId", q.categoryId],
      ["vendorId", q.vendorId],
      ["vehicleId", q.vehicleId],
      ["tripId", q.tripId],
    ] as const) {
      if (v) filters.push({ [field]: v });
    }
    if (q.from) filters.push({ entryDate: { $gte: q.from } });
    if (q.to) filters.push({ entryDate: { $lte: q.to } });
    if (q.cursor) filters.push(beforeCursor("entryDate", q.cursor));
    const rows = await col("finance_entries")
      .find({ $and: filters }, { sort: { entryDate: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: await this.enrich(page), nextCursor: rows.length > q.limit && last ? `${last.entryDate}|${last._id}` : null };
  }

  async get(id: string): Promise<EntryItem> {
    return (await this.enrich([await this.lock(id)]))[0]!;
  }

  async create(actor: AuthContext, input: EntryInput): Promise<EntryItem> {
    const id = uuidv7();
    await tx(async () => {
      await assertOpenPeriod(actor.tenantId!, input.entryDate);
      const cat = found(await col("finance_categories").findOne({ _id: input.categoryId }), "Category");
      if (cat.kind !== input.kind) throw Errors.validation([{ path: "categoryId", message: `Choose an ${input.kind} category` }]);
      if (cat.status !== "active") throw Errors.validation([{ path: "categoryId", message: "The category is inactive" }]);
      const vendor = await col("vendors").findOne({ _id: input.vendorId, deletedAt: null }, { projection: { _id: 1 } });
      if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
      if (input.vehicleId) {
        const v = await col("vehicles").findOne({ _id: input.vehicleId }, { projection: { vendorId: 1 } });
        if (!v || v.vendorId !== input.vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle must belong to the vendor" }]);
      }
      if (input.tripId) {
        const t = await col("trips").findOne({ _id: input.tripId }, { projection: { vendorId: 1 } });
        if (!t || t.vendorId !== input.vendorId) throw Errors.validation([{ path: "tripId", message: "The trip must belong to the vendor" }]);
      }
      if (input.receiptFileId) await this.assertFile(input.receiptFileId);
      const amount = fixed(input.amount);
      const tax = fixed(input.taxAmount ?? "0.00");
      await col("finance_entries").insertOne({
        id,
        tenantId: actor.tenantId!,
        vendorId: input.vendorId,
        vehicleId: input.vehicleId ?? null,
        tripId: input.tripId ?? null,
        driverId: input.driverId ?? null,
        categoryId: input.categoryId,
        kind: input.kind,
        entryDate: input.entryDate,
        amount,
        taxAmount: tax,
        total: addAmounts(amount, tax),
        reference: input.reference ?? null,
        description: input.description ?? null,
        supplierId: input.supplierId ?? null,
        customerId: input.customerId ?? null,
        receiptFileId: input.receiptFileId ?? null,
        status: input.submit ? "submitted" : "draft",
        submittedAt: input.submit ? new Date() : null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await auditService.record({ action: "finance.entry_created", entityType: "finance_entry", entityId: id, after: { kind: input.kind, amount: input.amount, category: cat.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: Partial<EntryInput> & { version: number }): Promise<EntryItem> {
    await tx(async () => {
      const current = await this.lock(id);
      assertVersion(current as unknown as { version: number }, input.version);
      if (!["draft", "submitted", "rejected"].includes(current.status)) throw Errors.conflict("Only draft, submitted or rejected entries can be edited.");
      if (input.entryDate) await assertOpenPeriod(actor.tenantId!, input.entryDate);
      const { version: _v, submit: _s, ...fields } = input;
      const patch = definedOnly(fields) as Record<string, unknown>;
      if (typeof patch.amount === "string") patch.amount = fixed(patch.amount);
      if (typeof patch.taxAmount === "string") patch.taxAmount = fixed(patch.taxAmount);
      const amount = (patch.amount as string | undefined) ?? current.amount;
      const tax = (patch.taxAmount as string | undefined) ?? current.taxAmount;
      await col("finance_entries").updateOne(
        { _id: id },
        { $set: { ...patch, total: addAmounts(amount, tax), status: current.status === "rejected" ? "draft" : current.status, rejectReason: null, updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await auditService.record({ action: "finance.entry_updated", entityType: "finance_entry", entityId: id, after: { fields: Object.keys(patch) } });
    });
    return this.get(id);
  }

  /** submit (creator) → approve / reject (finance.approve) → post (finance.post). An approver with posting rights can approve and post in one step. */
  async transition(actor: AuthContext, id: string, action: "submit" | "approve" | "reject" | "post", input: { reason?: string | null; version: number }): Promise<EntryItem> {
    const need = { submit: "finance.create", approve: "finance.approve", reject: "finance.approve", post: "finance.post" } as const;
    if (!actor.permissions.has(need[action])) throw Errors.forbidden();
    await tx(async () => {
      const e = await this.lock(id);
      assertVersion(e as unknown as { version: number }, input.version);
      const from = e.status as string;
      const allowed: Record<typeof action, string[]> = { submit: ["draft"], approve: ["submitted", "draft"], reject: ["submitted"], post: ["approved", "submitted"] };
      if (!allowed[action].includes(from)) throw Errors.conflict(`A ${from} entry cannot be ${action === "submit" ? "submitted" : action === "post" ? "posted" : `${action}d`}.`);
      if (action === "post" && from === "submitted" && !actor.permissions.has("finance.approve")) throw Errors.forbidden("Approve the entry first.");
      if (action === "reject" && !input.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
      if (action === "post") await assertOpenPeriod(actor.tenantId!, e.entryDate);
      const now = new Date();
      const patch: Record<string, unknown> =
        action === "submit"
          ? { status: "submitted", submittedAt: now }
          : action === "approve"
            ? { status: "approved", approvedBy: actor.userId, approvedAt: now }
            : action === "reject"
              ? { status: "rejected", rejectReason: input.reason ?? null }
              : { status: "posted", postedBy: actor.userId, postedAt: now, ...(from === "submitted" ? { approvedBy: actor.userId, approvedAt: now } : {}) };
      await col("finance_entries").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({ action: `finance.entry_${action === "submit" ? "submitted" : action === "post" ? "posted" : `${action}d`}`, entityType: "finance_entry", entityId: id, before: { status: from }, after: { status: patch.status, reason: input.reason ?? null } });
      if (action === "post") {
        await eventsService.emit({ type: "finance.entry_posted", aggregateType: "finance_entry", aggregateId: id, vendorId: e.vendorId, payload: { entryId: id, kind: e.kind, total: e.total } });
      }
    });
    return this.get(id);
  }

  /** Correct a posted entry: a posted reversal with negated amounts, dated today (or the original date if still open). */
  async reverse(actor: AuthContext, id: string, input: { reason?: string | null; version: number }): Promise<EntryItem> {
    if (!input.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
    const reversalId = uuidv7();
    await tx(async () => {
      const e = await this.lock(id);
      assertVersion(e as unknown as { version: number }, input.version);
      if (e.status !== "posted") throw Errors.conflict("Only posted entries are reversed; edit or reject the others.");
      if (e.reversesId) throw Errors.conflict("A reversal cannot be reversed.");
      if (e.reversedById) throw Errors.conflict("This entry was already reversed.");
      const settings = await tenantSettings();
      const until = await closedUntil(actor.tenantId!);
      const day = until && e.entryDate <= until ? settings.today : e.entryDate;
      const neg = (v: string) => subtractAmounts("0.00", v);
      const now = new Date();
      await col("finance_entries").insertOne({
        ...e,
        _id: reversalId,
        id: reversalId,
        entryDate: day,
        amount: neg(e.amount),
        taxAmount: neg(e.taxAmount),
        total: neg(e.total),
        description: `Reversal: ${input.reason}`,
        reversesId: e._id,
        reversedById: null,
        sourceId: e.sourceId,
        status: "posted",
        approvedBy: actor.userId,
        approvedAt: now,
        postedBy: actor.userId,
        postedAt: now,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        version: 1,
      });
      // Posted entries are history (finance_entries_immutable): only the link to the reversal is set.
      await col("finance_entries").updateOne({ _id: e._id }, { $set: { reversedById: reversalId } });
      await auditService.record({ action: "finance.entry_reversed", entityType: "finance_entry", entityId: id, after: { reversalId, reason: input.reason } });
    });
    return this.get(reversalId);
  }

  async closePeriod(actor: AuthContext, until: string | null): Promise<{ closedUntil: string | null }> {
    return tx(async () => {
      const settings = await tenantSettings();
      if (until && until >= settings.today) throw Errors.validation([{ path: "until", message: "Close only past dates" }]);
      const before = await closedUntil(actor.tenantId!);
      // jsonb_set(settings, '{finance}', settings->'finance' || {closedUntil}) — settings may be null.
      await sys("tenants").updateOne({ _id: actor.tenantId! }, [
        {
          $set: {
            settings: {
              $mergeObjects: [{ $ifNull: ["$settings", {}] }, { finance: { $mergeObjects: [{ $ifNull: ["$settings.finance", {}] }, { closedUntil: { $literal: until } }] } }],
            },
            updatedAt: "$$NOW",
          },
        },
      ]);
      await auditService.record({ action: until ? "finance.period_closed" : "finance.period_reopened", entityType: "tenant", entityId: actor.tenantId!, before: { closedUntil: before }, after: { closedUntil: until } });
      return { closedUntil: until };
    });
  }

  // ── P&L ──

  /**
   * P&L from posted entries. Vehicle view: vendor-level expenses (no vehicle, e.g. insurance)
   * are allocated to the vendor's vehicles by distance driven in the period (equally if none).
   */
  async pnl(q: { from: string; to: string; groupBy: "vehicle" | "vendor"; vendorId?: string; vehicleId?: string }): Promise<PnlResponse> {
    if (q.to < q.from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    const settings = await tenantSettings();
    const scope: Document = { status: "posted", entryDate: { $gte: q.from, $lte: q.to }, deletedAt: null };
    if (q.vendorId) scope.vendorId = q.vendorId;
    const cats = await col("finance_categories").find({}, { sort: { kind: 1, sortOrder: 1 } }).toArray();
    const sums = (
      await col("finance_entries").aggregate([
        { $match: scope },
        { $group: { _id: { vendorId: "$vendorId", vehicleId: "$vehicleId", categoryId: "$categoryId", kind: "$kind" }, amount: { $sum: { $toDecimal: "$amount" } } } },
      ])
    ).map((r) => ({ vendorId: r._id.vendorId as string, vehicleId: (r._id.vehicleId ?? null) as string | null, categoryId: r._id.categoryId as string, kind: r._id.kind as string, amount: decOut(r.amount) }));
    // (completed_at at time zone <tenant tz>)::date between from and to
    const tripRows = (
      await col("trips").aggregate([
        { $match: { status: "completed", deletedAt: null, ...(q.vendorId ? { vendorId: q.vendorId } : {}) } },
        { $addFields: { _day: { $dateToString: { format: "%Y-%m-%d", date: "$completedAt", timezone: settings.timezone } } } },
        { $match: { _day: { $gte: q.from, $lte: q.to } } },
        { $group: { _id: { vendorId: "$vendorId", vehicleId: "$vehicleId" }, km: { $sum: { $toDecimal: { $ifNull: ["$actualDistanceKm", "0"] } } }, n: { $sum: 1 } } },
      ])
    ).map((r) => ({ vendorId: r._id.vendorId as string, vehicleId: (r._id.vehicleId ?? null) as string | null, km: decOut(r.km, 1), n: r.n as number }));
    const monthRows = (
      await col("finance_entries").aggregate([
        { $match: { ...scope, ...(q.vehicleId ? { vehicleId: q.vehicleId } : {}) } },
        { $group: { _id: { month: { $substrCP: ["$entryDate", 0, 7] }, kind: "$kind" }, amount: { $sum: { $toDecimal: "$amount" } } } },
        { $sort: { "_id.month": 1 } },
      ])
    ).map((r) => ({ month: r._id.month as string, kind: r._id.kind as string, amount: decOut(r.amount) }));
    const catById = new Map(cats.map((c) => [c._id, c]));

    type Acc = { revenue: string; expenses: string; allocated: string; byCategory: Record<string, string>; km: number; trips: number };
    const blank = (): Acc => ({ revenue: "0.00", expenses: "0.00", allocated: "0.00", byCategory: {}, km: 0, trips: 0 });
    const add = (a: Acc, code: string, kind: string, amount: string, allocated = false) => {
      a.byCategory[code] = addAmounts(a.byCategory[code] ?? "0.00", amount);
      if (kind === "income") a.revenue = addAmounts(a.revenue, amount);
      else if (allocated) a.allocated = addAmounts(a.allocated, amount);
      else a.expenses = addAmounts(a.expenses, amount);
    };
    const rows = new Map<string, Acc>();
    const at = (key: string) => rows.get(key) ?? (rows.set(key, blank()), rows.get(key)!);
    const totals = blank();

    for (const t of tripRows) {
      const key = q.groupBy === "vendor" ? t.vendorId : t.vehicleId;
      if (!key) continue;
      const a = at(key);
      a.km += num(t.km);
      a.trips += t.n;
      totals.km += num(t.km);
      totals.trips += t.n;
    }
    const unassigned: typeof sums = [];
    for (const s of sums) {
      const code = (catById.get(s.categoryId)?.code as string | undefined) ?? "other";
      add(totals, code, s.kind, s.amount);
      if (q.groupBy === "vendor") add(at(s.vendorId), code, s.kind, s.amount);
      else if (s.vehicleId) add(at(s.vehicleId), code, s.kind, s.amount);
      else unassigned.push(s);
    }
    // Vehicle view: share vendor-level amounts across the vendor's vehicles by distance.
    if (q.groupBy === "vehicle" && unassigned.length) {
      const fleet = await col("vehicles").find({ deletedAt: null, lifecycleStatus: { $ne: "archived" } }, { projection: { _id: 1, vendorId: 1 } }).toArray();
      for (const s of unassigned) {
        const mine = fleet.filter((v) => v.vendorId === s.vendorId);
        if (!mine.length) continue;
        const parts = allocateAmount(s.amount, mine.map((v) => tripRows.filter((t) => t.vehicleId === v._id).reduce((k, t) => k + num(t.km), 0)));
        const code = (catById.get(s.categoryId)?.code as string | undefined) ?? "other";
        mine.forEach((v, i) => add(at(v._id), code, s.kind, parts[i]!, s.kind === "expense"));
      }
    }

    const finish = (a: Acc): PnlLine => {
      // Profit is exact (decimal); the ratios below are reported as numbers, as before.
      const costStr = addAmounts(a.expenses, a.allocated);
      const profitStr = subtractAmounts(a.revenue, costStr);
      const cost = num(costStr);
      const profit = num(profitStr);
      return {
        revenue: a.revenue,
        expenses: a.expenses,
        allocated: a.allocated,
        profit: profitStr,
        marginPct: num(a.revenue) > 0 ? Math.round((profit / num(a.revenue)) * 1000) / 10 : null,
        distanceKm: Math.round(a.km * 10) / 10,
        trips: a.trips,
        costPerKm: a.km > 0 ? round2(cost / a.km) : null,
        profitPerKm: a.km > 0 ? round2(profit / a.km) : null,
        byCategory: a.byCategory,
      };
    };

    const ids = [...rows.keys()].filter((k) => !q.vehicleId || k === q.vehicleId);
    let names: { id: string; name: string; vendorName: string | null }[];
    if (q.groupBy === "vendor") {
      names = (await col("vendors").find({ _id: { $in: ids } }, { projection: { _id: 1, name: 1 } }).toArray()).map((v) => ({ id: v._id, name: v.name as string, vendorName: null }));
    } else {
      // vehicles inner join vendors
      const vehs = await col("vehicles").find({ _id: { $in: ids } }, { projection: { _id: 1, registrationNumber: 1, vendorId: 1 } }).toArray();
      const vens = await col("vendors").find({ _id: { $in: [...new Set(vehs.map((v) => v.vendorId as string))] } }, { projection: { _id: 1, name: 1 } }).toArray();
      const vendorName = new Map(vens.map((v) => [v._id, v.name as string]));
      names = vehs.filter((v) => vendorName.has(v.vendorId)).map((v) => ({ id: v._id, name: v.registrationNumber as string, vendorName: vendorName.get(v.vendorId)! }));
    }
    const months = new Map<string, { revenue: string; expenses: string }>();
    for (const r of monthRows) {
      const m = months.get(r.month) ?? { revenue: "0.00", expenses: "0.00" };
      if (r.kind === "income") m.revenue = addAmounts(m.revenue, r.amount);
      else m.expenses = addAmounts(m.expenses, r.amount);
      months.set(r.month, m);
    }
    return {
      from: q.from,
      to: q.to,
      categories: cats.map((c) => ({ code: c.code as string, name: c.name as string, kind: c.kind as "income" | "expense" })),
      totals: q.vehicleId && rows.get(q.vehicleId) ? finish(rows.get(q.vehicleId)!) : finish(totals),
      rows: names.map((n) => ({ id: n.id, name: n.name, vendorName: n.vendorName, ...finish(rows.get(n.id)!) })).sort((a, b) => cmpDec(b.profit, a.profit)),
      months: [...months.entries()].map(([month, v]) => ({ month, ...v, profit: subtractAmounts(v.revenue, v.expenses) })),
    };
  }

  // ── internals ──

  /** SELECT … FOR UPDATE → a read inside the ambient transaction (conflicting writes retry). */
  private async lock(id: string): Promise<EntryRow> {
    return found(await col("finance_entries").findOne({ _id: id, deletedAt: null }), "Entry");
  }

  private async assertFile(fileId: string): Promise<void> {
    const f = await col("files").findOne({ _id: fileId, deletedAt: null });
    if (!f || f.status !== "uploaded") throw Errors.validation([{ path: "receiptFileId", message: "Attach an uploaded file" }]);
  }

  private async enrich(rows: EntryRow[]): Promise<EntryItem[]> {
    if (!rows.length) return [];
    const pick = (f: (r: EntryRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x))];
    const cats = await col("finance_categories").find({ _id: { $in: pick((r) => r.categoryId) } }).toArray();
    const vendorRows = await col("vendors").find({ _id: { $in: pick((r) => r.vendorId) } }, { projection: { _id: 1, name: 1 } }).toArray();
    const vehicleRows = await col("vehicles").find({ _id: { $in: pick((r) => r.vehicleId) } }, { projection: { _id: 1, registrationNumber: 1 } }).toArray();
    const tripRows = await col("trips").find({ _id: { $in: pick((r) => r.tripId) } }, { projection: { _id: 1, code: 1 } }).toArray();
    const fileRows = await col("files").find({ _id: { $in: pick((r) => r.receiptFileId) } }, { projection: { _id: 1, fileName: 1 } }).toArray();
    return rows.map((r) => {
      const c = cats.find((x) => x._id === r.categoryId);
      const v = vehicleRows.find((x) => x._id === r.vehicleId);
      const t = tripRows.find((x) => x._id === r.tripId);
      const f = fileRows.find((x) => x._id === r.receiptFileId);
      return {
        id: r._id,
        kind: r.kind as EntryItem["kind"],
        category: { id: r.categoryId, code: c?.code ?? "", name: c?.name ?? "—" },
        vendor: { id: r.vendorId, name: vendorRows.find((x) => x._id === r.vendorId)?.name ?? "—" },
        vehicle: v ? { id: v._id, registrationNumber: v.registrationNumber } : null,
        trip: t ? { id: t._id, code: t.code } : null,
        entryDate: r.entryDate,
        amount: r.amount,
        taxAmount: r.taxAmount,
        total: r.total,
        reference: r.reference ?? null,
        description: r.description ?? null,
        status: r.status as EntryItem["status"],
        source: r.source as EntryItem["source"],
        reversesId: r.reversesId ?? null,
        reversedById: r.reversedById ?? null,
        receipt: f ? { id: f._id, fileName: f.fileName } : null,
        rejectReason: r.rejectReason ?? null,
        postedAt: (r.postedAt as Date | null)?.toISOString() ?? null,
        createdAt: (r.createdAt as Date).toISOString(),
        version: r.version,
      };
    });
  }
}

export const financeService = new FinanceService();
