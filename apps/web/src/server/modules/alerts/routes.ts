import "server-only";
import {
  alertActionRequest,
  alertBulkRequest,
  alertListQuery,
  channelTestRequest,
  channelUpdate,
  deliveryListQuery,
  inboxReadRequest,
  notificationSettings,
  ruleInput,
  ruleUpdate,
  targetInput,
  targetUpdate,
} from "@vms/contracts";
import { z } from "zod";
import { HttpStatusError, route } from "../../core/router";
import { liveBus } from "../tracking/live-bus.service";
import { alertsService } from "./alerts.service";
import { notificationsService } from "./notifications.service";
import { rulesService } from "./rules.service";

// Port of apps/api/src/modules/alerts/alerts.controller.ts (AlertsController + NotificationsController).

const inboxQuery = z.object({ unread: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) });
const effectiveQuery = z.object({ vehicleId: z.uuid() });
const channelParam = z.enum(["email", "telegram", "whatsapp"]);

// ── /alerts ──

route({ method: "GET", path: "/alerts", access: { permissions: ["alert.read"] }, query: alertListQuery, handler: ({ query }) => alertsService.list(query) });

route({ method: "GET", path: "/alerts/summary", access: { permissions: ["alert.read"] }, handler: () => alertsService.summary() });

route({ method: "GET", path: "/alerts/rules", access: { permissions: ["alert.read"] }, handler: ({ auth }) => rulesService.list(auth!) });

route({
  method: "GET",
  path: "/alerts/rules/effective",
  access: { permissions: ["alert.read"] },
  query: effectiveQuery,
  handler: ({ auth, query }) => rulesService.effective(auth!, query.vehicleId),
});

route({ method: "POST", path: "/alerts/rules", access: { permissions: ["alert.manage"] }, body: ruleInput, handler: ({ auth, body }) => rulesService.create(auth!, body) });

route({
  method: "PATCH",
  path: "/alerts/rules/:id",
  access: { permissions: ["alert.manage"] },
  uuidParams: ["id"],
  body: ruleUpdate,
  handler: ({ auth, params, body }) => rulesService.update(auth!, params.id!, body),
});

route({
  method: "DELETE",
  path: "/alerts/rules/:id",
  access: { permissions: ["alert.manage"] },
  uuidParams: ["id"],
  status: 204,
  handler: async ({ auth, params }) => {
    await rulesService.remove(auth!, params.id!);
  },
});

route({
  method: "POST",
  path: "/alerts/bulk",
  access: { permissions: ["alert.acknowledge"] },
  status: 200,
  body: alertBulkRequest,
  handler: ({ auth, body }) => alertsService.bulk(auth!, body.ids, body.action, body.note ?? null),
});

route({ method: "GET", path: "/alerts/:id", access: { permissions: ["alert.read"] }, uuidParams: ["id"], handler: ({ params }) => alertsService.get(params.id!) });

route({
  method: "POST",
  path: "/alerts/:id/acknowledge",
  access: { permissions: ["alert.acknowledge"] },
  uuidParams: ["id"],
  status: 200,
  body: alertActionRequest,
  handler: ({ auth, params, body }) => alertsService.act(auth!, params.id!, "acknowledge", body),
});

route({
  method: "POST",
  path: "/alerts/:id/resolve",
  access: { permissions: ["alert.acknowledge"] },
  uuidParams: ["id"],
  status: 200,
  body: alertActionRequest,
  handler: ({ auth, params, body }) => alertsService.act(auth!, params.id!, "resolve", body),
});

// ── /notifications: the signed-in user's inbox ──

route({
  method: "GET",
  path: "/notifications/inbox",
  access: "authenticated",
  query: inboxQuery,
  handler: ({ auth, query }) => notificationsService.inbox(auth!, { unread: query.unread === "true", limit: query.limit }),
});

route({
  method: "POST",
  path: "/notifications/inbox/read",
  access: "authenticated",
  status: 200,
  body: inboxReadRequest,
  handler: ({ auth, body }) => notificationsService.markRead(auth!, body),
});

/** The user's notifications and alert changes they may see, as they happen (SSE, 25 s ping). */
route({
  method: "GET",
  path: "/notifications/stream",
  access: "authenticated",
  handler: ({ auth, request }) => {
    const a = auth!;
    // Alert changes go only to holders of alert.read; everyone keeps their own notifications.
    const canSeeAlerts = a.permissions.has("alert.read");
    const visible = (vendorId: string | null) => canSeeAlerts && (a.scope === "tenant" || vendorId === null || a.vendorIds.includes(vendorId));
    return liveBus.sse({
      tenantId: a.tenantId!,
      signal: request.signal,
      filter: (e) => e.tenantId === a.tenantId && (e.message.type === "notification" ? e.userId === a.userId : e.message.type === "alert" && visible(e.vendorId)),
    });
  },
});

// ── /notifications: set-up ──

route({ method: "GET", path: "/notifications/channels", access: { permissions: ["notification.manage"] }, handler: () => notificationsService.channels() });

route({
  method: "PUT",
  path: "/notifications/channels/:channel",
  access: { permissions: ["notification.manage"] },
  body: channelUpdate,
  handler: ({ auth, params, body }) => notificationsService.updateChannel(auth!, channelParam.parse(params.channel), body),
});

route({
  method: "POST",
  path: "/notifications/channels/:channel/test",
  access: { permissions: ["notification.manage"] },
  status: 200,
  body: channelTestRequest,
  handler: ({ auth, params, body }) => notificationsService.testChannel(auth!, channelParam.parse(params.channel), body.address),
});

route({ method: "GET", path: "/notifications/targets", access: { permissions: ["alert.read"] }, handler: () => notificationsService.listTargets() });

route({ method: "POST", path: "/notifications/targets", access: { permissions: ["alert.manage"] }, body: targetInput, handler: ({ auth, body }) => notificationsService.createTarget(auth!, body) });

route({
  method: "PATCH",
  path: "/notifications/targets/:id",
  access: { permissions: ["alert.manage"] },
  uuidParams: ["id"],
  body: targetUpdate,
  handler: ({ auth, params, body }) => notificationsService.updateTarget(auth!, params.id!, body),
});

route({
  method: "DELETE",
  path: "/notifications/targets/:id",
  access: { permissions: ["alert.manage"] },
  uuidParams: ["id"],
  status: 204,
  handler: async ({ auth, params }) => {
    await notificationsService.removeTarget(auth!, params.id!);
  },
});

route({
  method: "GET",
  path: "/notifications/deliveries",
  access: { permissions: ["notification.manage"] },
  query: deliveryListQuery,
  handler: ({ query }) => notificationsService.deliveries(query),
});

route({ method: "GET", path: "/notifications/settings", access: { permissions: ["notification.manage"] }, handler: ({ auth }) => notificationsService.settings(auth!) });

route({
  method: "PUT",
  path: "/notifications/settings",
  access: { permissions: ["notification.manage"] },
  body: notificationSettings,
  handler: ({ auth, body }) => notificationsService.updateSettings(auth!, body),
});

// ── provider webhooks (public, signed) ──

/** Meta's subscription check: the challenge is echoed as the raw body (Nest returned the string as is). */
route({
  method: "GET",
  path: "/notifications/webhooks/whatsapp",
  access: "public",
  handler: ({ query }) => {
    const q = query as Record<string, string | string[] | undefined>;
    const one = (k: string) => {
      const v = q[k];
      return Array.isArray(v) ? v[0] : v;
    };
    const challenge = notificationsService.verifyWhatsApp(one("hub.mode"), one("hub.verify_token"), one("hub.challenge"));
    return new Response(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  },
});

/** Delivery receipts; the HMAC is checked over the exact bytes received, so the body is read raw. */
route({
  method: "POST",
  path: "/notifications/webhooks/whatsapp",
  access: "public",
  status: 200,
  rawBody: true,
  handler: async ({ request, header }) => {
    const raw = Buffer.from(await request.arrayBuffer());
    if (raw.length > 1_048_576) throw new HttpStatusError(413, "Payload too large");
    let body: unknown = {};
    if (raw.length) {
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        throw new HttpStatusError(400, "Malformed request body");
      }
    }
    return notificationsService.whatsAppStatus(header("x-hub-signature-256") ?? undefined, raw, body);
  },
});
