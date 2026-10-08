import { Injectable } from "@nestjs/common";
import type { ComponentItem, MaintenanceSummary, Page, PlanItem, WorkOrderDetail, WorkOrderInput, WorkOrderItem } from "@vms/contracts";
import { financeEntries, financeCategories, maintenancePlans, suppliers, type Transaction, vehicleComponents, vehicles, vehicleStates, vendors, workOrderLines, workOrders } from "@vms/db";
import { addAmounts, maintenanceStatus, nextDue, uuidv7 } from "@vms/domain";
import { and, asc, desc, eq, gte, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, found } from "../../common/query";
import { tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AlertEngine } from "../alerts/alert-engine";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";
import { postAutomatic } from "../finance/postings";

type PlanRow = typeof maintenancePlans.$inferSelect;
type WorkOrderRow = typeof workOrders.$inferSelect;
type ComponentRow = typeof vehicleComponents.$inferSelect;

const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Current odometer: the larger of the vehicle record and the tracker's latest reading. */
export async function currentOdometers(tx: Transaction, vehicleIds: string[]): Promise<Map<string, number | null>> {
  if (!vehicleIds.length) return new Map();
  const rows = await tx
    .select({ id: vehicles.id, recorded: vehicles.odometerKm, tracked: vehicleStates.odometerKm })
    .from(vehicles)
    .leftJoin(vehicleStates, eq(vehicleStates.vehicleId, vehicles.id))
    .where(inArray(vehicles.id, vehicleIds));
  return new Map(rows.map((r) => [r.id, r.recorded === null && r.tracked === null ? null : Math.max(num(r.recorded) ?? 0, num(r.tracked) ?? 0)]));
}

@Injectable()
export class MaintenanceService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly alerts: AlertEngine,
  ) {}

  // ── plans ──

  plans(q: { vehicleId?: string; vendorId?: string; due: "due" | "all" }): Promise<PlanItem[]> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(maintenancePlans.deletedAt)];
      if (q.vehicleId) filters.push(eq(maintenancePlans.vehicleId, q.vehicleId));
      if (q.vendorId) filters.push(eq(maintenancePlans.vendorId, q.vendorId));
      const rows = await tx.select().from(maintenancePlans).where(and(...filters)).orderBy(asc(maintenancePlans.nextDueOn));
      const items = await this.planItems(tx, rows);
      const rank = { overdue: 0, due_soon: 1, ok: 2 };
      const sorted = items.sort((a, b) => rank[a.dueStatus] - rank[b.dueStatus] || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
      return q.due === "due" ? sorted.filter((p) => p.dueStatus !== "ok" && p.status === "active") : sorted;
    });
  }

  async createPlan(actor: AuthContext, input: { vehicleId: string; name: string; intervalDays?: number | null; intervalKm?: number | null; intervalHours?: number | null; lastDoneOn?: string | null; lastDoneKm?: string | null; remindDays: number; remindKm: number; notes?: string | null }): Promise<PlanItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const v = found((await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, input.vehicleId)))[0], "Vehicle");
      const settings = await tenantSettings(tx);
      const odo = (await currentOdometers(tx, [input.vehicleId])).get(input.vehicleId) ?? null;
      // A new plan counts from its last service, or from today and the current odometer.
      const lastOn = input.lastDoneOn ?? settings.today;
      const lastKm = input.lastDoneKm !== undefined && input.lastDoneKm !== null ? Number(input.lastDoneKm) : odo;
      const due = nextDue({ intervalDays: input.intervalDays ?? null, intervalKm: input.intervalKm ?? null }, lastOn, lastKm);
      await tx.insert(maintenancePlans).values({
        id,
        tenantId: actor.tenantId!,
        vendorId: v.vendorId,
        vehicleId: input.vehicleId,
        name: input.name,
        intervalDays: input.intervalDays ?? null,
        intervalKm: input.intervalKm ?? null,
        intervalHours: input.intervalHours ?? null,
        lastDoneOn: lastOn,
        lastDoneKm: lastKm === null ? null : lastKm.toFixed(1),
        nextDueOn: due.nextDueOn,
        nextDueKm: due.nextDueKm === null ? null : due.nextDueKm.toFixed(1),
        remindDays: input.remindDays,
        remindKm: input.remindKm,
        notes: input.notes ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await this.audit.record(tx, { action: "maintenance.plan_created", entityType: "maintenance_plan", entityId: id, after: { vehicleId: input.vehicleId, name: input.name } });
    });
    return (await this.plans({ due: "all" })).find((p) => p.id === id)!;
  }

  async updatePlan(actor: AuthContext, id: string, input: Partial<{ name: string; intervalDays: number | null; intervalKm: number | null; intervalHours: number | null; lastDoneOn: string | null; lastDoneKm: string | null; remindDays: number; remindKm: number; status: "active" | "paused"; notes: string | null }> & { version: number }): Promise<PlanItem> {
    await this.db.tx(async (tx) => {
      const p = found((await tx.select().from(maintenancePlans).where(eq(maintenancePlans.id, id)).for("update"))[0], "Plan");
      assertVersion(p, input.version);
      const { version: _v, ...patch } = input;
      const merged = { ...p, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as PlanRow;
      if (!merged.intervalDays && !merged.intervalKm && !merged.intervalHours) throw Errors.validation([{ path: "intervalDays", message: "Set an interval in days, km or engine hours" }]);
      const due = nextDue({ intervalDays: merged.intervalDays, intervalKm: merged.intervalKm }, merged.lastDoneOn, num(merged.lastDoneKm));
      await tx
        .update(maintenancePlans)
        .set({ ...patch, nextDueOn: due.nextDueOn, nextDueKm: due.nextDueKm === null ? null : due.nextDueKm.toFixed(1), updatedBy: actor.userId, version: sql`${maintenancePlans.version} + 1` })
        .where(eq(maintenancePlans.id, id));
      await this.audit.record(tx, { action: "maintenance.plan_updated", entityType: "maintenance_plan", entityId: id, after: { fields: Object.keys(patch) } });
    });
    return (await this.plans({ due: "all" })).find((p) => p.id === id)!;
  }

  // ── work orders ──

  listWorkOrders(q: { status?: string; kind?: string; vehicleId?: string; vendorId?: string; cursor?: string; limit: number }): Promise<Page<WorkOrderItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(workOrders.deletedAt)];
      if (q.status === "active") filters.push(inArray(workOrders.status, ["open", "in_progress"]));
      else if (q.status) filters.push(eq(workOrders.status, q.status));
      if (q.kind) filters.push(eq(workOrders.kind, q.kind));
      if (q.vehicleId) filters.push(eq(workOrders.vehicleId, q.vehicleId));
      if (q.vendorId) filters.push(eq(workOrders.vendorId, q.vendorId));
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        filters.push(sql`(${workOrders.createdAt}, ${workOrders.id}) < (${at}::timestamptz, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(workOrders)
        .where(and(...filters))
        .orderBy(desc(workOrders.createdAt), desc(workOrders.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.workOrderItems(tx, page), nextCursor: rows.length > q.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null };
    });
  }

  getWorkOrder(id: string): Promise<WorkOrderDetail> {
    return this.db.tx(async (tx) => {
      const w = found((await tx.select().from(workOrders).where(eq(workOrders.id, id)))[0], "Work order");
      const [item] = await this.workOrderItems(tx, [w]);
      const lines = await tx.select().from(workOrderLines).where(eq(workOrderLines.workOrderId, id)).orderBy(asc(workOrderLines.createdAt));
      const entry = (await tx.select({ id: financeEntries.id }).from(financeEntries).where(and(eq(financeEntries.source, "maintenance"), eq(financeEntries.sourceId, id))))[0];
      return {
        ...item!,
        lines: lines.map((l) => ({ id: l.id, kind: l.kind as "part" | "labour", description: l.description, partNumber: l.partNumber, quantity: l.quantity, unitCost: l.unitCost, amount: l.amount })),
        financeEntryId: entry?.id ?? null,
      };
    });
  }

  async createWorkOrder(actor: AuthContext, input: WorkOrderInput): Promise<WorkOrderDetail> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const v = found((await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, input.vehicleId)))[0], "Vehicle");
      if (input.planId) {
        const plan = found((await tx.select().from(maintenancePlans).where(eq(maintenancePlans.id, input.planId)))[0], "Plan");
        if (plan.vehicleId !== input.vehicleId) throw Errors.validation([{ path: "planId", message: "The plan is for another vehicle" }]);
        const open = await tx.select({ number: workOrders.number }).from(workOrders).where(and(eq(workOrders.planId, plan.id), inArray(workOrders.status, ["open", "in_progress"])));
        if (open.length) throw Errors.conflict(`Work order ${open[0]!.number} is already open for this plan.`);
      }
      if (input.supplierId) found((await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId)))[0], "Workshop");
      const [{ n }] = (await tx.execute<{ n: string }>(sql`select next_tenant_counter('work_order') as n`)).rows as [{ n: string }];
      const totals = await this.writeLines(tx, actor.tenantId!, id, input.lines ?? [], true);
      const tax = input.taxAmount ?? "0.00";
      await tx.insert(workOrders).values({
        id,
        tenantId: actor.tenantId!,
        vendorId: v.vendorId,
        vehicleId: input.vehicleId,
        planId: input.planId ?? null,
        number: `WO-${String(n).padStart(5, "0")}`,
        kind: input.kind,
        priority: input.priority ?? "normal",
        title: input.title,
        description: input.description ?? null,
        supplierId: input.supplierId ?? null,
        scheduledOn: input.scheduledOn ?? null,
        odometerKm: input.odometerKm ?? null,
        partsCost: totals.parts,
        labourCost: totals.labour,
        taxAmount: tax,
        total: addAmounts(addAmounts(totals.parts, totals.labour), tax),
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await this.writeLines(tx, actor.tenantId!, id, input.lines ?? [], false);
      await this.audit.record(tx, { action: "maintenance.work_order_created", entityType: "work_order", entityId: id, after: { vehicleId: input.vehicleId, kind: input.kind, title: input.title } });
      await this.events.emit(tx, { type: "maintenance.work_order_created", aggregateType: "work_order", aggregateId: id, vendorId: v.vendorId, payload: { workOrderId: id, vehicleId: input.vehicleId, kind: input.kind } });
    });
    return this.getWorkOrder(id);
  }

  async updateWorkOrder(actor: AuthContext, id: string, input: Partial<Omit<WorkOrderInput, "vehicleId" | "kind">> & { version: number }): Promise<WorkOrderDetail> {
    await this.db.tx(async (tx) => {
      const w = found((await tx.select().from(workOrders).where(eq(workOrders.id, id)).for("update"))[0], "Work order");
      assertVersion(w, input.version);
      if (w.status === "completed" || w.status === "cancelled") throw Errors.conflict("A closed work order cannot change. Reopen it first.");
      const patch: Partial<WorkOrderRow> = {};
      for (const k of ["priority", "title", "description", "supplierId", "scheduledOn", "odometerKm", "taxAmount", "planId"] as const) {
        if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
      }
      let parts = w.partsCost;
      let labour = w.labourCost;
      if (input.lines) {
        await tx.delete(workOrderLines).where(eq(workOrderLines.workOrderId, id));
        const totals = await this.writeLines(tx, w.tenantId, id, input.lines, false);
        parts = totals.parts;
        labour = totals.labour;
      }
      const tax = patch.taxAmount ?? w.taxAmount;
      await tx
        .update(workOrders)
        .set({ ...patch, partsCost: parts, labourCost: labour, total: addAmounts(addAmounts(parts, labour), tax), updatedBy: actor.userId, version: sql`${workOrders.version} + 1` })
        .where(eq(workOrders.id, id));
      await this.audit.record(tx, { action: "maintenance.work_order_updated", entityType: "work_order", entityId: id, after: { fields: Object.keys(patch), lines: input.lines?.length } });
    });
    return this.getWorkOrder(id);
  }

  /**
   * start → in progress; complete → posts the cost (preventive: maintenance, corrective: repairs),
   * moves the plan's next due date / km and clears its maintenance alert; cancel; reopen a
   * cancelled one.
   */
  async actWorkOrder(actor: AuthContext, id: string, input: { action: "start" | "complete" | "cancel" | "reopen"; completedOn?: string; odometerKm?: string | null; resolution?: string | null; version: number }): Promise<WorkOrderDetail> {
    await this.db.tx(async (tx) => {
      const w = found((await tx.select().from(workOrders).where(eq(workOrders.id, id)).for("update"))[0], "Work order");
      assertVersion(w, input.version);
      const allowed = { start: ["open"], complete: ["open", "in_progress"], cancel: ["open", "in_progress"], reopen: ["cancelled"] }[input.action];
      const verb = { start: "started", complete: "completed", cancel: "cancelled", reopen: "reopened" }[input.action];
      if (!allowed.includes(w.status)) throw Errors.conflict(`A ${w.status.replace("_", " ")} work order cannot be ${verb}.`);
      const now = new Date();
      const settings = await tenantSettings(tx);
      if (input.action === "complete") {
        const doneOn = input.completedOn ?? settings.today;
        if (doneOn > settings.today) throw Errors.validation([{ path: "completedOn", message: "Completion cannot be in the future" }]);
        const odo = input.odometerKm ?? w.odometerKm ?? ((await currentOdometers(tx, [w.vehicleId])).get(w.vehicleId)?.toFixed(1) ?? null);
        await tx
          .update(workOrders)
          .set({ status: "completed", completedAt: new Date(`${doneOn}T${now.toISOString().slice(11)}`), startedAt: w.startedAt ?? now, odometerKm: odo, resolution: input.resolution ?? w.resolution, updatedBy: actor.userId, version: sql`${workOrders.version} + 1` })
          .where(eq(workOrders.id, id));
        await postAutomatic(tx, {
          tenantId: w.tenantId,
          vendorId: w.vendorId,
          kind: "expense",
          categoryCode: w.kind === "preventive" ? "maintenance" : "repair",
          source: "maintenance",
          sourceId: w.id,
          at: new Date(`${doneOn}T06:30:00Z`),
          amount: addAmounts(w.partsCost, w.labourCost),
          taxAmount: w.taxAmount,
          total: w.total,
          vehicleId: w.vehicleId,
          supplierId: w.supplierId,
          reference: w.number,
          description: w.title,
        });
        if (w.planId) {
          const plan = (await tx.select().from(maintenancePlans).where(eq(maintenancePlans.id, w.planId)))[0];
          if (plan) {
            const due = nextDue(plan, doneOn, num(odo));
            await tx
              .update(maintenancePlans)
              .set({ lastDoneOn: doneOn, lastDoneKm: odo, nextDueOn: due.nextDueOn, nextDueKm: due.nextDueKm === null ? null : due.nextDueKm.toFixed(1), version: sql`${maintenancePlans.version} + 1` })
              .where(eq(maintenancePlans.id, plan.id));
            await this.alerts.autoResolve(tx, w.tenantId, "maintenance_due", plan.id, `Serviced (${w.number})`);
          }
        }
        if (odo) await tx.update(vehicles).set({ odometerKm: sql`greatest(coalesce(${vehicles.odometerKm}, 0), ${odo}::numeric)` }).where(eq(vehicles.id, w.vehicleId));
      } else {
        const status = input.action === "start" ? "in_progress" : input.action === "cancel" ? "cancelled" : "open";
        await tx
          .update(workOrders)
          .set({ status, startedAt: input.action === "start" ? now : w.startedAt, resolution: input.resolution ?? w.resolution, updatedBy: actor.userId, version: sql`${workOrders.version} + 1` })
          .where(eq(workOrders.id, id));
      }
      await this.audit.record(tx, { action: `maintenance.work_order_${verb}`, entityType: "work_order", entityId: id, before: { status: w.status } });
      if (input.action === "complete") await this.events.emit(tx, { type: "maintenance.completed", aggregateType: "work_order", aggregateId: id, vendorId: w.vendorId, payload: { workOrderId: id, vehicleId: w.vehicleId, total: w.total } });
    });
    return this.getWorkOrder(id);
  }

  private async writeLines(tx: Transaction, tenantId: string, workOrderId: string, lines: WorkOrderInput["lines"] & object, dryRun: boolean): Promise<{ parts: string; labour: string }> {
    let parts = "0.00";
    let labour = "0.00";
    const rows = (lines ?? []).map((l) => {
      const amount = (Math.round(Number(l.quantity) * Number(l.unitCost) * 100) / 100).toFixed(2);
      if (l.kind === "part") parts = addAmounts(parts, amount);
      else labour = addAmounts(labour, amount);
      return { id: uuidv7(), tenantId, workOrderId, kind: l.kind, description: l.description, partNumber: l.partNumber ?? null, quantity: l.quantity, unitCost: l.unitCost, amount };
    });
    if (!dryRun && rows.length) await tx.insert(workOrderLines).values(rows);
    return { parts, labour };
  }

  // ── tyres and batteries ──

  components(q: { vehicleId?: string; status?: "fitted" | "removed" }): Promise<ComponentItem[]> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(vehicleComponents.deletedAt)];
      if (q.vehicleId) filters.push(eq(vehicleComponents.vehicleId, q.vehicleId));
      if (q.status) filters.push(eq(vehicleComponents.status, q.status));
      const rows = await tx.select().from(vehicleComponents).where(and(...filters)).orderBy(asc(vehicleComponents.kind), asc(vehicleComponents.position)).limit(1000);
      return this.componentItems(tx, rows);
    });
  }

  async createComponent(actor: AuthContext, input: { vehicleId: string; kind: "tyre" | "battery"; position?: string | null; serialNumber: string; brand?: string | null; model?: string | null; installedOn: string; installedKm?: string | null; cost?: string | null; condition: string; treadMm?: string | null; notes?: string | null }): Promise<ComponentItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const v = found((await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, input.vehicleId)))[0], "Vehicle");
      try {
        await tx.insert(vehicleComponents).values({ id, tenantId: actor.tenantId!, vendorId: v.vendorId, ...input, position: input.position ?? null, createdBy: actor.userId, updatedBy: actor.userId });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A ${input.kind} is already fitted at ${input.position}. Remove it first.`);
        throw err;
      }
      await this.audit.record(tx, { action: "maintenance.component_fitted", entityType: "vehicle_component", entityId: id, after: { kind: input.kind, position: input.position ?? null, serialNumber: input.serialNumber } });
    });
    return (await this.db.tx(async (tx) => this.componentItems(tx, await tx.select().from(vehicleComponents).where(eq(vehicleComponents.id, id)))))[0]!;
  }

  async updateComponent(actor: AuthContext, id: string, input: { condition?: string; treadMm?: string | null; position?: string | null; notes?: string | null; remove?: { removedOn: string; removedKm?: string | null }; version: number }): Promise<ComponentItem> {
    await this.db.tx(async (tx) => {
      const c = found((await tx.select().from(vehicleComponents).where(eq(vehicleComponents.id, id)).for("update"))[0], "Component");
      assertVersion(c, input.version);
      if (input.remove && c.status === "removed") throw Errors.conflict("It is already removed.");
      if (input.remove && input.remove.removedOn < c.installedOn) throw Errors.validation([{ path: "remove.removedOn", message: "Removal is before installation" }]);
      await tx
        .update(vehicleComponents)
        .set({
          ...(input.condition ? { condition: input.condition } : {}),
          ...(input.treadMm !== undefined ? { treadMm: input.treadMm } : {}),
          ...(input.position !== undefined ? { position: input.position } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.remove ? { status: "removed", removedOn: input.remove.removedOn, removedKm: input.remove.removedKm ?? null } : {}),
          updatedBy: actor.userId,
          version: sql`${vehicleComponents.version} + 1`,
        })
        .where(eq(vehicleComponents.id, id));
      await this.audit.record(tx, { action: input.remove ? "maintenance.component_removed" : "maintenance.component_updated", entityType: "vehicle_component", entityId: id });
    });
    return (await this.db.tx(async (tx) => this.componentItems(tx, await tx.select().from(vehicleComponents).where(eq(vehicleComponents.id, id)))))[0]!;
  }

  // ── summary ──

  summary(): Promise<MaintenanceSummary> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const plans = await this.planItems(tx, await tx.select().from(maintenancePlans).where(and(isNull(maintenancePlans.deletedAt), eq(maintenancePlans.status, "active"))));
      const wo = await tx
        .select({ status: workOrders.status, n: sql<number>`count(*)::int` })
        .from(workOrders)
        .where(isNull(workOrders.deletedAt))
        .groupBy(workOrders.status);
      const monthStart = `${settings.today.slice(0, 7)}-01`;
      const [{ done }] = (await tx
        .select({ done: sql<number>`count(*)::int` })
        .from(workOrders)
        .where(and(eq(workOrders.status, "completed"), gte(workOrders.completedAt, new Date(`${monthStart}T00:00:00Z`))))) as [{ done: number }];
      const from = new Date(Date.parse(`${monthStart}T00:00:00Z`));
      from.setUTCMonth(from.getUTCMonth() - 11);
      const cats = await tx.select({ id: financeCategories.id, code: financeCategories.code }).from(financeCategories).where(inArray(financeCategories.code, ["maintenance", "repair", "tyre"]));
      const trend = cats.length
        ? await tx
            .select({ month: sql<string>`to_char(${financeEntries.entryDate}, 'YYYY-MM')`, categoryId: financeEntries.categoryId, total: sql<string>`sum(${financeEntries.amount})::numeric(14,2)::text` })
            .from(financeEntries)
            .where(and(eq(financeEntries.status, "posted"), gte(financeEntries.entryDate, from.toISOString().slice(0, 10)), inArray(financeEntries.categoryId, cats.map((c) => c.id))))
            .groupBy(sql`1`, financeEntries.categoryId)
        : [];
      const months: MaintenanceSummary["costTrend"] = [];
      for (let i = 0; i < 12; i++) {
        const d = new Date(from);
        d.setUTCMonth(from.getUTCMonth() + i);
        const m = d.toISOString().slice(0, 7);
        const sum = (codes: string[]) =>
          trend
            .filter((t) => t.month === m && codes.includes(cats.find((c) => c.id === t.categoryId)?.code ?? ""))
            .reduce((s, t) => s + Number(t.total), 0)
            .toFixed(2);
        months.push({ month: m, preventive: sum(["maintenance"]), corrective: sum(["repair", "tyre"]) });
      }
      const [{ worn }] = (await tx
        .select({ worn: sql<number>`count(*)::int` })
        .from(vehicleComponents)
        .where(and(eq(vehicleComponents.status, "fitted"), inArray(vehicleComponents.condition, ["worn", "replace"]), isNull(vehicleComponents.deletedAt)))) as [{ worn: number }];
      const count = (s: string) => wo.find((x) => x.status === s)?.n ?? 0;
      return {
        plans: { ok: plans.filter((p) => p.dueStatus === "ok").length, dueSoon: plans.filter((p) => p.dueStatus === "due_soon").length, overdue: plans.filter((p) => p.dueStatus === "overdue").length },
        workOrders: { open: count("open"), inProgress: count("in_progress"), completedThisMonth: done },
        costTrend: months,
        componentsToReplace: worn,
      };
    });
  }

  // ── mapping ──

  async planItems(tx: Transaction, rows: PlanRow[]): Promise<PlanItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings(tx);
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId))];
    const odo = await currentOdometers(tx, vehicleIds);
    const vRows = await tx.select({ id: vehicles.id, registrationNumber: vehicles.registrationNumber, vendorId: vehicles.vendorId }).from(vehicles).where(inArray(vehicles.id, vehicleIds));
    const venRows = await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, [...new Set(rows.map((r) => r.vendorId))]));
    const open = await tx
      .select({ id: workOrders.id, planId: workOrders.planId })
      .from(workOrders)
      .where(and(inArray(workOrders.planId, rows.map((r) => r.id)), inArray(workOrders.status, ["open", "in_progress"])));
    return rows.map((r) => {
      const current = odo.get(r.vehicleId) ?? null;
      const st = maintenanceStatus({ nextDueOn: r.nextDueOn, nextDueKm: num(r.nextDueKm), remindDays: r.remindDays, remindKm: r.remindKm }, settings.today, current);
      const v = vRows.find((x) => x.id === r.vehicleId)!;
      return {
        id: r.id,
        vehicle: { id: v.id, registrationNumber: v.registrationNumber },
        vendor: venRows.find((x) => x.id === r.vendorId) ?? { id: r.vendorId, name: "" },
        name: r.name,
        intervalDays: r.intervalDays,
        intervalKm: r.intervalKm,
        intervalHours: r.intervalHours,
        lastDoneOn: r.lastDoneOn,
        lastDoneKm: r.lastDoneKm,
        nextDueOn: r.nextDueOn,
        nextDueKm: r.nextDueKm,
        currentKm: current === null ? null : current.toFixed(1),
        daysLeft: st.daysLeft,
        kmLeft: st.kmLeft,
        dueStatus: st.status,
        remindDays: r.remindDays,
        remindKm: r.remindKm,
        status: r.status as "active" | "paused",
        openWorkOrderId: open.find((o) => o.planId === r.id)?.id ?? null,
        notes: r.notes,
        version: r.version,
      };
    });
  }

  private async workOrderItems(tx: Transaction, rows: WorkOrderRow[]): Promise<WorkOrderItem[]> {
    if (!rows.length) return [];
    const vRows = await tx.select({ id: vehicles.id, registrationNumber: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, [...new Set(rows.map((r) => r.vehicleId))]));
    const venRows = await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, [...new Set(rows.map((r) => r.vendorId))]));
    const planIds = [...new Set(rows.map((r) => r.planId).filter((x): x is string => !!x))];
    const pRows = planIds.length ? await tx.select({ id: maintenancePlans.id, name: maintenancePlans.name }).from(maintenancePlans).where(inArray(maintenancePlans.id, planIds)) : [];
    const supIds = [...new Set(rows.map((r) => r.supplierId).filter((x): x is string => !!x))];
    const sRows = supIds.length ? await tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, supIds)) : [];
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      vehicle: vRows.find((v) => v.id === r.vehicleId)!,
      vendor: venRows.find((v) => v.id === r.vendorId) ?? { id: r.vendorId, name: "" },
      plan: pRows.find((p) => p.id === r.planId) ?? null,
      kind: r.kind as WorkOrderItem["kind"],
      priority: r.priority as WorkOrderItem["priority"],
      status: r.status as WorkOrderItem["status"],
      title: r.title,
      description: r.description,
      supplier: sRows.find((s) => s.id === r.supplierId) ?? null,
      scheduledOn: r.scheduledOn,
      odometerKm: r.odometerKm,
      startedAt: iso(r.startedAt),
      completedAt: iso(r.completedAt),
      partsCost: r.partsCost,
      labourCost: r.labourCost,
      taxAmount: r.taxAmount,
      total: r.total,
      resolution: r.resolution,
      createdAt: r.createdAt.toISOString(),
      version: r.version,
    }));
  }

  private async componentItems(tx: Transaction, rows: ComponentRow[]): Promise<ComponentItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings(tx);
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId))];
    const vRows = await tx.select({ id: vehicles.id, registrationNumber: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, vehicleIds));
    const odo = await currentOdometers(tx, vehicleIds);
    return rows.map((r) => {
      const end = r.removedOn ?? settings.today;
      const endKm = r.removedKm !== null ? Number(r.removedKm) : r.status === "fitted" ? (odo.get(r.vehicleId) ?? null) : null;
      return {
        id: r.id,
        vehicle: vRows.find((v) => v.id === r.vehicleId)!,
        kind: r.kind as "tyre" | "battery",
        position: r.position,
        serialNumber: r.serialNumber,
        brand: r.brand,
        model: r.model,
        installedOn: r.installedOn,
        installedKm: r.installedKm,
        removedOn: r.removedOn,
        removedKm: r.removedKm,
        ageDays: Math.max(0, Math.round((Date.parse(end) - Date.parse(r.installedOn)) / 86_400_000)),
        kmRun: r.installedKm !== null && endKm !== null ? Math.max(0, Math.round(endKm - Number(r.installedKm))) : null,
        cost: r.cost,
        condition: r.condition as ComponentItem["condition"],
        treadMm: r.treadMm,
        status: r.status as "fitted" | "removed",
        notes: r.notes,
        version: r.version,
      };
    });
  }
}

