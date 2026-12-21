import "server-only";
import { type DeskVehiclesQuery, deskVehiclesQuery, type TripListQuery, tripListQuery } from "@vms/contracts";
import { HEAVY_THROTTLE } from "../../core/rate-limit";
import { route } from "../../core/router";
import { deskService } from "./desk.service";

// Trip Desk: the trucks a desk may pick (with "busy", never the other trip) and the Excel of its trips.

route<unknown, DeskVehiclesQuery>({
  method: "GET",
  path: "/desk/vehicles",
  access: { permissions: ["trip.assign"] },
  query: deskVehiclesQuery,
  handler: ({ query }) => deskService.vehicles(query),
});

route<unknown, TripListQuery>({
  method: "GET",
  path: "/desk/trips/export",
  access: { permissions: ["trip.read"] },
  throttle: HEAVY_THROTTLE,
  query: tripListQuery,
  handler: ({ auth, query }) => deskService.exportXlsx(auth!, query),
});
