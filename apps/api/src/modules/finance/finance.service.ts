import { Injectable } from "@nestjs/common";
import type { CategoryItem, EntryInput, EntryItem, Page, PnlLine, PnlResponse } from "@vms/contracts";
import { files, financeCategories, financeEntries, type Transaction, tenants, trips, vehicles, vendors } from "@vms/db";
import { addAmounts, allocateAmount, subtractAmounts, uuidv7 } from "@vms/domain";
import { and, asc, desc, eq, gte, inArray, isNull, lte, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { assertVersion, bumpVersion, definedOnly, found, inOrder } from "../../common/query";
import { tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";
import { assertOpenPeriod, closedUntil, ensureCategories } from "./postings";

type EntryRow = typeof financeEntries.$inferSelect;
const NONE = "00000000-0000-0000-0000-000000000000";
const num = (s: string) => Number(s);
const round2 = (n: number) => Math.round(n * 100) / 100;

function categoryItem(c: typeof financeCategories.$inferSelect): CategoryItem {
  return { id: c.id, kind: c.kind as CategoryItem["kind"], code: c.code, name: c.name, gstRate: c.gstRate, allocate: c.allocate, system: c.system, status: c.status as CategoryItem["status"], version: c.version };
}

@Injectable()
export class FinanceService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  // ── categories ──

  categories(actor: AuthContext): Promise<CategoryItem[]> {
    return this.db.tx(async (tx) => {
      await ensureCategories(tx, actor.tenantId!);
      return (await tx.select().from(financeCategories).orderBy(asc(financeCategories.kind), asc(financeCategories.sortOrder), asc(financeCategories.name))).map(categoryItem);
    });
  }

  async createCategory(actor: AuthContext, input: { kind: "income" | "expense"; code: string; name: string; gstRate?: string | null; allocate?: boolean }): Promise<CategoryItem> {
    return this.db.tx(async (tx) => {
      await ensureCategories(tx, actor.tenantId!);
      const exists = (await tx.select({ id: financeCategories.id }).from(financeCategories).where(eq(financeCategories.code, input.code)))[0];
      if (exists) throw Errors.conflict(`A category with code ${input.code} already exists.`);
      const [row] = await tx
        .insert(financeCategories)
        .values({ id: uuidv7(), tenantId: actor.tenantId!, kind: input.kind, code: input.code, name: input.name, gstRate: input.gstRate ?? null, allocate: input.allocate ?? false })
        .returning();
      await this.audit.record(tx, { action: "finance.category_created", entityType: "finance_category", entityId: row!.id, after: input });
      return categoryItem(row!);
    });
  }

  async updateCategory(actor: AuthContext, id: string, input: { name?: string; gstRate?: string | null; allocate?: boolean; status?: "active" | "inactive"; version: number }): Promise<CategoryItem> {
    return this.db.tx(async (tx) => {
      const current = found((await tx.select().from(financeCategories).where(eq(financeCategories.id, id)).for("update"))[0], "Category");
      assertVersion(current, input.version);
      const { version: _v, ...patch } = input;
      const [row] = await tx
        .update(financeCategories)
        .set({ ...definedOnly(patch), version: bumpVersion(financeCategories.version) })
        .where(eq(financeCategories.id, id))
        .returning();
      await this.audit.record(tx, { action: "finance.category_updated", entityType: "finance_category", entityId: id, after: patch });
      return categoryItem(row!);
    });
  }

  // ── entries ──

  list(q: { kind?: string; status?: string; source?: string; categoryId?: string; vendorId?: string; vehicleId?: string; tripId?: string; from?: string; to?: string; cursor?: string; limit: number }): Promise<Page<EntryItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(financeEntries.deletedAt)];
      for (const [col, v] of [
        [financeEntries.kind, q.kind],
        [financeEntries.status, q.status],
        [financeEntries.source, q.source],
        [financeEntries.categoryId, q.categoryId],
        [financeEntries.vendorId, q.vendorId],
        [financeEntries.vehicleId, q.vehicleId],
        [financeEntries.tripId, q.tripId],
      ] as const) {
        if (v) filters.push(eq(col, v));
      }
      if (q.from) filters.push(gte(financeEntries.entryDate, q.from));
      if (q.to) filters.push(lte(financeEntries.entryDate, q.to));
      if (q.cursor) {
        const [d, id] = q.cursor.split("|");
        filters.push(sql`(${financeEntries.entryDate}, ${financeEntries.id}) < (${d}::date, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(financeEntries)
        .where(and(...filters))
        .orderBy(desc(financeEntries.entryDate), desc(financeEntries.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.enrich(tx, page), nextCursor: rows.length > q.limit && last ? `${last.entryDate}|${last.id}` : null };
    });
  }

  get(id: string): Promise<EntryItem> {
    return this.db.tx(async (tx) => (await this.enrich(tx, [await this.lock(tx, id, false)]))[0]!);
  }

  async create(actor: AuthContext, input: EntryInput): Promise<EntryItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      await assertOpenPeriod(tx, actor.tenantId!, input.entryDate);
      const cat = found((await tx.select().from(financeCategories).where(eq(financeCategories.id, input.categoryId)))[0], "Category");
      if (cat.kind !== input.kind) throw Errors.validation([{ path: "categoryId", message: `Choose an ${input.kind} category` }]);
      if (cat.status !== "active") throw Errors.validation([{ path: "categoryId", message: "The category is inactive" }]);
      const vendor = (await tx.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.id, input.vendorId), isNull(vendors.deletedAt))))[0];
      if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
      if (input.vehicleId) {
        const v = (await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, input.vehicleId)))[0];
        if (!v || v.vendorId !== input.vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle must belong to the vendor" }]);
      }
      if (input.tripId) {
        const t = (await tx.select({ vendorId: trips.vendorId }).from(trips).where(eq(trips.id, input.tripId)))[0];
        if (!t || t.vendorId !== input.vendorId) throw Errors.validation([{ path: "tripId", message: "The trip must belong to the vendor" }]);
      }
      if (input.receiptFileId) await this.assertFile(tx, input.receiptFileId);
      const tax = input.taxAmount ?? "0.00";
      await tx.insert(financeEntries).values({
        id,
        tenantId: actor.tenantId!,
        vendorId: input.vendorId,
        vehicleId: input.vehicleId ?? null,
        tripId: input.tripId ?? null,
        driverId: input.driverId ?? null,
        categoryId: input.categoryId,
        kind: input.kind,
        entryDate: input.entryDate,
        amount: input.amount,
        taxAmount: tax,
        total: addAmounts(input.amount, tax),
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
      await this.audit.record(tx, { action: "finance.entry_created", entityType: "finance_entry", entityId: id, after: { kind: input.kind, amount: input.amount, category: cat.code } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: Partial<EntryInput> & { version: number }): Promise<EntryItem> {
    await this.db.tx(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      if (!["draft", "submitted", "rejected"].includes(current.status)) throw Errors.conflict("Only draft, submitted or rejected entries can be edited.");
      if (input.entryDate) await assertOpenPeriod(tx, actor.tenantId!, input.entryDate);
      const { version: _v, submit: _s, ...fields } = input;
      const patch = definedOnly(fields) as Partial<EntryRow>;
      const amount = patch.amount ?? current.amount;
      const tax = patch.taxAmount ?? current.taxAmount;
      await tx
        .update(financeEntries)
        .set({ ...patch, total: addAmounts(amount, tax), status: current.status === "rejected" ? "draft" : current.status, rejectReason: null, updatedBy: actor.userId, version: bumpVersion(financeEntries.version) })
        .where(eq(financeEntries.id, id));
      await this.audit.record(tx, { action: "finance.entry_updated", entityType: "finance_entry", entityId: id, after: { fields: Object.keys(patch) } });
    });
    return this.get(id);
  }

  /** submit (creator) → approve / reject (finance.approve) → post (finance.post). An approver with posting rights can approve and post in one step. */
  async transition(actor: AuthContext, id: string, action: "submit" | "approve" | "reject" | "post", input: { reason?: string | null; version: number }): Promise<EntryItem> {
    const need = { submit: "finance.create", approve: "finance.approve", reject: "finance.approve", post: "finance.post" } as const;
    if (!actor.permissions.has(need[action])) throw Errors.forbidden();
    await this.db.tx(async (tx) => {
      const e = await this.lock(tx, id);
      assertVersion(e, input.version);
      const from = e.status;
      const allowed: Record<typeof action, string[]> = { submit: ["draft"], approve: ["submitted", "draft"], reject: ["submitted"], post: ["approved", "submitted"] };
      if (!allowed[action].includes(from)) throw Errors.conflict(`A ${from} entry cannot be ${action === "submit" ? "submitted" : action === "post" ? "posted" : `${action}d`}.`);
      if (action === "post" && from === "submitted" && !actor.permissions.has("finance.approve")) throw Errors.forbidden("Approve the entry first.");
      if (action === "reject" && !input.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
      if (action === "post") await assertOpenPeriod(tx, actor.tenantId!, e.entryDate);
      const now = new Date();
      const patch: Partial<EntryRow> =
        action === "submit"
          ? { status: "submitted", submittedAt: now }
          : action === "approve"
            ? { status: "approved", approvedBy: actor.userId, approvedAt: now }
            : action === "reject"
              ? { status: "rejected", rejectReason: input.reason ?? null }
              : { status: "posted", postedBy: actor.userId, postedAt: now, ...(from === "submitted" ? { approvedBy: actor.userId, approvedAt: now } : {}) };
      await tx
        .update(financeEntries)
        .set({ ...patch, updatedBy: actor.userId, version: bumpVersion(financeEntries.version) })
        .where(eq(financeEntries.id, id));
      await this.audit.record(tx, { action: `finance.entry_${action === "submit" ? "submitted" : action === "post" ? "posted" : `${action}d`}`, entityType: "finance_entry", entityId: id, before: { status: from }, after: { status: patch.status, reason: input.reason ?? null } });
      if (action === "post") {
        await this.events.emit(tx, { type: "finance.entry_posted", aggregateType: "finance_entry", aggregateId: id, vendorId: e.vendorId, payload: { entryId: id, kind: e.kind, total: e.total } });
      }
    });
    return this.get(id);
  }

  /** Correct a posted entry: a posted reversal with negated amounts, dated today (or the original date if still open). */
  async reverse(actor: AuthContext, id: string, input: { reason?: string | null; version: number }): Promise<EntryItem> {
    if (!input.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
    const reversalId = uuidv7();
    await this.db.tx(async (tx) => {
      const e = await this.lock(tx, id);
      assertVersion(e, input.version);
      if (e.status !== "posted") throw Errors.conflict("Only posted entries are reversed; edit or reject the others.");
      if (e.reversesId) throw Errors.conflict("A reversal cannot be reversed.");
      if (e.reversedById) throw Errors.conflict("This entry was already reversed.");
      const settings = await tenantSettings(tx);
      const until = await closedUntil(tx, actor.tenantId!);
      const day = until && e.entryDate <= until ? settings.today : e.entryDate;
      const neg = (v: string) => subtractAmounts("0.00", v);
      const now = new Date();
      await tx.insert(financeEntries).values({
        ...e,
        id: reversalId,
        entryDate: day,
        amount: neg(e.amount),
        taxAmount: neg(e.taxAmount),
        total: neg(e.total),
        description: `Reversal: ${input.reason}`,
        reversesId: e.id,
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
      await tx.update(financeEntries).set({ reversedById: reversalId }).where(eq(financeEntries.id, e.id));
      await this.audit.record(tx, { action: "finance.entry_reversed", entityType: "finance_entry", entityId: id, after: { reversalId, reason: input.reason } });
    });
    return this.get(reversalId);
  }

  async closePeriod(actor: AuthContext, until: string | null): Promise<{ closedUntil: string | null }> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      if (until && until >= settings.today) throw Errors.validation([{ path: "until", message: "Close only past dates" }]);
      const before = await closedUntil(tx, actor.tenantId!);
      await tx
        .update(tenants)
        .set({ settings: sql`jsonb_set(coalesce(${tenants.settings}, '{}'::jsonb), '{finance}', coalesce(${tenants.settings} -> 'finance', '{}'::jsonb) || ${JSON.stringify({ closedUntil: until })}::jsonb)` })
        .where(eq(tenants.id, actor.tenantId!));
      await this.audit.record(tx, { action: until ? "finance.period_closed" : "finance.period_reopened", entityType: "tenant", entityId: actor.tenantId!, before: { closedUntil: before }, after: { closedUntil: until } });
      return { closedUntil: until };
    });
  }

  // ── P&L ──

  /**
   * P&L from posted entries. Vehicle view: vendor-level expenses (no vehicle, e.g. insurance)
   * are allocated to the vendor's vehicles by distance driven in the period (equally if none).
   */
  pnl(q: { from: string; to: string; groupBy: "vehicle" | "vendor"; vendorId?: string; vehicleId?: string }): Promise<PnlResponse> {
    if (q.to < q.from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const scope: SQL[] = [eq(financeEntries.status, "posted"), gte(financeEntries.entryDate, q.from), lte(financeEntries.entryDate, q.to), isNull(financeEntries.deletedAt)];
      if (q.vendorId) scope.push(eq(financeEntries.vendorId, q.vendorId));
      const [cats, sums, tripRows, monthRows] = await inOrder([
        tx.select().from(financeCategories).orderBy(asc(financeCategories.kind), asc(financeCategories.sortOrder)),
        tx
          .select({ vendorId: financeEntries.vendorId, vehicleId: financeEntries.vehicleId, categoryId: financeEntries.categoryId, kind: financeEntries.kind, amount: sql<string>`sum(${financeEntries.amount})::numeric(14,2)::text` })
          .from(financeEntries)
          .where(and(...scope))
          .groupBy(financeEntries.vendorId, financeEntries.vehicleId, financeEntries.categoryId, financeEntries.kind),
        tx
          .select({ vendorId: trips.vendorId, vehicleId: trips.vehicleId, km: sql<string>`coalesce(sum(${trips.actualDistanceKm}), 0)::text`, n: sql<number>`count(*)::int` })
          .from(trips)
          .where(
            and(
              eq(trips.status, "completed"),
              isNull(trips.deletedAt),
              sql`(${trips.completedAt} at time zone ${settings.timezone})::date between ${q.from}::date and ${q.to}::date`,
              ...(q.vendorId ? [eq(trips.vendorId, q.vendorId)] : []),
            ),
          )
          .groupBy(trips.vendorId, trips.vehicleId),
        tx
          .select({ month: sql<string>`to_char(${financeEntries.entryDate}, 'YYYY-MM')`, kind: financeEntries.kind, amount: sql<string>`sum(${financeEntries.amount})::numeric(14,2)::text` })
          .from(financeEntries)
          .where(and(...scope, ...(q.vehicleId ? [eq(financeEntries.vehicleId, q.vehicleId)] : [])))
          .groupBy(sql`1`, financeEntries.kind)
          .orderBy(sql`1`),
      ]);
      const catById = new Map(cats.map((c) => [c.id, c]));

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
        const code = catById.get(s.categoryId)?.code ?? "other";
        add(totals, code, s.kind, s.amount);
        if (q.groupBy === "vendor") add(at(s.vendorId), code, s.kind, s.amount);
        else if (s.vehicleId) add(at(s.vehicleId), code, s.kind, s.amount);
        else unassigned.push(s);
      }
      // Vehicle view: share vendor-level amounts across the vendor's vehicles by distance.
      if (q.groupBy === "vehicle" && unassigned.length) {
        const fleet = await tx.select({ id: vehicles.id, vendorId: vehicles.vendorId }).from(vehicles).where(and(isNull(vehicles.deletedAt), sql`${vehicles.lifecycleStatus} <> 'archived'`));
        for (const s of unassigned) {
          const mine = fleet.filter((v) => v.vendorId === s.vendorId);
          if (!mine.length) continue;
          const parts = allocateAmount(s.amount, mine.map((v) => tripRows.filter((t) => t.vehicleId === v.id).reduce((k, t) => k + num(t.km), 0)));
          const code = catById.get(s.categoryId)?.code ?? "other";
          mine.forEach((v, i) => add(at(v.id), code, s.kind, parts[i]!, s.kind === "expense"));
        }
      }

      const finish = (a: Acc): PnlLine => {
        const cost = num(addAmounts(a.expenses, a.allocated));
        const profit = round2(num(a.revenue) - cost);
        return {
          revenue: a.revenue,
          expenses: a.expenses,
          allocated: a.allocated,
          profit: profit.toFixed(2),
          marginPct: num(a.revenue) > 0 ? Math.round((profit / num(a.revenue)) * 1000) / 10 : null,
          distanceKm: Math.round(a.km * 10) / 10,
          trips: a.trips,
          costPerKm: a.km > 0 ? round2(cost / a.km) : null,
          profitPerKm: a.km > 0 ? round2(profit / a.km) : null,
          byCategory: a.byCategory,
        };
      };

      const ids = [...rows.keys()].filter((k) => !q.vehicleId || k === q.vehicleId);
      const names =
        q.groupBy === "vendor"
          ? (await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, ids.length ? ids : [NONE]))).map((v) => ({ ...v, vendorName: null as string | null }))
          : await tx
              .select({ id: vehicles.id, name: vehicles.registrationNumber, vendorName: vendors.name })
              .from(vehicles)
              .innerJoin(vendors, eq(vendors.id, vehicles.vendorId))
              .where(inArray(vehicles.id, ids.length ? ids : [NONE]));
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
        categories: cats.map((c) => ({ code: c.code, name: c.name, kind: c.kind as "income" | "expense" })),
        totals: q.vehicleId && rows.get(q.vehicleId) ? finish(rows.get(q.vehicleId)!) : finish(totals),
        rows: names
          .map((n) => ({ id: n.id, name: n.name, vendorName: n.vendorName, ...finish(rows.get(n.id)!) }))
          .sort((a, b) => num(b.profit) - num(a.profit)),
        months: [...months.entries()].map(([month, v]) => ({ month, ...v, profit: subtractAmounts(v.revenue, v.expenses) })),
      };
    });
  }

  // ── internals ──

  private async lock(tx: Transaction, id: string, forUpdate = true): Promise<EntryRow> {
    const qy = tx.select().from(financeEntries).where(and(eq(financeEntries.id, id), isNull(financeEntries.deletedAt)));
    return found((forUpdate ? await qy.for("update") : await qy)[0], "Entry");
  }

  private async assertFile(tx: Transaction, fileId: string): Promise<void> {
    const f = (await tx.select().from(files).where(and(eq(files.id, fileId), isNull(files.deletedAt))))[0];
    if (!f || f.status !== "uploaded") throw Errors.validation([{ path: "receiptFileId", message: "Attach an uploaded file" }]);
  }

  private async enrich(tx: Transaction, rows: EntryRow[]): Promise<EntryItem[]> {
    if (!rows.length) return [];
    const pick = (f: (r: EntryRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x)), NONE];
    const [cats, vendorRows, vehicleRows, tripRows, fileRows] = await inOrder([
      tx.select().from(financeCategories).where(inArray(financeCategories.id, pick((r) => r.categoryId))),
      tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, pick((r) => r.vendorId))),
      tx.select({ id: vehicles.id, reg: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, pick((r) => r.vehicleId))),
      tx.select({ id: trips.id, code: trips.code }).from(trips).where(inArray(trips.id, pick((r) => r.tripId))),
      tx.select({ id: files.id, name: files.fileName }).from(files).where(inArray(files.id, pick((r) => r.receiptFileId))),
    ]);
    return rows.map((r) => {
      const c = cats.find((x) => x.id === r.categoryId);
      const v = vehicleRows.find((x) => x.id === r.vehicleId);
      const t = tripRows.find((x) => x.id === r.tripId);
      const f = fileRows.find((x) => x.id === r.receiptFileId);
      return {
        id: r.id,
        kind: r.kind as EntryItem["kind"],
        category: { id: r.categoryId, code: c?.code ?? "", name: c?.name ?? "—" },
        vendor: { id: r.vendorId, name: vendorRows.find((x) => x.id === r.vendorId)?.name ?? "—" },
        vehicle: v ? { id: v.id, registrationNumber: v.reg } : null,
        trip: t ? { id: t.id, code: t.code } : null,
        entryDate: r.entryDate,
        amount: r.amount,
        taxAmount: r.taxAmount,
        total: r.total,
        reference: r.reference,
        description: r.description,
        status: r.status as EntryItem["status"],
        source: r.source as EntryItem["source"],
        reversesId: r.reversesId,
        reversedById: r.reversedById,
        receipt: f ? { id: f.id, fileName: f.name } : null,
        rejectReason: r.rejectReason,
        postedAt: r.postedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }
}
