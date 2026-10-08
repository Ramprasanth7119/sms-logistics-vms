import "server-only";
import { complianceCalendarQuery, complianceSettings, componentInput, componentUpdate, planInput, planListQuery, planUpdate, workOrderAction, workOrderInput, workOrderListQuery, workOrderUpdate } from "@vms/contracts";
import { z } from "zod";
import { route } from "@/server/core/router";
import { complianceService } from "./compliance.service";
import { maintenanceService } from "./maintenance.service";

// Port of apps/api/src/modules/maintenance/maintenance.controller.ts
// (MaintenanceController @Controller("maintenance") and ComplianceController @Controller("compliance")).

const componentListQuery = z.object({ vehicleId: z.uuid().optional(), status: z.enum(["fitted", "removed"]).optional() });

// ── maintenance ──

route({
  method: "GET",
  path: "/maintenance/summary",
  access: { permissions: ["maintenance.read"] },
  handler: () => maintenanceService.summary(),
});

route({
  method: "GET",
  path: "/maintenance/plans",
  access: { permissions: ["maintenance.read"] },
  query: planListQuery,
  handler: ({ query }) => maintenanceService.plans(query),
});

route({
  method: "POST",
  path: "/maintenance/plans",
  access: { permissions: ["maintenance.manage"] },
  body: planInput,
  handler: ({ auth, body }) => maintenanceService.createPlan(auth!, body),
});

route({
  method: "PATCH",
  path: "/maintenance/plans/:id",
  access: { permissions: ["maintenance.manage"] },
  uuidParams: ["id"],
  body: planUpdate,
  handler: ({ auth, params, body }) => maintenanceService.updatePlan(auth!, params.id!, body),
});

route({
  method: "GET",
  path: "/maintenance/work-orders",
  access: { permissions: ["maintenance.read"] },
  query: workOrderListQuery,
  handler: ({ query }) => maintenanceService.listWorkOrders(query),
});

route({
  method: "GET",
  path: "/maintenance/work-orders/:id",
  access: { permissions: ["maintenance.read"] },
  uuidParams: ["id"],
  handler: ({ params }) => maintenanceService.getWorkOrder(params.id!),
});

route({
  method: "POST",
  path: "/maintenance/work-orders",
  access: { permissions: ["maintenance.manage"] },
  body: workOrderInput,
  handler: ({ auth, body }) => maintenanceService.createWorkOrder(auth!, body),
});

route({
  method: "PATCH",
  path: "/maintenance/work-orders/:id",
  access: { permissions: ["maintenance.manage"] },
  uuidParams: ["id"],
  body: workOrderUpdate,
  handler: ({ auth, params, body }) => maintenanceService.updateWorkOrder(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/maintenance/work-orders/:id/action",
  access: { permissions: ["maintenance.manage"] },
  status: 200,
  uuidParams: ["id"],
  body: workOrderAction,
  handler: ({ auth, params, body }) => maintenanceService.actWorkOrder(auth!, params.id!, body),
});

route({
  method: "GET",
  path: "/maintenance/components",
  access: { permissions: ["maintenance.read"] },
  query: componentListQuery,
  handler: ({ query }) => maintenanceService.components(query),
});

route({
  method: "POST",
  path: "/maintenance/components",
  access: { permissions: ["maintenance.manage"] },
  body: componentInput,
  handler: ({ auth, body }) => maintenanceService.createComponent(auth!, body),
});

route({
  method: "PATCH",
  path: "/maintenance/components/:id",
  access: { permissions: ["maintenance.manage"] },
  uuidParams: ["id"],
  body: componentUpdate,
  handler: ({ auth, params, body }) => maintenanceService.updateComponent(auth!, params.id!, body),
});

// ── compliance ──

route({
  method: "GET",
  path: "/compliance/calendar",
  access: { permissions: ["document.read"] },
  query: complianceCalendarQuery,
  handler: ({ query }) => complianceService.calendar(query),
});

route({
  method: "GET",
  path: "/compliance/settings",
  access: { permissions: ["document.read"] },
  handler: ({ auth }) => complianceService.settings(auth!),
});

route({
  method: "PUT",
  path: "/compliance/settings",
  access: { permissions: ["tenant.settings.update"] },
  body: complianceSettings,
  handler: ({ auth, body }) => complianceService.updateSettings(auth!, body),
});
