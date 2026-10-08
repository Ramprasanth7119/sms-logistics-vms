import "server-only";
import { boardLoadRequest, boardPositionRequest, boardQuery, operationsOverviewQuery } from "@vms/contracts";
import { route } from "../../core/router";
import { boardService } from "./board.service";
import { vehicleOverview } from "./vehicle-overview.service";

// The daily board: GET /board, PATCH /board/vehicles/:id/position, POST /board/load.
// Lifecycle moves (start, arrive, complete…) and driver changes use the existing trip and vehicle routes.

route({ method: "GET", path: "/board", access: { permissions: ["vehicle.read", "trip.read"] }, query: boardQuery, handler: ({ query }) => boardService.board(query) });

route({
  method: "PATCH",
  path: "/board/vehicles/:id/position",
  access: { permissions: ["trip.update"] },
  uuidParams: ["id"],
  body: boardPositionRequest,
  handler: ({ auth, params, body }) => boardService.position(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/board/load",
  access: { permissions: ["trip.create", "trip.assign"] },
  body: boardLoadRequest,
  handler: ({ auth, body }) => boardService.load(auth!, body),
});

route({
  method: "GET",
  path: "/dashboard/operations",
  access: { permissions: ["vehicle.read", "trip.read"] },
  query: operationsOverviewQuery,
  handler: ({ auth, query }) => boardService.overview(auth!, query.vendorId),
});

route({
  method: "GET",
  path: "/vehicles/:id/overview",
  access: { permissions: ["vehicle.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => vehicleOverview(auth!, params.id!),
});
