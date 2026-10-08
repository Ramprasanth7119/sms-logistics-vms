import "server-only";
import { activityQuery } from "@vms/contracts";
import { route } from "@/server/core/router";
import { overviewService } from "./overview.service";

// Port of apps/api/src/modules/overview/overview.controller.ts.

route({ method: "GET", path: "/overview", access: "authenticated", handler: ({ auth }) => overviewService.overview(auth!) });

route({ method: "GET", path: "/audit-logs/activity", access: { permissions: ["audit.read"] }, query: activityQuery, handler: ({ auth, query }) => overviewService.activity(auth!, query) });
