import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  assignDriverRequest,
  branchInput,
  branchUpdate,
  changeLifecycleRequest,
  deviceInput,
  deviceListQuery,
  deviceUpdate,
  documentInput,
  documentListQuery,
  driverInput,
  driverListQuery,
  driverUpdate,
  endAssignmentRequest,
  installDeviceRequest,
  removeDeviceRequest,
  renewDocumentRequest,
  vehicleInput,
  vehicleListQuery,
  vehicleUpdate,
} from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { Authenticated, CurrentAuth, RequirePermissions } from "../auth/decorators";
import { BranchesService } from "../master-data/branches.service";
import { DevicesService } from "./devices.service";
import { DocumentsService } from "./documents.service";
import { DriversService } from "./drivers.service";
import { VehiclesService } from "./vehicles.service";

class VehicleListQueryDto extends createZodDto(vehicleListQuery) {}
class VehicleInputDto extends createZodDto(vehicleInput) {}
class VehicleUpdateDto extends createZodDto(vehicleUpdate) {}
class LifecycleDto extends createZodDto(changeLifecycleRequest) {}
class AssignDriverDto extends createZodDto(assignDriverRequest) {}
class EndAssignmentDto extends createZodDto(endAssignmentRequest) {}
class DriverListQueryDto extends createZodDto(driverListQuery) {}
class DriverInputDto extends createZodDto(driverInput) {}
class DriverUpdateDto extends createZodDto(driverUpdate) {}
class DeviceListQueryDto extends createZodDto(deviceListQuery) {}
class DeviceInputDto extends createZodDto(deviceInput) {}
class DeviceUpdateDto extends createZodDto(deviceUpdate) {}
class InstallDeviceDto extends createZodDto(installDeviceRequest) {}
class RemoveDeviceDto extends createZodDto(removeDeviceRequest) {}
class DocumentListQueryDto extends createZodDto(documentListQuery) {}
class DocumentInputDto extends createZodDto(documentInput) {}
class RenewDocumentDto extends createZodDto(renewDocumentRequest) {}
class DocumentUpdateDto extends createZodDto(
  z.object({
    number: z.string().trim().max(60).nullable().optional(),
    issuedOn: z.iso.date().nullable().optional(),
    expiresOn: z.iso.date().nullable().optional(),
    issuingAuthority: z.string().trim().max(120).nullable().optional(),
    fileId: z.uuid().nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    version: z.number().int().min(1),
  }),
) {}
class BranchInputDto extends createZodDto(branchInput) {}
class BranchUpdateDto extends createZodDto(branchUpdate) {}

const uuid = new ParseUUIDPipe();

@ApiTags("vehicles")
@Controller("vehicles")
export class VehiclesController {
  constructor(private readonly vehicles: VehiclesService) {}

  @RequirePermissions("vehicle.read")
  @Get()
  list(@Query() q: VehicleListQueryDto) {
    return this.vehicles.list(q);
  }

  // Declared before ":id" so "stats" is not parsed as an id.
  @RequirePermissions("vehicle.read")
  @Get("stats")
  stats() {
    return this.vehicles.stats();
  }

  @RequirePermissions("vehicle.read")
  @Get(":id")
  get(@Param("id", uuid) id: string) {
    return this.vehicles.get(id);
  }

  @RequirePermissions("vehicle.create")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: VehicleInputDto) {
    return this.vehicles.create(auth, body);
  }

  @RequirePermissions("vehicle.update")
  @Patch(":id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: VehicleUpdateDto) {
    return this.vehicles.update(auth, id, body);
  }

  @RequirePermissions("vehicle.delete")
  @Post(":id/lifecycle")
  @HttpCode(200)
  lifecycle(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: LifecycleDto) {
    return this.vehicles.changeLifecycle(auth, id, body);
  }

  @RequirePermissions("vehicle.assign")
  @Post(":id/driver")
  @HttpCode(200)
  assign(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: AssignDriverDto) {
    return this.vehicles.assignDriver(auth, id, body);
  }

  @RequirePermissions("vehicle.assign")
  @Post(":id/driver/end")
  @HttpCode(200)
  unassign(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EndAssignmentDto) {
    return this.vehicles.unassignDriver(auth, id, body.reason ?? null);
  }

  @RequirePermissions("vehicle.read")
  @Get(":id/assignments")
  assignments(@Param("id", uuid) id: string) {
    return this.vehicles.assignmentHistory({ vehicleId: id });
  }
}

@ApiTags("drivers")
@Controller("drivers")
export class DriversController {
  constructor(
    private readonly drivers: DriversService,
    private readonly vehicles: VehiclesService,
  ) {}

  @RequirePermissions("driver.read")
  @Get()
  list(@Query() q: DriverListQueryDto) {
    return this.drivers.list(q);
  }

  @RequirePermissions("driver.read")
  @Get("stats")
  stats() {
    return this.drivers.stats();
  }

  @RequirePermissions("driver.read")
  @Get(":id")
  get(@Param("id", uuid) id: string) {
    return this.drivers.get(id);
  }

  @RequirePermissions("driver.create")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: DriverInputDto) {
    return this.drivers.create(auth, body);
  }

  @RequirePermissions("driver.update")
  @Patch(":id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: DriverUpdateDto) {
    return this.drivers.update(auth, id, body);
  }

  @RequirePermissions("driver.read")
  @Get(":id/assignments")
  assignments(@Param("id", uuid) id: string) {
    return this.vehicles.assignmentHistory({ driverId: id });
  }

  @RequirePermissions("driver.update", "user.manage")
  @Post(":id/app-access")
  @HttpCode(200)
  grantAppAccess(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    return this.drivers.grantAppAccess(auth, id);
  }

  @RequirePermissions("driver.update", "user.manage")
  @Delete(":id/app-access")
  revokeAppAccess(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    return this.drivers.revokeAppAccess(auth, id);
  }
}

@ApiTags("devices")
@Controller("devices")
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @RequirePermissions("device.read")
  @Get()
  list(@Query() q: DeviceListQueryDto) {
    return this.devices.list(q);
  }

  @RequirePermissions("device.read")
  @Get(":id")
  get(@Param("id", uuid) id: string) {
    return this.devices.get(id);
  }

  @RequirePermissions("device.manage")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: DeviceInputDto) {
    return this.devices.create(auth, body);
  }

  @RequirePermissions("device.manage")
  @Patch(":id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: DeviceUpdateDto) {
    return this.devices.update(auth, id, body);
  }

  @RequirePermissions("device.manage")
  @Post(":id/install")
  @HttpCode(200)
  install(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: InstallDeviceDto) {
    return this.devices.install(auth, id, body.vehicleId, body.reason ?? null);
  }

  @RequirePermissions("device.manage")
  @Post(":id/remove")
  @HttpCode(200)
  remove(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: RemoveDeviceDto) {
    return this.devices.remove(auth, id, body);
  }
}

@ApiTags("documents")
@Controller()
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @RequirePermissions("document.read")
  @Get("documents")
  list(@CurrentAuth() auth: AuthContext, @Query() q: DocumentListQueryDto) {
    return this.documents.list(auth, q);
  }

  @RequirePermissions("document.read")
  @Get("documents/:id")
  get(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string) {
    return this.documents.get(auth, id);
  }

  @RequirePermissions("document.manage")
  @Post("documents")
  create(@CurrentAuth() auth: AuthContext, @Body() body: DocumentInputDto) {
    return this.documents.create(auth, body);
  }

  @RequirePermissions("document.manage")
  @Patch("documents/:id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: DocumentUpdateDto) {
    return this.documents.update(auth, id, body);
  }

  @RequirePermissions("document.manage")
  @Post("documents/:id/renew")
  renew(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: RenewDocumentDto) {
    return this.documents.renew(auth, id, body);
  }

  @RequirePermissions("document.manage")
  @Delete("documents/:id")
  @HttpCode(204)
  async remove(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string): Promise<void> {
    await this.documents.remove(auth, id);
  }

  @RequirePermissions("document.read")
  @Get("compliance/summary")
  compliance() {
    return this.documents.compliance();
  }
}

@ApiTags("branches")
@Controller("branches")
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Authenticated()
  @Get()
  list() {
    return this.branches.list();
  }

  @RequirePermissions("tenant.settings.update")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: BranchInputDto) {
    return this.branches.create(auth, body);
  }

  @RequirePermissions("tenant.settings.update")
  @Patch(":id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: BranchUpdateDto) {
    return this.branches.update(auth, id, body);
  }
}
