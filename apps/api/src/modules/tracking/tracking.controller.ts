import { Body, Controller, Delete, Get, Headers, HttpCode, type MessageEvent, Param, ParseUUIDPipe, Patch, Post, Query, Sse } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { geofenceEventQuery, geofenceInput, geofenceListQuery, geofenceUpdate, gpsAccountInput, gpsAccountUpdate, trackQuery } from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { filter, interval, map, merge, type Observable } from "rxjs";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, Public, RequirePermissions } from "../auth/decorators";
import { GeofencesService } from "./geofences.service";
import { GpsService } from "./gps.service";
import { LiveBus } from "./live-bus.service";
import { TelemetryIngest } from "./telemetry.service";

class TrackQueryDto extends createZodDto(trackQuery) {}
class GpsAccountInputDto extends createZodDto(gpsAccountInput) {}
class GpsAccountUpdateDto extends createZodDto(gpsAccountUpdate) {}
class GeofenceListQueryDto extends createZodDto(geofenceListQuery) {}
class GeofenceInputDto extends createZodDto(geofenceInput) {}
class GeofenceUpdateDto extends createZodDto(geofenceUpdate) {}
class GeofenceEventQueryDto extends createZodDto(geofenceEventQuery) {}

const uuid = new ParseUUIDPipe();

@ApiTags("gps")
@Controller("gps")
export class GpsController {
  constructor(
    private readonly gps: GpsService,
    private readonly ingest: TelemetryIngest,
    private readonly bus: LiveBus,
  ) {}

  /**
   * Provider webhook. Authenticated by the GPS account token (X-VMS-Token header, or ?token= for
   * providers that cannot set headers), not by a user session. Not rate limited per IP: trackers
   * report through the provider's few servers.
   */
  @Public()
  @SkipThrottle()
  @Post("providers/:provider/webhook")
  @HttpCode(202)
  webhook(@Param("provider") provider: string, @Headers("x-vms-token") header: string | undefined, @Query("token") query: string | undefined, @Body() body: unknown) {
    return this.ingest.receive(provider, header ?? query, body);
  }

  @RequirePermissions("tracking.read")
  @Get("live")
  live() {
    return this.gps.live();
  }

  /**
   * Live updates as server-sent events (positions, connectivity, geofence and trip events), limited
   * to the vendors the user may see. Clients read it with fetch() so the access token can be sent.
   */
  @RequirePermissions("tracking.read")
  @Sse("stream")
  stream(@CurrentAuth() auth: AuthContext): Observable<MessageEvent> {
    const visible = (vendorId: string | null) => auth.scope === "tenant" || vendorId === null || auth.vendorIds.includes(vendorId);
    const updates = this.bus.updates().pipe(
      filter((e) => e.tenantId === auth.tenantId && visible(e.vendorId) && (!e.userId || e.userId === auth.userId)),
      map((e) => ({ type: e.message.type, data: e.message }) as MessageEvent),
    );
    const heartbeat = interval(25_000).pipe(map(() => ({ type: "ping", data: { at: new Date().toISOString() } }) as MessageEvent));
    return merge(updates, heartbeat);
  }

  @RequirePermissions("tracking.read")
  @Get("health")
  health() {
    return this.gps.health();
  }

  @RequirePermissions("tracking.read")
  @Get("vehicles/:id/current")
  current(@Param("id", uuid) id: string) {
    return this.gps.current(id);
  }

  @RequirePermissions("tracking.read")
  @Get("vehicles/:id/history")
  history(@Param("id", uuid) id: string, @Query() q: TrackQueryDto) {
    return this.gps.history(id, new Date(q.from), new Date(q.to), q.maxPoints);
  }

  @RequirePermissions("device.read")
  @Get("accounts")
  accounts() {
    return this.gps.listAccounts();
  }

  @RequirePermissions("device.manage")
  @Post("accounts")
  createAccount(@CurrentAuth() auth: AuthContext, @Body() body: GpsAccountInputDto) {
    return this.gps.createAccount(auth, body);
  }

  @RequirePermissions("device.manage")
  @Patch("accounts/:id")
  updateAccount(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: GpsAccountUpdateDto) {
    return this.gps.updateAccount(auth, id, body);
  }

  @RequirePermissions("device.manage")
  @Post("accounts/:id/rotate-token")
  @HttpCode(200)
  rotate(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    return this.gps.rotateToken(auth, id);
  }
}

@ApiTags("geofences")
@Controller()
export class GeofencesController {
  constructor(private readonly geofences: GeofencesService) {}

  @RequirePermissions("geofence.read")
  @Get("geofences")
  list(@Query() q: GeofenceListQueryDto) {
    return this.geofences.list(q);
  }

  @RequirePermissions("geofence.read")
  @Get("geofence-events")
  events(@Query() q: GeofenceEventQueryDto) {
    return this.geofences.events(q);
  }

  @RequirePermissions("geofence.read")
  @Get("geofences/:id")
  get(@Param("id", uuid) id: string) {
    return this.geofences.get(id);
  }

  @RequirePermissions("geofence.manage")
  @Post("geofences")
  create(@CurrentAuth() auth: AuthContext, @Body() body: GeofenceInputDto) {
    return this.geofences.create(auth, body);
  }

  @RequirePermissions("geofence.manage")
  @Patch("geofences/:id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: GeofenceUpdateDto) {
    return this.geofences.update(auth, id, body);
  }

  @RequirePermissions("geofence.manage")
  @Delete("geofences/:id")
  @HttpCode(204)
  async remove(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string): Promise<void> {
    await this.geofences.remove(auth, id);
  }
}
