import "server-only";
import { type SyncPushRequest, syncPullQuery, syncPushRequest } from "@vms/contracts";
import type { z } from "zod";
import { route } from "../../core/router";
import { syncService } from "./sync.service";

// Port of apps/api/src/modules/sync/sync.controller.ts. Record-level access is enforced per entity inside the service.

route({
  method: "GET",
  path: "/sync/status",
  access: "authenticated",
  handler: ({ auth }) => syncService.status(auth!),
});

route<unknown, z.infer<typeof syncPullQuery>>({
  method: "GET",
  path: "/sync/pull",
  access: "authenticated",
  query: syncPullQuery,
  handler: ({ auth, query }) => syncService.pull(auth!, query.cursor, query.limit),
});

route<SyncPushRequest>({
  method: "POST",
  path: "/sync/push",
  access: "authenticated",
  status: 200,
  body: syncPushRequest,
  handler: async ({ auth, body }) => ({ results: await syncService.push(auth!, body.mutations) }),
});
