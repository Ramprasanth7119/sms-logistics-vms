import "server-only";
import type { AuthContext } from "@/server/core/context";
import { defineCollection } from "@/server/core/mongo";

// Port of packages/db/src/schema/maintenance.ts + migrations 0018_maintenance.sql /
// 0019_maintenance_security.sql. maintenance_plans, work_orders and vehicle_components:
// USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id)) + set_updated_at.

const actorsAndSync = () => ({ createdBy: null, updatedBy: null, version: 1, deletedAt: null });

/**
 * Preventive maintenance schedules: every N days and/or N km (and/or N engine hours where the
 * tracker reports them). Completing a work order for the plan moves the next due date / km.
 */
defineCollection("maintenance_plans", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    intervalDays: null,
    intervalKm: null,
    intervalHours: null,
    lastDoneOn: null,
    lastDoneKm: null,
    nextDueOn: null,
    nextDueKm: null,
    /** Remind this many days / km before it is due. */
    remindDays: 7,
    remindKm: 500,
    status: "active",
    notes: null,
    ...actorsAndSync(),
  }),
  indexes: [
    { name: "maintenance_plans_vehicle_idx", key: { tenantId: 1, vehicleId: 1 } },
    { name: "maintenance_plans_due_idx", key: { tenantId: 1, nextDueOn: 1 } },
  ],
});

/** Preventive or corrective work on a vehicle: open → in progress → completed (or cancelled). */
defineCollection("work_orders", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    planId: null,
    priority: "normal",
    status: "open",
    description: null,
    supplierId: null,
    scheduledOn: null,
    odometerKm: null,
    startedAt: null,
    completedAt: null,
    partsCost: "0.00",
    labourCost: "0.00",
    taxAmount: "0.00",
    total: "0.00",
    resolution: null,
    ...actorsAndSync(),
  }),
  indexes: [
    { name: "work_orders_number_uq", key: { tenantId: 1, number: 1 }, unique: true },
    { name: "work_orders_vehicle_idx", key: { tenantId: 1, vehicleId: 1, createdAt: 1 } },
    { name: "work_orders_status_idx", key: { tenantId: 1, status: 1 } },
    { name: "work_orders_plan_idx", key: { tenantId: 1, planId: 1, status: 1 } },
  ],
});

/**
 * Parts and labour of a work order. Old policy (custom):
 *   USING (tenant_id = app_current_tenant() AND EXISTS (SELECT 1 FROM work_orders w WHERE w.id = work_order_id))
 * i.e. a line is visible when its work order is (tenant + vendor scope). A policy filter cannot join,
 * so each line also stores its work order's `vendorId` (a work order never changes vendor) and the
 * vendor check is made on that copy.
 */
function lineVisible(auth: AuthContext | null) {
  if (!auth?.tenantId) return { _id: { $exists: false } };
  if (auth.scope === "tenant") return { tenantId: auth.tenantId };
  if (auth.scope === "vendor" || auth.scope === "self") return { tenantId: auth.tenantId, vendorId: { $in: auth.vendorIds } };
  return { _id: { $exists: false } };
}

defineCollection("work_order_lines", {
  policy: {
    kind: "custom",
    read: lineVisible,
    check: (auth, doc) =>
      !!auth?.tenantId &&
      doc.tenantId === auth.tenantId &&
      (auth.scope === "tenant" || ((auth.scope === "vendor" || auth.scope === "self") && auth.vendorIds.includes(String(doc.vendorId)))),
  },
  timestamps: true,
  defaults: () => ({ partNumber: null, quantity: "1.00" }),
  indexes: [{ name: "work_order_lines_wo_idx", key: { tenantId: 1, workOrderId: 1 } }],
});

/** Tyres and batteries fitted to a vehicle, with their life history. */
defineCollection("vehicle_components", {
  policy: { kind: "tenantVendor" },
  timestamps: true,
  defaults: () => ({
    /** Tyres: FL, FR, RL1, RL2, RR1, RR2, … or SPARE. */
    position: null,
    brand: null,
    model: null,
    installedKm: null,
    removedOn: null,
    removedKm: null,
    cost: null,
    /** good | fair | worn | replace */
    condition: "good",
    treadMm: null,
    status: "fitted",
    notes: null,
    ...actorsAndSync(),
  }),
  indexes: [
    { name: "vehicle_components_vehicle_idx", key: { tenantId: 1, vehicleId: 1, status: 1 } },
    // One fitted item per position: WHERE status = 'fitted' AND position IS NOT NULL AND deleted_at IS NULL
    {
      name: "vehicle_components_fitted_position_uq",
      key: { tenantId: 1, vehicleId: 1, kind: 1, position: 1 },
      unique: true,
      partialFilterExpression: { status: "fitted", position: { $type: "string" }, deletedAt: { $type: "null" } },
    },
  ],
});

/**
 * Per-tenant counters (next_tenant_counter(), migration 0011): WO-00001… Shared with other modules
 * (trip codes); _id is `${tenantId}:${key}`. Registering it twice merges the definitions.
 */
// tenant_counters is registered by server/core/collections.ts (global; used via sys()).
