import "server-only";
import { customerInput, customerUpdate, listQuery, SUPPLIER_TYPES, supplierInput, supplierUpdate, vendorInput, vendorUpdate } from "@vms/contracts";
import { z } from "zod";
import { route } from "../../core/router";
import { customersService } from "./customers.service";
import { suppliersService } from "./suppliers.service";
import { vendorsService } from "./vendors.service";

// Port of apps/api/src/modules/master-data/master-data.controller.ts
// (VendorsController, CustomersController, SuppliersController). BranchesController lives in fleet/routes.ts.

const supplierListQuery = listQuery.extend({ type: z.enum(SUPPLIER_TYPES).optional() });

// ── vendors ──

route({ method: "GET", path: "/vendors", access: { permissions: ["vendor.read"] }, query: listQuery, handler: ({ query }) => vendorsService.list(query) });

route({ method: "GET", path: "/vendors/:id", access: { permissions: ["vendor.read"] }, uuidParams: ["id"], handler: ({ params }) => vendorsService.get(params.id!) });

route({
  method: "POST",
  path: "/vendors",
  access: { permissions: ["vendor.create"] },
  body: vendorInput,
  handler: ({ auth, body }) => vendorsService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/vendors/:id",
  access: { permissions: ["vendor.update"] },
  uuidParams: ["id"],
  body: vendorUpdate,
  handler: ({ auth, params, body }) => vendorsService.update(auth!, params.id!, body),
});

// ── customers ──

route({ method: "GET", path: "/customers", access: { permissions: ["customer.read"] }, query: listQuery, handler: ({ query }) => customersService.list(query) });

route({ method: "GET", path: "/customers/:id", access: { permissions: ["customer.read"] }, uuidParams: ["id"], handler: ({ params }) => customersService.get(params.id!) });

route({
  method: "POST",
  path: "/customers",
  access: { permissions: ["customer.manage"] },
  body: customerInput,
  handler: ({ auth, body }) => customersService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/customers/:id",
  access: { permissions: ["customer.manage"] },
  uuidParams: ["id"],
  body: customerUpdate,
  handler: ({ auth, params, body }) => customersService.update(auth!, params.id!, body),
});

// ── suppliers ──

route({ method: "GET", path: "/suppliers", access: { permissions: ["supplier.read"] }, query: supplierListQuery, handler: ({ query }) => suppliersService.list(query) });

route({ method: "GET", path: "/suppliers/:id", access: { permissions: ["supplier.read"] }, uuidParams: ["id"], handler: ({ params }) => suppliersService.get(params.id!) });

route({
  method: "POST",
  path: "/suppliers",
  access: { permissions: ["supplier.manage"] },
  body: supplierInput,
  handler: ({ auth, body }) => suppliersService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/suppliers/:id",
  access: { permissions: ["supplier.manage"] },
  uuidParams: ["id"],
  body: supplierUpdate,
  handler: ({ auth, params, body }) => suppliersService.update(auth!, params.id!, body),
});
