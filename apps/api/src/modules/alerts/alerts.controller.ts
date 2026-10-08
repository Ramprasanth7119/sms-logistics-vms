import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, type RawBodyRequest, Req, Sse } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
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
import type { Request } from "express";
import { createZodDto } from "nestjs-zod";
import { filter, interval, map, merge, type Observable } from "rxjs";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { Authenticated, CurrentAuth, Public, RequirePermissions } from "../auth/decorators";
import { LiveBus } from "../tracking/live-bus.service";
import { AlertsService } from "./alerts.service";
import { NotificationsService } from "./notifications.service";
import { RulesService } from "./rules.service";

class AlertListDto extends createZodDto(alertListQuery) {}
class AlertActionDto extends createZodDto(alertActionRequest) {}
class AlertBulkDto extends createZodDto(alertBulkRequest) {}
class RuleInputDto extends createZodDto(ruleInput) {}
class RuleUpdateDto extends createZodDto(ruleUpdate) {}
class ChannelUpdateDto extends createZodDto(channelUpdate) {}
class ChannelTestDto extends createZodDto(channelTestRequest) {}
class TargetInputDto extends createZodDto(targetInput) {}
class TargetUpdateDto extends createZodDto(targetUpdate) {}
class DeliveryListDto extends createZodDto(deliveryListQuery) {}
class SettingsDto extends createZodDto(notificationSettings) {}
class InboxQueryDto extends createZodDto(z.object({ unread: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) })) {}
class InboxReadDto extends createZodDto(inboxReadRequest) {}
class EffectiveQueryDto extends createZodDto(z.object({ vehicleId: z.uuid() })) {}

const uuid = new ParseUUIDPipe();
const channelParam = z.enum(["email", "telegram", "whatsapp"]);

@ApiTags("alerts")
@Controller("alerts")
export class AlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly rules: RulesService,
  ) {}

  @RequirePermissions("alert.read")
  @Get()
  list(@Query() q: AlertListDto) {
    return this.alerts.list(q);
  }

  @RequirePermissions("alert.read")
  @Get("summary")
  summary() {
    return this.alerts.summary();
  }

  @RequirePermissions("alert.read")
  @Get("rules")
  listRules(@CurrentAuth() auth: AuthContext) {
    return this.rules.list(auth);
  }

  @RequirePermissions("alert.read")
  @Get("rules/effective")
  effective(@CurrentAuth() auth: AuthContext, @Query() q: EffectiveQueryDto) {
    return this.rules.effective(auth, q.vehicleId);
  }

  @RequirePermissions("alert.manage")
  @Post("rules")
  createRule(@CurrentAuth() auth: AuthContext, @Body() body: RuleInputDto) {
    return this.rules.create(auth, body);
  }

  @RequirePermissions("alert.manage")
  @Patch("rules/:id")
  updateRule(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: RuleUpdateDto) {
    return this.rules.update(auth, id, body);
  }

  @RequirePermissions("alert.manage")
  @Delete("rules/:id")
  @HttpCode(204)
  async removeRule(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    await this.rules.remove(auth, id);
  }

  @RequirePermissions("alert.acknowledge")
  @Post("bulk")
  @HttpCode(200)
  bulk(@CurrentAuth() auth: AuthContext, @Body() body: AlertBulkDto) {
    return this.alerts.bulk(auth, body.ids, body.action, body.note ?? null);
  }

  @RequirePermissions("alert.read")
  @Get(":id")
  get(@Param("id", uuid) id: string) {
    return this.alerts.get(id);
  }

  @RequirePermissions("alert.acknowledge")
  @Post(":id/acknowledge")
  @HttpCode(200)
  acknowledge(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: AlertActionDto) {
    return this.alerts.act(auth, id, "acknowledge", body);
  }

  @RequirePermissions("alert.acknowledge")
  @Post(":id/resolve")
  @HttpCode(200)
  resolve(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: AlertActionDto) {
    return this.alerts.act(auth, id, "resolve", body);
  }
}

@ApiTags("notifications")
@Controller("notifications")
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly bus: LiveBus,
  ) {}

  // ── the signed-in user's inbox ──

  @Authenticated()
  @Get("inbox")
  inbox(@CurrentAuth() auth: AuthContext, @Query() q: InboxQueryDto) {
    return this.notifications.inbox(auth, { unread: q.unread === "true", limit: q.limit });
  }

  @Authenticated()
  @Post("inbox/read")
  @HttpCode(200)
  read(@CurrentAuth() auth: AuthContext, @Body() body: InboxReadDto) {
    return this.notifications.markRead(auth, body);
  }

  /** The user's notifications and alert changes they may see, as they happen. */
  @Authenticated()
  @Sse("stream")
  stream(@CurrentAuth() auth: AuthContext): Observable<MessageEvent> {
    const visible = (vendorId: string | null) => auth.scope === "tenant" || vendorId === null || auth.vendorIds.includes(vendorId);
    const updates = this.bus.updates().pipe(
      filter((e) => e.tenantId === auth.tenantId && (e.message.type === "notification" ? e.userId === auth.userId : e.message.type === "alert" && visible(e.vendorId))),
      map((e) => ({ type: e.message.type, data: e.message }) as MessageEvent),
    );
    const heartbeat = interval(25_000).pipe(map(() => ({ type: "ping", data: { at: new Date().toISOString() } }) as MessageEvent));
    return merge(updates, heartbeat);
  }

  // ── set-up ──

  @RequirePermissions("notification.manage")
  @Get("channels")
  channels() {
    return this.notifications.channels();
  }

  @RequirePermissions("notification.manage")
  @Put("channels/:channel")
  updateChannel(@CurrentAuth() auth: AuthContext, @Param("channel") channel: string, @Body() body: ChannelUpdateDto) {
    return this.notifications.updateChannel(auth, channelParam.parse(channel), body);
  }

  @RequirePermissions("notification.manage")
  @Post("channels/:channel/test")
  @HttpCode(200)
  test(@CurrentAuth() auth: AuthContext, @Param("channel") channel: string, @Body() body: ChannelTestDto) {
    return this.notifications.testChannel(auth, channelParam.parse(channel), body.address);
  }

  @RequirePermissions("alert.read")
  @Get("targets")
  targets() {
    return this.notifications.listTargets();
  }

  @RequirePermissions("alert.manage")
  @Post("targets")
  createTarget(@CurrentAuth() auth: AuthContext, @Body() body: TargetInputDto) {
    return this.notifications.createTarget(auth, body);
  }

  @RequirePermissions("alert.manage")
  @Patch("targets/:id")
  updateTarget(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TargetUpdateDto) {
    return this.notifications.updateTarget(auth, id, body);
  }

  @RequirePermissions("alert.manage")
  @Delete("targets/:id")
  @HttpCode(204)
  async removeTarget(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    await this.notifications.removeTarget(auth, id);
  }

  @RequirePermissions("notification.manage")
  @Get("deliveries")
  deliveries(@Query() q: DeliveryListDto) {
    return this.notifications.deliveries(q);
  }

  @RequirePermissions("notification.manage")
  @Get("settings")
  settings(@CurrentAuth() auth: AuthContext) {
    return this.notifications.settings(auth);
  }

  @RequirePermissions("notification.manage")
  @Put("settings")
  updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: SettingsDto) {
    return this.notifications.updateSettings(auth, body);
  }

  // ── provider webhooks (public, signed) ──

  @Public()
  @Get("webhooks/whatsapp")
  verifyWhatsApp(@Query("hub.mode") mode?: string, @Query("hub.verify_token") token?: string, @Query("hub.challenge") challenge?: string) {
    return this.notifications.verifyWhatsApp(mode, token, challenge);
  }

  @Public()
  @Post("webhooks/whatsapp")
  @HttpCode(200)
  whatsAppStatus(@Headers("x-hub-signature-256") signature: string | undefined, @Req() req: RawBodyRequest<Request>, @Body() body: unknown) {
    return this.notifications.whatsAppStatus(signature, req.rawBody, body);
  }
}
