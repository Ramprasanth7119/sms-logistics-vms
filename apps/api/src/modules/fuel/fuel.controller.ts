import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { efficiencyQuery, fuelEventQuery, fuelListQuery, fuelTransactionInput, fuelTransactionUpdate, rejectFuelRequest, resolveFuelEventRequest, versioned } from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { FuelService } from "./fuel.service";

class FuelListQueryDto extends createZodDto(fuelListQuery) {}
class FuelInputDto extends createZodDto(fuelTransactionInput) {}
class FuelUpdateDto extends createZodDto(fuelTransactionUpdate) {}
class ApproveDto extends createZodDto(z.object(versioned)) {}
class RejectDto extends createZodDto(rejectFuelRequest) {}
class FuelEventQueryDto extends createZodDto(fuelEventQuery) {}
class ResolveDto extends createZodDto(resolveFuelEventRequest) {}
class EfficiencyQueryDto extends createZodDto(efficiencyQuery) {}

const uuid = new ParseUUIDPipe();

@ApiTags("fuel")
@Controller("fuel")
export class FuelController {
  constructor(private readonly fuel: FuelService) {}

  @RequirePermissions("fuel.read")
  @Get("transactions")
  list(@CurrentAuth() auth: AuthContext, @Query() q: FuelListQueryDto) {
    return this.fuel.list(auth, q);
  }

  @RequirePermissions("fuel.read")
  @Get("transactions/:id")
  get(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    return this.fuel.get(auth, id);
  }

  /** Drivers can record fuel for the vehicle they drive (fuel.create without fuel.read). */
  @RequirePermissions("fuel.create")
  @Post("transactions")
  create(@CurrentAuth() auth: AuthContext, @Body() body: FuelInputDto) {
    return this.fuel.create(auth, body);
  }

  @RequirePermissions("fuel.create")
  @Patch("transactions/:id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: FuelUpdateDto) {
    return this.fuel.update(auth, id, body);
  }

  @RequirePermissions("fuel.approve")
  @Post("transactions/:id/approve")
  @HttpCode(200)
  approve(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: ApproveDto) {
    return this.fuel.decide(auth, id, "approve", body);
  }

  @RequirePermissions("fuel.approve")
  @Post("transactions/:id/reject")
  @HttpCode(200)
  reject(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: RejectDto) {
    return this.fuel.decide(auth, id, "reject", body);
  }

  @RequirePermissions("fuel.read")
  @Get("events")
  events(@Query() q: FuelEventQueryDto) {
    return this.fuel.listEvents(q);
  }

  @RequirePermissions("fuel.approve")
  @Post("events/:id/resolve")
  @HttpCode(200)
  resolve(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: ResolveDto) {
    return this.fuel.resolveEvent(auth, id, body);
  }

  @RequirePermissions("fuel.read")
  @Get("efficiency")
  efficiency(@Query() q: EfficiencyQueryDto) {
    return this.fuel.efficiency(q);
  }

  /** Vehicle summary: last 30 days' efficiency plus recent fills and events. */
  @RequirePermissions("fuel.read")
  @Get("vehicles/:id")
  async vehicle(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    const to = new Date();
    const from = new Date(to.getTime() - 30 * 86_400_000);
    const [efficiency, transactions, events] = [
      await this.fuel.efficiency({ from: from.toISOString(), to: to.toISOString(), vehicleId: id }),
      await this.fuel.list(auth, { vehicleId: id, limit: 10 }),
      await this.fuel.listEvents({ vehicleId: id, limit: 10 }),
    ];
    return { efficiency: efficiency.totals, transactions: transactions.items, events: events.items };
  }
}
