import "server-only";
import { dashboardQuery } from "@vms/contracts";
import { route } from "../../core/router";
import { dashboardService } from "./dashboard.service";

// Fleet intelligence dashboard: money needs finance access; fleet and operations need trips.
route({ method: "GET", path: "/dashboard/money", access: { permissions: ["finance.read"] }, query: dashboardQuery, handler: ({ auth, query }) => dashboardService.money(auth!, query) });
route({ method: "GET", path: "/dashboard/fleet", access: { permissions: ["trip.read", "vehicle.read"] }, query: dashboardQuery, handler: ({ auth, query }) => dashboardService.fleet(auth!, query) });
