import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  assignTripRequest,
  cursorPageQuery,
  stopActionRequest,
  swapVehicleRequest,
  trackQuery,
  tripActionRequest,
  tripInput,
  tripListQuery,
  tripUpdate,
} from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { TripsService } from "./trips.service";

class TripListQueryDto extends createZodDto(tripListQuery) {}
class TripInputDto extends createZodDto(tripInput) {}
class TripUpdateDto extends createZodDto(tripUpdate) {}
class AssignTripDto extends createZodDto(assignTripRequest) {}
class TripActionDto extends createZodDto(tripActionRequest.omit({ action: true })) {}
class SwapVehicleDto extends createZodDto(swapVehicleRequest) {}
class StopActionDto extends createZodDto(stopActionRequest) {}
class TrackQueryDto extends createZodDto(trackQuery.pick({ maxPoints: true })) {}
class VehicleTripsQueryDto extends createZodDto(cursorPageQuery) {}

const uuid = new ParseUUIDPipe();

@ApiTags("trips")
@Controller()
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @RequirePermissions("trip.read")
  @Get("trips")
  list(@CurrentAuth() auth: AuthContext, @Query() q: TripListQueryDto) {
    return this.trips.list(auth, q);
  }

  @RequirePermissions("trip.read")
  @Get("trips/stats")
  stats(@CurrentAuth() auth: AuthContext) {
    return this.trips.stats(auth);
  }

  @RequirePermissions("trip.read")
  @Get("trips/:id")
  get(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    return this.trips.get(auth, id);
  }

  @RequirePermissions("trip.read")
  @Get("trips/:id/track")
  track(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Query() q: TrackQueryDto) {
    return this.trips.track(auth, id, q.maxPoints);
  }

  @RequirePermissions("trip.read")
  @Get("vehicles/:id/trips")
  vehicleTrips(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Query() q: VehicleTripsQueryDto) {
    return this.trips.list(auth, { ...q, view: "all", vehicleId: id });
  }

  @RequirePermissions("trip.create")
  @Post("trips")
  create(@CurrentAuth() auth: AuthContext, @Body() body: TripInputDto) {
    return this.trips.create(auth, body);
  }

  @RequirePermissions("trip.update")
  @Patch("trips/:id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripUpdateDto) {
    return this.trips.update(auth, id, body);
  }

  @RequirePermissions("trip.assign")
  @Post("trips/:id/assign")
  @HttpCode(200)
  assign(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: AssignTripDto) {
    return this.trips.assign(auth, id, body);
  }

  @RequirePermissions("trip.update")
  @Post("trips/:id/schedule")
  @HttpCode(200)
  schedule(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "schedule", body);
  }

  @RequirePermissions("trip.assign")
  @Post("trips/:id/unassign")
  @HttpCode(200)
  unassign(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "unassign", body);
  }

  @RequirePermissions("trip.assign")
  @Post("trips/:id/dispatch")
  @HttpCode(200)
  dispatch(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "dispatch", body);
  }

  @RequirePermissions("trip.start")
  @Post("trips/:id/start")
  @HttpCode(200)
  start(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "start", body);
  }

  @RequirePermissions("trip.complete")
  @Post("trips/:id/arrive")
  @HttpCode(200)
  arrive(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "arrive", body);
  }

  @RequirePermissions("trip.complete")
  @Post("trips/:id/complete")
  @HttpCode(200)
  complete(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "complete", body);
  }

  @RequirePermissions("trip.cancel")
  @Post("trips/:id/cancel")
  @HttpCode(200)
  cancel(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "cancel", body);
  }

  @RequirePermissions("trip.cancel")
  @Post("trips/:id/abort")
  @HttpCode(200)
  abort(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "abort", body);
  }

  @RequirePermissions("trip.cancel")
  @Post("trips/:id/hold")
  @HttpCode(200)
  hold(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "hold", body);
  }

  @RequirePermissions("trip.cancel")
  @Post("trips/:id/resume")
  @HttpCode(200)
  resume(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: TripActionDto) {
    return this.trips.act(auth, id, "resume", body);
  }

  @RequirePermissions("trip.swap_vehicle")
  @Post("trips/:id/swap-vehicle")
  @HttpCode(200)
  swap(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: SwapVehicleDto) {
    return this.trips.swapVehicle(auth, id, body);
  }

  /** Arrival / departure at a stop. Needs trip.start or trip.complete (checked by the service). */
  @RequirePermissions("trip.read")
  @Post("trips/:id/stops/:stopId")
  @HttpCode(200)
  stop(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Param("stopId", uuid) stopId: string, @Body() body: StopActionDto) {
    return this.trips.stopAction(auth, id, stopId, body);
  }
}
