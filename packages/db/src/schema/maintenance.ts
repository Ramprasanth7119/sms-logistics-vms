import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, numeric, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actors, syncColumns, timestamps, tsz } from "./columns";
import { suppliers, vehicles } from "./fleet";

const money = (name: string) => numeric(name, { precision: 14, scale: 2 });
const km = (name: string) => numeric(name, { precision: 12, scale: 1 });

/**
 * Preventive maintenance schedules: every N days and/or N km (and/or N engine hours where the
 * tracker reports them). Completing a work order for the plan moves the next due date / km.
 */
export const maintenancePlans = pgTable(
  "maintenance_plans",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    name: text("name").notNull(),
    intervalDays: integer("interval_days"),
    intervalKm: integer("interval_km"),
    intervalHours: integer("interval_hours"),
    lastDoneOn: date("last_done_on"),
    lastDoneKm: km("last_done_km"),
    nextDueOn: date("next_due_on"),
    nextDueKm: km("next_due_km"),
    /** Remind this many days / km before it is due. */
    remindDays: integer("remind_days").notNull().default(7),
    remindKm: integer("remind_km").notNull().default(500),
    status: text("status").notNull().default("active"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("maintenance_plans_tenant_id_uq").on(t.tenantId, t.id),
    foreignKey({ name: "maintenance_plans_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    index("maintenance_plans_vehicle_idx").on(t.tenantId, t.vehicleId),
    index("maintenance_plans_due_idx").on(t.tenantId, t.nextDueOn),
    check("maintenance_plans_status_ck", sql`${t.status} in ('active','paused')`),
    check("maintenance_plans_interval_ck", sql`coalesce(${t.intervalDays}, ${t.intervalKm}, ${t.intervalHours}) is not null`),
  ],
);

/** Preventive or corrective work on a vehicle: open → in progress → completed (or cancelled). */
export const workOrders = pgTable(
  "work_orders",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    planId: uuid("plan_id"),
    number: text("number").notNull(),
    kind: text("kind").notNull(),
    priority: text("priority").notNull().default("normal"),
    status: text("status").notNull().default("open"),
    title: text("title").notNull(),
    description: text("description"),
    supplierId: uuid("supplier_id"),
    scheduledOn: date("scheduled_on"),
    odometerKm: km("odometer_km"),
    startedAt: tsz("started_at"),
    completedAt: tsz("completed_at"),
    partsCost: money("parts_cost").notNull().default("0"),
    labourCost: money("labour_cost").notNull().default("0"),
    taxAmount: money("tax_amount").notNull().default("0"),
    total: money("total").notNull().default("0"),
    resolution: text("resolution"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("work_orders_tenant_id_uq").on(t.tenantId, t.id),
    uniqueIndex("work_orders_number_uq").on(t.tenantId, t.number),
    foreignKey({ name: "work_orders_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    foreignKey({ name: "work_orders_plan_fk", columns: [t.tenantId, t.planId], foreignColumns: [maintenancePlans.tenantId, maintenancePlans.id] }),
    foreignKey({ name: "work_orders_supplier_fk", columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
    index("work_orders_vehicle_idx").on(t.tenantId, t.vehicleId, t.createdAt),
    index("work_orders_status_idx").on(t.tenantId, t.status),
    check("work_orders_kind_ck", sql`${t.kind} in ('preventive','corrective')`),
    check("work_orders_priority_ck", sql`${t.priority} in ('low','normal','high','urgent')`),
    check("work_orders_status_ck", sql`${t.status} in ('open','in_progress','completed','cancelled')`),
  ],
);

/** Parts and labour of a work order. */
export const workOrderLines = pgTable(
  "work_order_lines",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    workOrderId: uuid("work_order_id").notNull(),
    kind: text("kind").notNull(),
    description: text("description").notNull(),
    partNumber: text("part_number"),
    quantity: numeric("quantity", { precision: 10, scale: 2 }).notNull().default("1"),
    unitCost: money("unit_cost").notNull(),
    amount: money("amount").notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "work_order_lines_wo_fk", columns: [t.tenantId, t.workOrderId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete("cascade"),
    index("work_order_lines_wo_idx").on(t.tenantId, t.workOrderId),
    check("work_order_lines_kind_ck", sql`${t.kind} in ('part','labour')`),
  ],
);

/** Tyres and batteries fitted to a vehicle, with their life history. */
export const vehicleComponents = pgTable(
  "vehicle_components",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    vendorId: uuid("vendor_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    kind: text("kind").notNull(),
    /** Tyres: FL, FR, RL1, RL2, RR1, RR2, … or SPARE. */
    position: text("position"),
    serialNumber: text("serial_number").notNull(),
    brand: text("brand"),
    model: text("model"),
    installedOn: date("installed_on").notNull(),
    installedKm: km("installed_km"),
    removedOn: date("removed_on"),
    removedKm: km("removed_km"),
    cost: money("cost"),
    /** good | fair | worn | replace */
    condition: text("condition").notNull().default("good"),
    treadMm: numeric("tread_mm", { precision: 4, scale: 1 }),
    status: text("status").notNull().default("fitted"),
    notes: text("notes"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    foreignKey({ name: "vehicle_components_vehicle_fk", columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
    index("vehicle_components_vehicle_idx").on(t.tenantId, t.vehicleId, t.status),
    uniqueIndex("vehicle_components_fitted_position_uq").on(t.tenantId, t.vehicleId, t.kind, t.position).where(sql`${t.status} = 'fitted' and ${t.position} is not null and ${t.deletedAt} is null`),
    check("vehicle_components_kind_ck", sql`${t.kind} in ('tyre','battery')`),
    check("vehicle_components_condition_ck", sql`${t.condition} in ('good','fair','worn','replace')`),
    check("vehicle_components_status_ck", sql`${t.status} in ('fitted','removed')`),
  ],
);
