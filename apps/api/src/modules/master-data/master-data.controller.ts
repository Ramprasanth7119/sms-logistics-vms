import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  customerInput,
  customerUpdate,
  listQuery,
  SUPPLIER_TYPES,
  supplierInput,
  supplierUpdate,
  vendorInput,
  vendorUpdate,
} from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { CustomersService } from "./customers.service";
import { SuppliersService } from "./suppliers.service";
import { VendorsService } from "./vendors.service";

class ListQueryDto extends createZodDto(listQuery) {}
class SupplierListQueryDto extends createZodDto(listQuery.extend({ type: z.enum(SUPPLIER_TYPES).optional() })) {}
class VendorInputDto extends createZodDto(vendorInput) {}
class VendorUpdateDto extends createZodDto(vendorUpdate) {}
class CustomerInputDto extends createZodDto(customerInput) {}
class CustomerUpdateDto extends createZodDto(customerUpdate) {}
class SupplierInputDto extends createZodDto(supplierInput) {}
class SupplierUpdateDto extends createZodDto(supplierUpdate) {}

const uuid = new ParseUUIDPipe();

@ApiTags("vendors")
@Controller("vendors")
export class VendorsController {
  constructor(private readonly vendors: VendorsService) {}

  @RequirePermissions("vendor.read")
  @Get()
  list(@Query() q: ListQueryDto) {
    return this.vendors.list(q);
  }

  @RequirePermissions("vendor.read")
  @Get(":id")
  get(@Param("id", uuid) id: string) {
    return this.vendors.get(id);
  }

  @RequirePermissions("vendor.create")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: VendorInputDto) {
    return this.vendors.create(auth, body);
  }

  @RequirePermissions("vendor.update")
  @Patch(":id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: VendorUpdateDto) {
    return this.vendors.update(auth, id, body);
  }
}

@ApiTags("customers")
@Controller("customers")
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @RequirePermissions("customer.read")
  @Get()
  list(@Query() q: ListQueryDto) {
    return this.customers.list(q);
  }

  @RequirePermissions("customer.read")
  @Get(":id")
  get(@Param("id", uuid) id: string) {
    return this.customers.get(id);
  }

  @RequirePermissions("customer.manage")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: CustomerInputDto) {
    return this.customers.create(auth, body);
  }

  @RequirePermissions("customer.manage")
  @Patch(":id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: CustomerUpdateDto) {
    return this.customers.update(auth, id, body);
  }
}

@ApiTags("suppliers")
@Controller("suppliers")
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @RequirePermissions("supplier.read")
  @Get()
  list(@Query() q: SupplierListQueryDto) {
    return this.suppliers.list(q);
  }

  @RequirePermissions("supplier.read")
  @Get(":id")
  get(@Param("id", uuid) id: string) {
    return this.suppliers.get(id);
  }

  @RequirePermissions("supplier.manage")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: SupplierInputDto) {
    return this.suppliers.create(auth, body);
  }

  @RequirePermissions("supplier.manage")
  @Patch(":id")
  update(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: SupplierUpdateDto) {
    return this.suppliers.update(auth, id, body);
  }
}
