import "server-only";
import {
  type GeofenceInput,
  geofenceEventQuery,
  geofenceInput,
  geofenceListQuery,
  type GeofenceUpdate,
  geofenceUpdate,
  gpsAccountInput,
  type TrackingDemoAction,
  trackingDemoAction,
  gpsAccountUpdate,
  trackQuery,
} from "@vms/contracts";
import type { z } from "zod";
import { Errors } from "../../core/errors";
import { enforce } from "../../core/rate-limit";
import { route } from "../../core/router";
import { trackingDemoService } from "./demo";
import { geofencesService } from "./geofences.service";
import { gpsService } from "./gps.service";
import { liveBus } from "./live-bus.service";
import { telemetryIngest } from "./telemetry.service";

// Port of apps/api/src/modules/tracking/tracking.controller.ts (GpsController + GeofencesController).

// ── GPS ──

/**
 * Provider webhook: authenticated by the account token in the X-VMS-Token header, not by a user
 * session. A token in the address would be written to every proxy and access log, so it is refused.
 */
route({
  method: "POST",
  path: "/gps/providers/:provider/webhook",
  access: "public",
  skipThrottle: true,
  status: 202,
  handler: async ({ params, header, query, body }) => {
    if ((query as { token?: unknown }).token !== undefined) {
      throw Errors.validation([{ path: "token", message: "Send the token in the X-VMS-Token header, not in the address" }]);
    }
    const token = header("x-vms-token")?.trim();
    // Repeated headers arrive joined by commas; a token never contains one.
    if (token?.includes(",")) throw Errors.validation([{ path: "X-VMS-Token", message: "Send one X-VMS-Token header" }]);
    if (token) await enforce([{ bucket: "webhook", key: token, limit: 120, windowMs: 60_000 }]);
    return telemetryIngest.receive(params.provider!, token, body);
  },
});

route({
  method: "GET",
  path: "/gps/live",
  access: { permissions: ["tracking.read"] },
  handler: async () => {
    await trackingDemoService.stepIfDue();
    return gpsService.live();
  },
});

/** Demo simulation: its status (advancing it when it is on); the tracking page polls this while it is on. */
route({
  method: "GET",
  path: "/gps/demo",
  access: { permissions: ["tracking.read"] },
  handler: async () => {
    await trackingDemoService.stepIfDue();
    return trackingDemoService.status();
  },
});
/** Load (or reload) the demo, turn its movement on or off, or remove everything it created. */
route<TrackingDemoAction>({
  method: "POST",
  path: "/gps/demo",
  access: { permissions: ["device.manage", "geofence.manage"] },
  body: trackingDemoAction,
  status: 200,
  handler: ({ auth, body }) => trackingDemoService.act(auth!, body.action),
});

/** Live updates (Server-Sent Events): vehicle positions, trip and alert changes visible to the caller, plus a 25 s ping. */
route({
  method: "GET",
  path: "/gps/stream",
  access: { permissions: ["tracking.read"] },
  handler: ({ auth, request }) => {
    const a = auth!;
    const visible = (vendorId: string | null) => a.scope === "tenant" || vendorId === null || a.vendorIds.includes(vendorId);
    return liveBus.sse({
      tenantId: a.tenantId!,
      signal: request.signal,
      filter: (e) => visible(e.vendorId) && (!e.userId || e.userId === a.userId),
    });
  },
});

route({ method: "GET", path: "/gps/health", access: { permissions: ["tracking.read"] }, handler: () => gpsService.health() });

route({
  method: "GET",
  path: "/gps/vehicles/:id/current",
  access: { permissions: ["tracking.read"] },
  uuidParams: ["id"],
  handler: ({ params }) => gpsService.current(params.id!),
});

route<unknown, z.infer<typeof trackQuery>>({
  method: "GET",
  path: "/gps/vehicles/:id/history",
  access: { permissions: ["tracking.read"] },
  uuidParams: ["id"],
  query: trackQuery,
  handler: ({ params, query }) => gpsService.history(params.id!, new Date(query.from), new Date(query.to), query.maxPoints),
});

route({ method: "GET", path: "/gps/accounts", access: { permissions: ["device.read"] }, handler: () => gpsService.listAccounts() });

route<z.infer<typeof gpsAccountInput>>({
  method: "POST",
  path: "/gps/accounts",
  access: { permissions: ["device.manage"] },
  body: gpsAccountInput,
  handler: ({ auth, body }) => gpsService.createAccount(auth!, body),
});

route<z.infer<typeof gpsAccountUpdate>>({
  method: "PATCH",
  path: "/gps/accounts/:id",
  access: { permissions: ["device.manage"] },
  uuidParams: ["id"],
  body: gpsAccountUpdate,
  handler: ({ auth, params, body }) => gpsService.updateAccount(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/gps/accounts/:id/rotate-token",
  access: { permissions: ["device.manage"] },
  uuidParams: ["id"],
  status: 200,
  handler: ({ auth, params }) => gpsService.rotateToken(auth!, params.id!),
});

// ── Geofences ──

route<unknown, z.infer<typeof geofenceListQuery>>({
  method: "GET",
  path: "/geofences",
  access: { permissions: ["geofence.read"] },
  query: geofenceListQuery,
  handler: ({ query }) => geofencesService.list(query),
});

route<unknown, z.infer<typeof geofenceEventQuery>>({
  method: "GET",
  path: "/geofence-events",
  access: { permissions: ["geofence.read"] },
  query: geofenceEventQuery,
  handler: ({ query }) => geofencesService.events(query),
});

route({
  method: "GET",
  path: "/geofences/:id",
  access: { permissions: ["geofence.read"] },
  uuidParams: ["id"],
  handler: ({ params }) => geofencesService.get(params.id!),
});

route<GeofenceInput>({
  method: "POST",
  path: "/geofences",
  access: { permissions: ["geofence.manage"] },
  body: geofenceInput,
  handler: ({ auth, body }) => geofencesService.create(auth!, body),
});

route<GeofenceUpdate>({
  method: "PATCH",
  path: "/geofences/:id",
  access: { permissions: ["geofence.manage"] },
  uuidParams: ["id"],
  body: geofenceUpdate,
  handler: ({ auth, params, body }) => geofencesService.update(auth!, params.id!, body),
});

route({
  method: "DELETE",
  path: "/geofences/:id",
  access: { permissions: ["geofence.manage"] },
  uuidParams: ["id"],
  status: 204,
  handler: async ({ auth, params }) => {
    await geofencesService.remove(auth!, params.id!);
  },
});
