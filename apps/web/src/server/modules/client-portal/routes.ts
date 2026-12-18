import "server-only";
import { type ClientTripsQuery, clientExportQuery, clientTripsQuery } from "@vms/contracts";
import { HEAVY_THROTTLE } from "../../core/rate-limit";
import { route } from "../../core/router";
import { clientTripsService } from "./client-trips.service";

// Client portal: the only data routes a client login (customer scope) can call. Read-only.

route<unknown, ClientTripsQuery>({
  method: "GET",
  path: "/client/trips",
  access: { permissions: ["client_trip.read"] },
  query: clientTripsQuery,
  handler: ({ query }) => clientTripsService.list(query),
});

route<unknown, ClientTripsQuery>({
  method: "GET",
  path: "/client/trips/export",
  access: { permissions: ["client_trip.read"] },
  throttle: HEAVY_THROTTLE,
  query: clientExportQuery as never,
  handler: ({ query }) => clientTripsService.exportXlsx(query),
});
