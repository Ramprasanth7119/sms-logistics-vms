import "server-only";
import {
  assignDriverRequest,
  branchInput,
  branchUpdate,
  changeLifecycleRequest,
  deviceInput,
  deviceListQuery,
  deviceUpdate,
  documentInput,
  documentListQuery,
  documentUpdate,
  driverInput,
  driverListQuery,
  driverUpdate,
  endAssignmentRequest,
  installDeviceRequest,
  removeDeviceRequest,
  renewDocumentRequest,
  vehicleInput,
  vehicleListQuery,
  vehicleUpdate,
} from "@vms/contracts";
import { route } from "../../core/router";
import { branchesService } from "../master-data/branches.service";
import { devicesService } from "./devices.service";
import { documentsService } from "./documents.service";
import { driversService } from "./drivers.service";
import { vehiclesService } from "./vehicles.service";

// Port of apps/api/src/modules/fleet/fleet.controller.ts
// (VehiclesController, DriversController, DevicesController, DocumentsController, BranchesController).

// ── vehicles ──

route({ method: "GET", path: "/vehicles", access: { permissions: ["vehicle.read"] }, query: vehicleListQuery, handler: ({ query }) => vehiclesService.list(query) });

// Declared before ":id" so "stats" is not parsed as an id.
route({ method: "GET", path: "/vehicles/stats", access: { permissions: ["vehicle.read"] }, handler: () => vehiclesService.stats() });

route({ method: "GET", path: "/vehicles/:id", access: { permissions: ["vehicle.read"] }, uuidParams: ["id"], handler: ({ params }) => vehiclesService.get(params.id!) });

route({
  method: "POST",
  path: "/vehicles",
  access: { permissions: ["vehicle.create"] },
  body: vehicleInput,
  handler: ({ auth, body }) => vehiclesService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/vehicles/:id",
  access: { permissions: ["vehicle.update"] },
  uuidParams: ["id"],
  body: vehicleUpdate,
  handler: ({ auth, params, body }) => vehiclesService.update(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/vehicles/:id/lifecycle",
  access: { permissions: ["vehicle.delete"] },
  uuidParams: ["id"],
  body: changeLifecycleRequest,
  status: 200,
  handler: ({ auth, params, body }) => vehiclesService.changeLifecycle(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/vehicles/:id/driver",
  access: { permissions: ["vehicle.assign"] },
  uuidParams: ["id"],
  body: assignDriverRequest,
  status: 200,
  handler: ({ auth, params, body }) => vehiclesService.assignDriver(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/vehicles/:id/driver/end",
  access: { permissions: ["vehicle.assign"] },
  uuidParams: ["id"],
  body: endAssignmentRequest,
  status: 200,
  handler: ({ auth, params, body }) => vehiclesService.unassignDriver(auth!, params.id!, body.reason ?? null),
});

route({
  method: "GET",
  path: "/vehicles/:id/assignments",
  access: { permissions: ["vehicle.read"] },
  uuidParams: ["id"],
  handler: ({ params }) => vehiclesService.assignmentHistory({ vehicleId: params.id! }),
});

// ── drivers ──

route({ method: "GET", path: "/drivers", access: { permissions: ["driver.read"] }, query: driverListQuery, handler: ({ query }) => driversService.list(query) });

route({ method: "GET", path: "/drivers/stats", access: { permissions: ["driver.read"] }, handler: () => driversService.stats() });

route({ method: "GET", path: "/drivers/:id", access: { permissions: ["driver.read"] }, uuidParams: ["id"], handler: ({ params }) => driversService.get(params.id!) });

route({
  method: "POST",
  path: "/drivers",
  access: { permissions: ["driver.create"] },
  body: driverInput,
  handler: ({ auth, body }) => driversService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/drivers/:id",
  access: { permissions: ["driver.update"] },
  uuidParams: ["id"],
  body: driverUpdate,
  handler: ({ auth, params, body }) => driversService.update(auth!, params.id!, body),
});

route({
  method: "GET",
  path: "/drivers/:id/assignments",
  access: { permissions: ["driver.read"] },
  uuidParams: ["id"],
  handler: ({ params }) => vehiclesService.assignmentHistory({ driverId: params.id! }),
});

route({
  method: "POST",
  path: "/drivers/:id/app-access",
  access: { permissions: ["driver.update", "user.manage"] },
  uuidParams: ["id"],
  status: 200,
  handler: ({ auth, params }) => driversService.grantAppAccess(auth!, params.id!),
});

route({
  method: "DELETE",
  path: "/drivers/:id/app-access",
  access: { permissions: ["driver.update", "user.manage"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => driversService.revokeAppAccess(auth!, params.id!),
});

// ── devices ──

route({ method: "GET", path: "/devices", access: { permissions: ["device.read"] }, query: deviceListQuery, handler: ({ query }) => devicesService.list(query) });

route({ method: "GET", path: "/devices/:id", access: { permissions: ["device.read"] }, uuidParams: ["id"], handler: ({ params }) => devicesService.get(params.id!) });

route({
  method: "POST",
  path: "/devices",
  access: { permissions: ["device.manage"] },
  body: deviceInput,
  handler: ({ auth, body }) => devicesService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/devices/:id",
  access: { permissions: ["device.manage"] },
  uuidParams: ["id"],
  body: deviceUpdate,
  handler: ({ auth, params, body }) => devicesService.update(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/devices/:id/install",
  access: { permissions: ["device.manage"] },
  uuidParams: ["id"],
  body: installDeviceRequest,
  status: 200,
  handler: ({ auth, params, body }) => devicesService.install(auth!, params.id!, body.vehicleId, body.reason ?? null),
});

route({
  method: "DELETE",
  path: "/devices/:id/installation",
  access: { permissions: ["device.manage"] },
  uuidParams: ["id"],
  body: removeDeviceRequest,
  handler: ({ auth, params, body }) => devicesService.remove(auth!, params.id!, body),
});

// The old verb-in-path form, kept for one release: the offline engine replays queued calls by URL.
route({
  method: "POST",
  path: "/devices/:id/remove",
  access: { permissions: ["device.manage"] },
  uuidParams: ["id"],
  body: removeDeviceRequest,
  status: 200,
  deprecated: { successor: "/devices/:id/installation" },
  handler: ({ auth, params, body }) => devicesService.remove(auth!, params.id!, body),
});

// ── documents ──

route({
  method: "GET",
  path: "/documents",
  access: { permissions: ["document.read"] },
  query: documentListQuery,
  handler: ({ auth, query }) => documentsService.list(auth!, query),
});

route({
  method: "GET",
  path: "/documents/:id",
  access: { permissions: ["document.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => documentsService.get(auth!, params.id!),
});

route({
  method: "POST",
  path: "/documents",
  access: { permissions: ["document.manage"] },
  body: documentInput,
  handler: ({ auth, body }) => documentsService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/documents/:id",
  access: { permissions: ["document.manage"] },
  uuidParams: ["id"],
  body: documentUpdate,
  handler: ({ auth, params, body }) => documentsService.update(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/documents/:id/renew",
  access: { permissions: ["document.manage"] },
  uuidParams: ["id"],
  body: renewDocumentRequest,
  handler: ({ auth, params, body }) => documentsService.renew(auth!, params.id!, body),
});

route({
  method: "DELETE",
  path: "/documents/:id",
  access: { permissions: ["document.manage"] },
  uuidParams: ["id"],
  status: 204,
  handler: async ({ auth, params }) => {
    await documentsService.remove(auth!, params.id!);
  },
});

route({ method: "GET", path: "/compliance/summary", access: { permissions: ["document.read"] }, handler: () => documentsService.compliance() });

// ── branches ──

route({ method: "GET", path: "/branches", access: "authenticated", handler: () => branchesService.list() });

route({
  method: "POST",
  path: "/branches",
  access: { permissions: ["tenant.settings.update"] },
  body: branchInput,
  handler: ({ auth, body }) => branchesService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/branches/:id",
  access: { permissions: ["tenant.settings.update"] },
  uuidParams: ["id"],
  body: branchUpdate,
  handler: ({ auth, params, body }) => branchesService.update(auth!, params.id!, body),
});
