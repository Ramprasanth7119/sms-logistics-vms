import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { complianceCalendarQuery, complianceSettings, componentInput, componentUpdate, planInput, planListQuery, planUpdate, workOrderAction, workOrderInput, workOrderListQuery, workOrderUpdate } from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { ComplianceService } from "./compliance.service";
import { MaintenanceService } from "./maintenance.service";

class PlanInputDto extends createZodDto(planInput) {}
class PlanUpdateDto extends createZodDto(planUpdate) {}
class PlanListDto extends createZodDto(planListQuery) {}
class WorkOrderInputDto extends createZodDto(workOrderInput) {}
class WorkOrderUpdateDto extends createZodDto(workOrderUpdate) {}
class WorkOrderActionDto extends createZodDto(workOrderAction) {}
class WorkOrderListDto extends createZodDto(workOrderListQuery) {}
class ComponentInputDto extends createZodDto(componentInput) {}
class ComponentUpdateDto extends createZodDto(componentUpdate) {}
class ComponentListDto extends createZodDto(z.object({ vehicleId: z.uuid().optional(), status: z.enum(["fitted", "removed"]).optional() })) {}
class CalendarDto extends createZodDto(complianceCalendarQuery) {}
class ComplianceSettingsDto extends createZodDto(complianceSettings) {}

const uuid = new ParseUUIDPipe();

@ApiTags("maintenance")
@Controller("maintenance")
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @RequirePermissions("maintenance.read")
  @Get("summary")
  summary() {
    return this.maintenance.summary();
  }

  @RequirePermissions("maintenance.read")
  @Get("plans")
  plans(@Query() q: PlanListDto) {
    return this.maintenance.plans(q);
  }

  @RequirePermissions("maintenance.manage")
  @Post("plans")
  createPlan(@CurrentAuth() auth: AuthContext, @Body() body: PlanInputDto) {
    return this.maintenance.createPlan(auth, body);
  }

  @RequirePermissions("maintenance.manage")
  @Patch("plans/:id")
  updatePlan(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: PlanUpdateDto) {
    return this.maintenance.updatePlan(auth, id, body);
  }

  @RequirePermissions("maintenance.read")
  @Get("work-orders")
  workOrders(@Query() q: WorkOrderListDto) {
    return this.maintenance.listWorkOrders(q);
  }

  @RequirePermissions("maintenance.read")
  @Get("work-orders/:id")
  workOrder(@Param("id", uuid) id: string) {
    return this.maintenance.getWorkOrder(id);
  }

  @RequirePermissions("maintenance.manage")
  @Post("work-orders")
  createWorkOrder(@CurrentAuth() auth: AuthContext, @Body() body: WorkOrderInputDto) {
    return this.maintenance.createWorkOrder(auth, body);
  }

  @RequirePermissions("maintenance.manage")
  @Patch("work-orders/:id")
  updateWorkOrder(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: WorkOrderUpdateDto) {
    return this.maintenance.updateWorkOrder(auth, id, body);
  }

  @RequirePermissions("maintenance.manage")
  @Post("work-orders/:id/action")
  @HttpCode(200)
  act(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: WorkOrderActionDto) {
    return this.maintenance.actWorkOrder(auth, id, body);
  }

  @RequirePermissions("maintenance.read")
  @Get("components")
  components(@Query() q: ComponentListDto) {
    return this.maintenance.components(q);
  }

  @RequirePermissions("maintenance.manage")
  @Post("components")
  createComponent(@CurrentAuth() auth: AuthContext, @Body() body: ComponentInputDto) {
    return this.maintenance.createComponent(auth, body);
  }

  @RequirePermissions("maintenance.manage")
  @Patch("components/:id")
  updateComponent(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: ComponentUpdateDto) {
    return this.maintenance.updateComponent(auth, id, body);
  }
}

@ApiTags("compliance")
@Controller("compliance")
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  @RequirePermissions("document.read")
  @Get("calendar")
  calendar(@Query() q: CalendarDto) {
    return this.compliance.calendar(q);
  }

  @RequirePermissions("document.read")
  @Get("settings")
  settings(@CurrentAuth() auth: AuthContext) {
    return this.compliance.settings(auth);
  }

  @RequirePermissions("tenant.settings.update")
  @Put("settings")
  updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: ComplianceSettingsDto) {
    return this.compliance.updateSettings(auth, body);
  }
}
