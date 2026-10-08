import "server-only";
import type { ComponentItem, MaintenanceSummary, Page, PlanItem, WorkOrderDetail, WorkOrderInput, WorkOrderItem } from "@vms/contracts";
import { addAmounts, maintenanceStatus, nextDue, uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { eventsService } from "@/server/core/events";
import { col, type Doc, isUniqueViolation, sys, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, found } from "@/server/core/query";
import { tenantSettings } from "@/server/core/tenant-settings";
import { alertEngine } from "@/server/modules/alerts/alert-engine";
import { postAutomatic } from "@/server/modules/finance/postings";
import { compareDecimals, fixed, fixedOrNull, multiply, sumDecimals } from "@/server/modules/fuel/decimal";

// Port of apps/api/src/modules/maintenance/maintenance.service.ts.

interface PlanRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  vehicleId: string;
  name: string;
  intervalDays: number | null;
  intervalKm: number | null;
  intervalHours: number | null;
  lastDoneOn: string | null;
  lastDoneKm: string | null;
  nextDueOn: string | null;
  nextDueKm: string | null;
  remindDays: number;
  remindKm: number;
  status: string;
  notes: string | null;
  version: number;
  deletedAt: Date | null;
}

interface WorkOrderRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  vehicleId: string;
  planId: string | null;
  number: string;
  kind: string;
  priority: string;
  status: string;
  title: string;
  description: string | null;
  supplierId: string | null;
  scheduledOn: string | null;
  odometerKm: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  partsCost: string;
  labourCost: string;
  taxAmount: string;
  total: string;
  resolution: string | null;
  createdAt: Date;
  version: number;
  deletedAt: Date | null;
}

interface LineRow extends Doc {
  id: string;
  tenantId: string;
  /** Copy of the work order's vendor, for the visibility policy (see collections.ts). */
  vendorId: string;
  workOrderId: string;
  kind: string;
  description: string;
  partNumber: string | null;
  quantity: string;
  unitCost: string;
  amount: string;
  createdAt: Date;
}

interface ComponentRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  vehicleId: string;
  kind: string;
  position: string | null;
  serialNumber: string;
  brand: string | null;
  model: string | null;
  installedOn: string;
  installedKm: string | null;
  removedOn: string | null;
  removedKm: string | null;
  cost: string | null;
  condition: string;
  treadMm: string | null;
  status: string;
  notes: string | null;
  version: number;
  deletedAt: Date | null;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** AND of conditions (the old `and(...filters)`). */
function all<T extends Document>(conds: Filter<T>[]): Filter<T> {
  return conds.length ? ({ $and: conds } as Filter<T>) : {};
}

/** PostgreSQL ORDER BY … ASC puts NULLs last; MongoDB puts them first. Stable. */
function ascNullsLast<T>(rows: T[], ...keys: ((r: T) => string | null)[]): T[] {
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const x = k(a);
      const y = k(b);
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      return x < y ? -1 : 1;
    }
    return 0;
  });
}

/** next_tenant_counter(key): per-tenant sequence (tenant_counters, `${tenantId}:${key}`). */
async function nextTenantCounter(tenantId: string, key: string): Promise<number> {
  const c = await sys("tenant_counters").findOneAndUpdate(
    { _id: `${tenantId}:${key}` },
    { $inc: { value: 1 }, $setOnInsert: { tenantId, key } },
    { upsert: true, returnDocument: "after" },
  );
  return Number(c!.value);
}

/** Current odometer: the larger of the vehicle record and the tracker's latest reading. */
export async function currentOdometers(vehicleIds: string[]): Promise<Map<string, number | null>> {
  if (!vehicleIds.length) return new Map();
  // vehicles LEFT JOIN vehicle_states
  const vehicles = await col("vehicles").find({ _id: { $in: vehicleIds } }).toArray();
  const states = await col("vehicle_states").find({ vehicleId: { $in: vehicleIds } }).toArray();
  return new Map(
    vehicles.map((v) => {
      const recorded = num(v.odometerKm);
      const tracked = num(states.find((s) => s.vehicleId === v._id)?.odometerKm);
      return [String(v._id), recorded === null && tracked === null ? null : Math.max(recorded ?? 0, tracked ?? 0)] as const;
    }),
  );
}

type PlanCreate = { vehicleId: string; name: string; intervalDays?: number | null; intervalKm?: number | null; intervalHours?: number | null; lastDoneOn?: string | null; lastDoneKm?: string | null; remindDays: number; remindKm: number; notes?: string | null };
type PlanUpdate = Partial<{ name: string; intervalDays: number | null; intervalKm: number | null; intervalHours: number | null; lastDoneOn: string | null; lastDoneKm: string | null; remindDays: number; remindKm: number; status: "active" | "paused"; notes: string | null }> & { version: number };

export class MaintenanceService {
  // ── plans ──

  async plans(q: { vehicleId?: string; vendorId?: string; due: "due" | "all" }): Promise<PlanItem[]> {
    const filters: Filter<PlanRow>[] = [{ deletedAt: null }];
    if (q.vehicleId) filters.push({ vehicleId: q.vehicleId });
    if (q.vendorId) filters.push({ vendorId: q.vendorId });
    const rows = ascNullsLast(await col<PlanRow>("maintenance_plans").find(all(filters)).toArray(), (r) => r.nextDueOn);
    const items = await this.planItems(rows);
    const rank = { overdue: 0, due_soon: 1, ok: 2 };
    const sorted = items.sort((a, b) => rank[a.dueStatus] - rank[b.dueStatus] || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
    return q.due === "due" ? sorted.filter((p) => p.dueStatus !== "ok" && p.status === "active") : sorted;
  }

  async createPlan(actor: AuthContext, input: PlanCreate): Promise<PlanItem> {
    const id = uuidv7();
    await tx(async () => {
      const v = found(await col("vehicles").findOne({ _id: input.vehicleId }), "Vehicle");
      const settings = await tenantSettings();
      const odo = (await currentOdometers([input.vehicleId])).get(input.vehicleId) ?? null;
      // A new plan counts from its last service, or from today and the current odometer.
      const lastOn = input.lastDoneOn ?? settings.today;
      const lastKm = input.lastDoneKm !== undefined && input.lastDoneKm !== null ? Number(input.lastDoneKm) : odo;
      const lastKmText = input.lastDoneKm !== undefined && input.lastDoneKm !== null ? fixed(input.lastDoneKm, 1) : odo === null ? null : odo.toFixed(1);
      const due = nextDue({ intervalDays: input.intervalDays ?? null, intervalKm: input.intervalKm ?? null }, lastOn, lastKm);
      await col<PlanRow>("maintenance_plans").insertOne({
        id,
        tenantId: actor.tenantId!,
        vendorId: String(v.vendorId),
        vehicleId: input.vehicleId,
        name: input.name,
        intervalDays: input.intervalDays ?? null,
        intervalKm: input.intervalKm ?? null,
        intervalHours: input.intervalHours ?? null,
        lastDoneOn: lastOn,
        lastDoneKm: lastKmText,
        nextDueOn: due.nextDueOn,
        nextDueKm: due.nextDueKm === null ? null : due.nextDueKm.toFixed(1),
        remindDays: input.remindDays,
        remindKm: input.remindKm,
        notes: input.notes ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await auditService.record({ action: "maintenance.plan_created", entityType: "maintenance_plan", entityId: id, after: { vehicleId: input.vehicleId, name: input.name } });
    });
    return (await this.plans({ due: "all" })).find((p) => p.id === id)!;
  }

  async updatePlan(actor: AuthContext, id: string, input: PlanUpdate): Promise<PlanItem> {
    await tx(async () => {
      const p = found(await col<PlanRow>("maintenance_plans").findOne({ _id: id }), "Plan");
      assertVersion(p, input.version);
      const { version: _v, ...patch } = input;
      if (typeof patch.lastDoneKm === "string") patch.lastDoneKm = fixed(patch.lastDoneKm, 1);
      const merged = { ...p, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as PlanRow;
      if (!merged.intervalDays && !merged.intervalKm && !merged.intervalHours) throw Errors.validation([{ path: "intervalDays", message: "Set an interval in days, km or engine hours" }]);
      const due = nextDue({ intervalDays: merged.intervalDays, intervalKm: merged.intervalKm }, merged.lastDoneOn, num(merged.lastDoneKm));
      await col<PlanRow>("maintenance_plans").updateOne(
        { _id: id },
        { $set: { ...patch, nextDueOn: due.nextDueOn, nextDueKm: due.nextDueKm === null ? null : due.nextDueKm.toFixed(1), updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await auditService.record({ action: "maintenance.plan_updated", entityType: "maintenance_plan", entityId: id, after: { fields: Object.keys(patch) } });
    });
    return (await this.plans({ due: "all" })).find((p) => p.id === id)!;
  }

  // ── work orders ──

  async listWorkOrders(q: { status?: string; kind?: string; vehicleId?: string; vendorId?: string; cursor?: string; limit: number }): Promise<Page<WorkOrderItem>> {
    const filters: Filter<WorkOrderRow>[] = [{ deletedAt: null }];
    if (q.status === "active") filters.push({ status: { $in: ["open", "in_progress"] } });
    else if (q.status) filters.push({ status: q.status });
    if (q.kind) filters.push({ kind: q.kind });
    if (q.vehicleId) filters.push({ vehicleId: q.vehicleId });
    if (q.vendorId) filters.push({ vendorId: q.vendorId });
    if (q.cursor) {
      const [at, cid] = q.cursor.split("|");
      const t = new Date(at!);
      filters.push({ $or: [{ createdAt: { $lt: t } }, { createdAt: t, _id: { $lt: cid! } }] });
    }
    const rows = await col<WorkOrderRow>("work_orders")
      .find(all(filters), { sort: { createdAt: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: await this.workOrderItems(page), nextCursor: rows.length > q.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null };
  }

  async getWorkOrder(id: string): Promise<WorkOrderDetail> {
    const w = found(await col<WorkOrderRow>("work_orders").findOne({ _id: id }), "Work order");
    const [item] = await this.workOrderItems([w]);
    const lines = await col<LineRow>("work_order_lines")
      .find({ workOrderId: id }, { sort: { createdAt: 1, _id: 1 } })
      .toArray();
    const entry = await col("finance_entries").findOne({ source: "maintenance", sourceId: id });
    return {
      ...item!,
      lines: lines.map((l) => ({ id: l.id, kind: l.kind as "part" | "labour", description: l.description, partNumber: l.partNumber, quantity: l.quantity, unitCost: l.unitCost, amount: l.amount })),
      financeEntryId: entry ? String(entry._id) : null,
    };
  }

  async createWorkOrder(actor: AuthContext, input: WorkOrderInput): Promise<WorkOrderDetail> {
    const id = uuidv7();
    await tx(async () => {
      const v = found(await col("vehicles").findOne({ _id: input.vehicleId }), "Vehicle");
      const vendorId = String(v.vendorId);
      if (input.planId) {
        const plan = found(await col<PlanRow>("maintenance_plans").findOne({ _id: input.planId }), "Plan");
        if (plan.vehicleId !== input.vehicleId) throw Errors.validation([{ path: "planId", message: "The plan is for another vehicle" }]);
        const open = await col<WorkOrderRow>("work_orders")
          .find({ planId: plan.id, status: { $in: ["open", "in_progress"] } })
          .toArray();
        if (open.length) throw Errors.conflict(`Work order ${open[0]!.number} is already open for this plan.`);
      }
      if (input.supplierId) found(await col("suppliers").findOne({ _id: input.supplierId }), "Workshop");
      const n = await nextTenantCounter(actor.tenantId!, "work_order");
      const totals = await this.writeLines(actor.tenantId!, vendorId, id, input.lines ?? [], true);
      const tax = fixed(input.taxAmount ?? "0.00", 2);
      await col<WorkOrderRow>("work_orders").insertOne({
        id,
        tenantId: actor.tenantId!,
        vendorId,
        vehicleId: input.vehicleId,
        planId: input.planId ?? null,
        number: `WO-${String(n).padStart(5, "0")}`,
        kind: input.kind,
        priority: input.priority ?? "normal",
        title: input.title,
        description: input.description ?? null,
        supplierId: input.supplierId ?? null,
        scheduledOn: input.scheduledOn ?? null,
        odometerKm: fixedOrNull(input.odometerKm, 1),
        partsCost: totals.parts,
        labourCost: totals.labour,
        taxAmount: tax,
        total: addAmounts(addAmounts(totals.parts, totals.labour), tax),
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await this.writeLines(actor.tenantId!, vendorId, id, input.lines ?? [], false);
      await auditService.record({ action: "maintenance.work_order_created", entityType: "work_order", entityId: id, after: { vehicleId: input.vehicleId, kind: input.kind, title: input.title } });
      await eventsService.emit({ type: "maintenance.work_order_created", aggregateType: "work_order", aggregateId: id, vendorId, payload: { workOrderId: id, vehicleId: input.vehicleId, kind: input.kind } });
    });
    return this.getWorkOrder(id);
  }

  async updateWorkOrder(actor: AuthContext, id: string, input: Partial<Omit<WorkOrderInput, "vehicleId" | "kind">> & { version: number }): Promise<WorkOrderDetail> {
    await tx(async () => {
      const w = found(await col<WorkOrderRow>("work_orders").findOne({ _id: id }), "Work order");
      assertVersion(w, input.version);
      if (w.status === "completed" || w.status === "cancelled") throw Errors.conflict("A closed work order cannot change. Reopen it first.");
      const patch: Partial<WorkOrderRow> = {};
      for (const k of ["priority", "title", "description", "supplierId", "scheduledOn", "odometerKm", "taxAmount", "planId"] as const) {
        if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
      }
      // numeric(14,2) / numeric(12,1)
      if (typeof patch.taxAmount === "string") patch.taxAmount = fixed(patch.taxAmount, 2);
      if (typeof patch.odometerKm === "string") patch.odometerKm = fixed(patch.odometerKm, 1);
      let parts = w.partsCost;
      let labour = w.labourCost;
      if (input.lines) {
        await col<LineRow>("work_order_lines").deleteMany({ workOrderId: id });
        const totals = await this.writeLines(w.tenantId, w.vendorId, id, input.lines, false);
        parts = totals.parts;
        labour = totals.labour;
      }
      const tax = patch.taxAmount ?? w.taxAmount;
      await col<WorkOrderRow>("work_orders").updateOne(
        { _id: id },
        { $set: { ...patch, partsCost: parts, labourCost: labour, total: addAmounts(addAmounts(parts, labour), tax), updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await auditService.record({
        action: "maintenance.work_order_updated",
        entityType: "work_order",
        entityId: id,
        after: { fields: Object.keys(patch), ...(input.lines ? { lines: input.lines.length } : {}) },
      });
    });
    return this.getWorkOrder(id);
  }

  /**
   * start → in progress; complete → posts the cost (preventive: maintenance, corrective: repairs),
   * moves the plan's next due date / km and clears its maintenance alert; cancel; reopen a
   * cancelled one.
   */
  async actWorkOrder(actor: AuthContext, id: string, input: { action: "start" | "complete" | "cancel" | "reopen"; completedOn?: string; odometerKm?: string | null; resolution?: string | null; version: number }): Promise<WorkOrderDetail> {
    await tx(async () => {
      const w = found(await col<WorkOrderRow>("work_orders").findOne({ _id: id }), "Work order");
      assertVersion(w, input.version);
      const allowed = { start: ["open"], complete: ["open", "in_progress"], cancel: ["open", "in_progress"], reopen: ["cancelled"] }[input.action];
      const verb = { start: "started", complete: "completed", cancel: "cancelled", reopen: "reopened" }[input.action];
      if (!allowed.includes(w.status)) throw Errors.conflict(`A ${w.status.replace("_", " ")} work order cannot be ${verb}.`);
      const now = new Date();
      const settings = await tenantSettings();
      if (input.action === "complete") {
        const doneOn = input.completedOn ?? settings.today;
        if (doneOn > settings.today) throw Errors.validation([{ path: "completedOn", message: "Completion cannot be in the future" }]);
        const odo = fixedOrNull(input.odometerKm ?? w.odometerKm ?? ((await currentOdometers([w.vehicleId])).get(w.vehicleId)?.toFixed(1) ?? null), 1);
        await col<WorkOrderRow>("work_orders").updateOne(
          { _id: id },
          {
            $set: {
              status: "completed",
              completedAt: new Date(`${doneOn}T${now.toISOString().slice(11)}`),
              startedAt: w.startedAt ?? now,
              odometerKm: odo,
              resolution: input.resolution ?? w.resolution,
              updatedBy: actor.userId,
            },
            $inc: bumpVersion,
          },
        );
        await postAutomatic({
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
          const plan = await col<PlanRow>("maintenance_plans").findOne({ _id: w.planId });
          if (plan) {
            const due = nextDue(plan, doneOn, num(odo));
            await col<PlanRow>("maintenance_plans").updateOne(
              { _id: plan.id },
              { $set: { lastDoneOn: doneOn, lastDoneKm: odo, nextDueOn: due.nextDueOn, nextDueKm: due.nextDueKm === null ? null : due.nextDueKm.toFixed(1) }, $inc: bumpVersion },
            );
            await alertEngine.autoResolve(w.tenantId, "maintenance_due", plan.id, `Serviced (${w.number})`);
          }
        }
        if (odo) {
          // odometer_km = greatest(coalesce(odometer_km, 0), odo)
          const vehicle = await col("vehicles").findOne({ _id: w.vehicleId });
          if (vehicle) {
            const recorded = vehicle.odometerKm === null || vehicle.odometerKm === undefined ? "0" : String(vehicle.odometerKm);
            await col("vehicles").updateOne({ _id: w.vehicleId }, { $set: { odometerKm: compareDecimals(recorded, odo) >= 0 ? fixed(recorded, 1) : odo } });
          }
        }
      } else {
        const status = input.action === "start" ? "in_progress" : input.action === "cancel" ? "cancelled" : "open";
        await col<WorkOrderRow>("work_orders").updateOne(
          { _id: id },
          { $set: { status, startedAt: input.action === "start" ? now : w.startedAt, resolution: input.resolution ?? w.resolution, updatedBy: actor.userId }, $inc: bumpVersion },
        );
      }
      await auditService.record({ action: `maintenance.work_order_${verb}`, entityType: "work_order", entityId: id, before: { status: w.status } });
      if (input.action === "complete") await eventsService.emit({ type: "maintenance.completed", aggregateType: "work_order", aggregateId: id, vendorId: w.vendorId, payload: { workOrderId: id, vehicleId: w.vehicleId, total: w.total } });
    });
    return this.getWorkOrder(id);
  }

  private async writeLines(tenantId: string, vendorId: string, workOrderId: string, lines: NonNullable<WorkOrderInput["lines"]>, dryRun: boolean): Promise<{ parts: string; labour: string }> {
    let parts = "0.00";
    let labour = "0.00";
    const rows = (lines ?? []).map((l) => {
      // quantity × unit cost, exact and rounded half-up to paise
      const amount = multiply(l.quantity, l.unitCost, 2);
      if (l.kind === "part") parts = addAmounts(parts, amount);
      else labour = addAmounts(labour, amount);
      return { id: uuidv7(), tenantId, vendorId, workOrderId, kind: l.kind, description: l.description, partNumber: l.partNumber ?? null, quantity: fixed(l.quantity, 2), unitCost: fixed(l.unitCost, 2), amount };
    });
    if (!dryRun && rows.length) await col<LineRow>("work_order_lines").insertMany(rows);
    return { parts, labour };
  }

  // ── tyres and batteries ──

  async components(q: { vehicleId?: string; status?: "fitted" | "removed" }): Promise<ComponentItem[]> {
    const filters: Filter<ComponentRow>[] = [{ deletedAt: null }];
    if (q.vehicleId) filters.push({ vehicleId: q.vehicleId });
    if (q.status) filters.push({ status: q.status });
    const rows = ascNullsLast(
      await col<ComponentRow>("vehicle_components").find(all(filters)).toArray(),
      (r) => r.kind,
      (r) => r.position,
    ).slice(0, 1000);
    return this.componentItems(rows);
  }

  async createComponent(
    actor: AuthContext,
    input: { vehicleId: string; kind: "tyre" | "battery"; position?: string | null; serialNumber: string; brand?: string | null; model?: string | null; installedOn: string; installedKm?: string | null; cost?: string | null; condition: string; treadMm?: string | null; notes?: string | null },
  ): Promise<ComponentItem> {
    const id = uuidv7();
    await tx(async () => {
      const v = found(await col("vehicles").findOne({ _id: input.vehicleId }), "Vehicle");
      try {
        await col<ComponentRow>("vehicle_components").insertOne({
          id,
          tenantId: actor.tenantId!,
          vendorId: String(v.vendorId),
          ...input,
          position: input.position ?? null,
          installedKm: fixedOrNull(input.installedKm, 1),
          cost: fixedOrNull(input.cost, 2),
          treadMm: fixedOrNull(input.treadMm, 1),
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A ${input.kind} is already fitted at ${input.position}. Remove it first.`);
        throw err;
      }
      await auditService.record({ action: "maintenance.component_fitted", entityType: "vehicle_component", entityId: id, after: { kind: input.kind, position: input.position ?? null, serialNumber: input.serialNumber } });
    });
    return (await this.componentItems(await col<ComponentRow>("vehicle_components").find({ _id: id }).toArray()))[0]!;
  }

  async updateComponent(
    actor: AuthContext,
    id: string,
    input: { condition?: string; treadMm?: string | null; position?: string | null; notes?: string | null; remove?: { removedOn: string; removedKm?: string | null }; version: number },
  ): Promise<ComponentItem> {
    await tx(async () => {
      const c = found(await col<ComponentRow>("vehicle_components").findOne({ _id: id }), "Component");
      assertVersion(c, input.version);
      if (input.remove && c.status === "removed") throw Errors.conflict("It is already removed.");
      if (input.remove && input.remove.removedOn < c.installedOn) throw Errors.validation([{ path: "remove.removedOn", message: "Removal is before installation" }]);
      await col<ComponentRow>("vehicle_components").updateOne(
        { _id: id },
        {
          $set: {
            ...(input.condition ? { condition: input.condition } : {}),
            ...(input.treadMm !== undefined ? { treadMm: fixedOrNull(input.treadMm, 1) } : {}),
            ...(input.position !== undefined ? { position: input.position } : {}),
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
            ...(input.remove ? { status: "removed", removedOn: input.remove.removedOn, removedKm: fixedOrNull(input.remove.removedKm, 1) } : {}),
            updatedBy: actor.userId,
          },
          $inc: bumpVersion,
        },
      );
      await auditService.record({ action: input.remove ? "maintenance.component_removed" : "maintenance.component_updated", entityType: "vehicle_component", entityId: id });
    });
    return (await this.componentItems(await col<ComponentRow>("vehicle_components").find({ _id: id }).toArray()))[0]!;
  }

  // ── summary ──

  async summary(): Promise<MaintenanceSummary> {
    const settings = await tenantSettings();
    const plans = await this.planItems(await col<PlanRow>("maintenance_plans").find({ deletedAt: null, status: "active" }).toArray());
    const wo = (await col("work_orders").aggregate([{ $match: { deletedAt: null } }, { $group: { _id: "$status", n: { $sum: 1 } } }])).map((r) => ({
      status: String(r._id),
      n: Number(r.n),
    }));
    const monthStart = `${settings.today.slice(0, 7)}-01`;
    const done = await col("work_orders").countDocuments({ status: "completed", completedAt: { $gte: new Date(`${monthStart}T00:00:00Z`) } });
    const from = new Date(Date.parse(`${monthStart}T00:00:00Z`));
    from.setUTCMonth(from.getUTCMonth() - 11);
    const cats = (await col("finance_categories").find({ code: { $in: ["maintenance", "repair", "tyre"] } }).toArray()).map((c) => ({ id: String(c._id), code: String(c.code) }));
    const trend = cats.length
      ? (
          await col("finance_entries").aggregate([
            { $match: { status: "posted", entryDate: { $gte: from.toISOString().slice(0, 10) }, categoryId: { $in: cats.map((c) => c.id) } } },
            { $group: { _id: { month: { $substrBytes: ["$entryDate", 0, 7] }, categoryId: "$categoryId" }, total: { $sum: { $toDecimal: "$amount" } } } },
          ])
        ).map((r) => ({ month: String(r._id.month), categoryId: String(r._id.categoryId), total: fixed(String(r.total), 2) }))
      : [];
    const months: MaintenanceSummary["costTrend"] = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(from);
      d.setUTCMonth(from.getUTCMonth() + i);
      const m = d.toISOString().slice(0, 7);
      const sum = (codes: string[]) =>
        fixed(
          sumDecimals(trend.filter((t) => t.month === m && codes.includes(cats.find((c) => c.id === t.categoryId)?.code ?? "")).map((t) => t.total)),
          2,
        );
      months.push({ month: m, preventive: sum(["maintenance"]), corrective: sum(["repair", "tyre"]) });
    }
    const worn = await col("vehicle_components").countDocuments({ status: "fitted", condition: { $in: ["worn", "replace"] }, deletedAt: null });
    const count = (s: string) => wo.find((x) => x.status === s)?.n ?? 0;
    return {
      plans: { ok: plans.filter((p) => p.dueStatus === "ok").length, dueSoon: plans.filter((p) => p.dueStatus === "due_soon").length, overdue: plans.filter((p) => p.dueStatus === "overdue").length },
      workOrders: { open: count("open"), inProgress: count("in_progress"), completedThisMonth: done },
      costTrend: months,
      componentsToReplace: worn,
    };
  }

  // ── mapping ──

  async planItems(rows: PlanRow[]): Promise<PlanItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings();
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId))];
    const odo = await currentOdometers(vehicleIds);
    const vRows = (await col("vehicles").find({ _id: { $in: vehicleIds } }).toArray()).map((v) => ({ id: String(v._id), registrationNumber: String(v.registrationNumber), vendorId: String(v.vendorId) }));
    const venRows = (await col("vendors").find({ _id: { $in: [...new Set(rows.map((r) => r.vendorId))] } }).toArray()).map((v) => ({ id: String(v._id), name: String(v.name) }));
    const open = await col<WorkOrderRow>("work_orders")
      .find({ planId: { $in: rows.map((r) => r.id) }, status: { $in: ["open", "in_progress"] } })
      .toArray();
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

  private async workOrderItems(rows: WorkOrderRow[]): Promise<WorkOrderItem[]> {
    if (!rows.length) return [];
    const vRows = (await col("vehicles").find({ _id: { $in: [...new Set(rows.map((r) => r.vehicleId))] } }).toArray()).map((v) => ({ id: String(v._id), registrationNumber: String(v.registrationNumber) }));
    const venRows = (await col("vendors").find({ _id: { $in: [...new Set(rows.map((r) => r.vendorId))] } }).toArray()).map((v) => ({ id: String(v._id), name: String(v.name) }));
    const planIds = [...new Set(rows.map((r) => r.planId).filter((x): x is string => !!x))];
    const pRows = planIds.length ? (await col("maintenance_plans").find({ _id: { $in: planIds } }).toArray()).map((p) => ({ id: String(p._id), name: String(p.name) })) : [];
    const supIds = [...new Set(rows.map((r) => r.supplierId).filter((x): x is string => !!x))];
    const sRows = supIds.length ? (await col("suppliers").find({ _id: { $in: supIds } }).toArray()).map((s) => ({ id: String(s._id), name: String(s.name) })) : [];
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

  private async componentItems(rows: ComponentRow[]): Promise<ComponentItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings();
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId))];
    const vRows = (await col("vehicles").find({ _id: { $in: vehicleIds } }).toArray()).map((v) => ({ id: String(v._id), registrationNumber: String(v.registrationNumber) }));
    const odo = await currentOdometers(vehicleIds);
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

export const maintenanceService = new MaintenanceService();
