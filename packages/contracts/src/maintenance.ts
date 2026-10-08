import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { optionalText, versioned } from "./fleet";
import { decimalString, isoDate } from "./master-data";

const ref = z.object({ id: uuid, name: z.string() });
const vehicleRef = z.object({ id: uuid, registrationNumber: z.string() });
const positiveInt = (max: number) => z.number().int().min(1).max(max);

export const DUE_STATUSES = ["ok", "due_soon", "overdue"] as const;
export const WORK_ORDER_KINDS = ["preventive", "corrective"] as const;
export const WORK_ORDER_STATUSES = ["open", "in_progress", "completed", "cancelled"] as const;
export const WORK_ORDER_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const COMPONENT_CONDITIONS = ["good", "fair", "worn", "replace"] as const;
export const TYRE_POSITIONS = ["FL", "FR", "RL1", "RL2", "RR1", "RR2", "RL3", "RL4", "RR3", "RR4", "SPARE"] as const;

/** Common service schedules for Indian commercial vehicles, offered when adding a plan. */
export const PLAN_TEMPLATES = [
  { name: "Engine oil and filter", intervalDays: 90, intervalKm: 10000 },
  { name: "Full service", intervalDays: 180, intervalKm: 20000 },
  { name: "Brake inspection", intervalDays: 60, intervalKm: 15000 },
  { name: "Tyre rotation and alignment", intervalDays: null, intervalKm: 10000 },
  { name: "Air filter", intervalDays: null, intervalKm: 30000 },
  { name: "Battery check", intervalDays: 90, intervalKm: null },
] as const;

// ── plans ──

export const planInput = z
  .object({
    vehicleId: uuid,
    name: z.string().trim().min(2).max(80),
    intervalDays: positiveInt(3650).nullable().optional(),
    intervalKm: positiveInt(500_000).nullable().optional(),
    intervalHours: positiveInt(20_000).nullable().optional(),
    lastDoneOn: isoDate.nullable().optional(),
    lastDoneKm: decimalString(1).nullable().optional(),
    remindDays: z.number().int().min(0).max(90).default(7),
    remindKm: z.number().int().min(0).max(10_000).default(500),
    notes: optionalText(500),
  })
  .refine((p) => p.intervalDays || p.intervalKm || p.intervalHours, { message: "Set an interval in days, km or engine hours", path: ["intervalDays"] });
export type PlanInput = z.input<typeof planInput>;
export const planUpdate = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  intervalDays: positiveInt(3650).nullable().optional(),
  intervalKm: positiveInt(500_000).nullable().optional(),
  intervalHours: positiveInt(20_000).nullable().optional(),
  lastDoneOn: isoDate.nullable().optional(),
  lastDoneKm: decimalString(1).nullable().optional(),
  remindDays: z.number().int().min(0).max(90).optional(),
  remindKm: z.number().int().min(0).max(10_000).optional(),
  status: z.enum(["active", "paused"]).optional(),
  notes: optionalText(500),
  ...versioned,
});

export const planItem = z.object({
  id: uuid,
  vehicle: vehicleRef,
  vendor: ref,
  name: z.string(),
  intervalDays: z.number().int().nullable(),
  intervalKm: z.number().int().nullable(),
  intervalHours: z.number().int().nullable(),
  lastDoneOn: isoDate.nullable(),
  lastDoneKm: z.string().nullable(),
  nextDueOn: isoDate.nullable(),
  nextDueKm: z.string().nullable(),
  currentKm: z.string().nullable(),
  daysLeft: z.number().int().nullable(),
  kmLeft: z.number().nullable(),
  dueStatus: z.enum(DUE_STATUSES),
  remindDays: z.number().int(),
  remindKm: z.number().int(),
  status: z.enum(["active", "paused"]),
  openWorkOrderId: uuid.nullable(),
  notes: z.string().nullable(),
  version: z.number().int(),
});
export type PlanItem = z.infer<typeof planItem>;

export const planListQuery = z.object({
  vehicleId: uuid.optional(),
  vendorId: uuid.optional(),
  due: z.enum(["due", "all"]).default("all"),
});

// ── work orders ──

const lineInput = z.object({
  kind: z.enum(["part", "labour"]),
  description: z.string().trim().min(2).max(200),
  partNumber: optionalText(40),
  quantity: z
    .string()
    .trim()
    .regex(/^\d{1,7}(\.\d{1,2})?$/),
  unitCost: decimalString(2),
});

export const workOrderInput = z.object({
  vehicleId: uuid,
  planId: uuid.nullable().optional(),
  kind: z.enum(WORK_ORDER_KINDS),
  priority: z.enum(WORK_ORDER_PRIORITIES).default("normal"),
  title: z.string().trim().min(3).max(120),
  description: optionalText(2000),
  supplierId: uuid.nullable().optional(),
  scheduledOn: isoDate.nullable().optional(),
  odometerKm: decimalString(1).nullable().optional(),
  lines: z.array(lineInput).max(100).default([]),
  taxAmount: decimalString(2).optional(),
});
export type WorkOrderInput = z.input<typeof workOrderInput>;
export const workOrderUpdate = workOrderInput.omit({ vehicleId: true, kind: true }).partial().extend(versioned);

export const workOrderAction = z.object({
  action: z.enum(["start", "complete", "cancel", "reopen"]),
  /** Completion: date done (default today) and odometer at the service. */
  completedOn: isoDate.optional(),
  odometerKm: decimalString(1).nullable().optional(),
  resolution: optionalText(1000),
  ...versioned,
});

export const workOrderListQuery = cursorPageQuery.extend({
  status: z.enum([...WORK_ORDER_STATUSES, "active"]).optional(),
  kind: z.enum(WORK_ORDER_KINDS).optional(),
  vehicleId: uuid.optional(),
  vendorId: uuid.optional(),
});

export const workOrderItem = z.object({
  id: uuid,
  number: z.string(),
  vehicle: vehicleRef,
  vendor: ref,
  plan: ref.nullable(),
  kind: z.enum(WORK_ORDER_KINDS),
  priority: z.enum(WORK_ORDER_PRIORITIES),
  status: z.enum(WORK_ORDER_STATUSES),
  title: z.string(),
  description: z.string().nullable(),
  supplier: ref.nullable(),
  scheduledOn: isoDate.nullable(),
  odometerKm: z.string().nullable(),
  startedAt: isoDateTime.nullable(),
  completedAt: isoDateTime.nullable(),
  partsCost: z.string(),
  labourCost: z.string(),
  taxAmount: z.string(),
  total: z.string(),
  resolution: z.string().nullable(),
  createdAt: isoDateTime,
  version: z.number().int(),
});
export type WorkOrderItem = z.infer<typeof workOrderItem>;

export const workOrderDetail = workOrderItem.extend({
  lines: z.array(z.object({ id: uuid, kind: z.enum(["part", "labour"]), description: z.string(), partNumber: z.string().nullable(), quantity: z.string(), unitCost: z.string(), amount: z.string() })),
  /** The posted expense, once completed. */
  financeEntryId: uuid.nullable(),
});
export type WorkOrderDetail = z.infer<typeof workOrderDetail>;

// ── tyres and batteries ──

export const componentInput = z.object({
  vehicleId: uuid,
  kind: z.enum(["tyre", "battery"]),
  position: z.string().trim().max(10).nullable().optional(),
  serialNumber: z.string().trim().min(2).max(40),
  brand: optionalText(40),
  model: optionalText(40),
  installedOn: isoDate,
  installedKm: decimalString(1).nullable().optional(),
  cost: decimalString(2).nullable().optional(),
  condition: z.enum(COMPONENT_CONDITIONS).default("good"),
  treadMm: decimalString(1).nullable().optional(),
  notes: optionalText(500),
});
export const componentUpdate = z.object({
  condition: z.enum(COMPONENT_CONDITIONS).optional(),
  treadMm: decimalString(1).nullable().optional(),
  position: z.string().trim().max(10).nullable().optional(),
  notes: optionalText(500),
  /** Take it off the vehicle. */
  remove: z.object({ removedOn: isoDate, removedKm: decimalString(1).nullable().optional() }).optional(),
  ...versioned,
});
export const componentItem = z.object({
  id: uuid,
  vehicle: vehicleRef,
  kind: z.enum(["tyre", "battery"]),
  position: z.string().nullable(),
  serialNumber: z.string(),
  brand: z.string().nullable(),
  model: z.string().nullable(),
  installedOn: isoDate,
  installedKm: z.string().nullable(),
  removedOn: isoDate.nullable(),
  removedKm: z.string().nullable(),
  /** Days in service (to removal or today) and km run, when known. */
  ageDays: z.number().int(),
  kmRun: z.number().nullable(),
  cost: z.string().nullable(),
  condition: z.enum(COMPONENT_CONDITIONS),
  treadMm: z.string().nullable(),
  status: z.enum(["fitted", "removed"]),
  notes: z.string().nullable(),
  version: z.number().int(),
});
export type ComponentItem = z.infer<typeof componentItem>;

// ── overview ──

export const maintenanceSummary = z.object({
  plans: z.object({ ok: z.number().int(), dueSoon: z.number().int(), overdue: z.number().int() }),
  workOrders: z.object({ open: z.number().int(), inProgress: z.number().int(), completedThisMonth: z.number().int() }),
  /** Maintenance and repair spend per month (posted), last 12 months. */
  costTrend: z.array(z.object({ month: z.string(), preventive: z.string(), corrective: z.string() })),
  componentsToReplace: z.number().int(),
});
export type MaintenanceSummary = z.infer<typeof maintenanceSummary>;

// ── compliance ──

export const complianceSettings = z.object({
  /** Days before expiry at which reminders go out (0 = on the expiry day). */
  reminderDays: z.array(z.number().int().min(0).max(365)).min(1).max(8),
});
export type ComplianceSettings = z.infer<typeof complianceSettings>;

export const complianceCalendarQuery = z.object({ days: z.coerce.number().int().min(7).max(366).default(120), vendorId: uuid.optional() });
export const complianceCalendar = z.object({
  from: isoDate,
  to: isoDate,
  /** Documents expiring per day; overdue ones are counted on `from`'s "expired" bucket. */
  days: z.array(z.object({ date: isoDate, count: z.number().int() })),
  expired: z.number().int(),
  items: z.array(
    z.object({
      id: uuid,
      ownerType: z.enum(["vehicle", "driver", "vendor"]),
      ownerId: uuid,
      ownerName: z.string(),
      docType: z.string(),
      number: z.string().nullable(),
      expiresOn: isoDate,
      daysLeft: z.number().int(),
    }),
  ),
  missing: z.array(z.object({ ownerType: z.enum(["vehicle", "driver"]), ownerId: uuid, ownerName: z.string(), docType: z.string() })),
});
export type ComplianceCalendar = z.infer<typeof complianceCalendar>;
