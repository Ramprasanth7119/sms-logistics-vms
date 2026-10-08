import "server-only";
import { advanceInput, advanceLimitsInput, advanceListQuery, driverBankInput, driverMonthQuery, payAdvanceRequest, rejectAdvanceRequest } from "@vms/contracts";
import { z } from "zod";
import { route } from "../../core/router";
import { advancesService } from "./advances.service";
import { driverMonthStatement, driverMonthSummary, driverMonthWorkbook } from "./month-end.service";

// Driver advances. Requesting needs advance.request (operations), paying/rejecting advance.pay (accounts).

const versioned = z.object({ version: z.number().int().min(1) });
const monthQuery = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() });

route({ method: "GET", path: "/advances", access: { permissions: ["advance.read"] }, query: advanceListQuery, handler: ({ auth, query }) => advancesService.list(auth!, query) });

route({ method: "GET", path: "/advances/summary", access: { permissions: ["advance.read"] }, handler: () => advancesService.summary() });

route({ method: "GET", path: "/advances/limits", access: { permissions: ["advance.read"] }, handler: () => advancesService.limits() });

route({
  method: "PUT",
  path: "/advances/limits",
  access: { permissions: ["advance.read", "tenant.settings.update"] },
  body: advanceLimitsInput,
  handler: ({ auth, body }) => advancesService.setLimits(auth!, body.limits),
});

route({ method: "GET", path: "/advances/:id", access: { permissions: ["advance.read"] }, uuidParams: ["id"], handler: ({ auth, params }) => advancesService.get(auth!, params.id!) });

route({ method: "POST", path: "/advances", access: { permissions: ["advance.request"] }, body: advanceInput, handler: ({ auth, body }) => advancesService.create(auth!, body) });

route({
  method: "POST",
  path: "/advances/:id/pay",
  access: { permissions: ["advance.pay"] },
  uuidParams: ["id"],
  status: 200,
  body: payAdvanceRequest.extend(versioned.shape),
  handler: ({ auth, params, body }) => advancesService.pay(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/advances/:id/reject",
  access: { permissions: ["advance.pay"] },
  uuidParams: ["id"],
  status: 200,
  body: rejectAdvanceRequest.extend(versioned.shape),
  handler: ({ auth, params, body }) => advancesService.reject(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/advances/:id/cancel",
  access: { permissions: ["advance.request"] },
  uuidParams: ["id"],
  status: 200,
  body: versioned,
  handler: ({ auth, params, body }) => advancesService.cancel(auth!, params.id!, body.version),
});

route({
  method: "GET",
  path: "/drivers/:id/advances",
  access: { permissions: ["advance.read"] },
  uuidParams: ["id"],
  query: monthQuery,
  handler: ({ auth, params, query }) => advancesService.statement(auth!, params.id!, query.month ?? new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7)),
});

route({
  method: "GET",
  path: "/drivers/:id/bank",
  access: { permissions: ["advance.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => advancesService.getBank(auth!, params.id!),
});

route({
  method: "PUT",
  path: "/drivers/:id/bank",
  access: { permissions: ["advance.read"] },
  uuidParams: ["id"],
  body: driverBankInput,
  handler: ({ auth, params, body }) => advancesService.setBank(auth!, params.id!, body),
});

// ── Driver month-end ──
const thisMonth = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7);

route({
  method: "GET",
  path: "/drivers/month-end",
  access: { permissions: ["advance.read", "driver.read"] },
  query: driverMonthQuery,
  handler: ({ query }) => driverMonthSummary(query.month ?? thisMonth(), query.vendorId),
});

route({
  method: "GET",
  path: "/drivers/month-end/export",
  access: { permissions: ["advance.read", "driver.read"] },
  query: driverMonthQuery,
  handler: async ({ auth, query }) => {
    const file = await driverMonthWorkbook(auth!, query.month ?? thisMonth(), query.vendorId);
    return new Response(new Uint8Array(file.buffer), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${file.name}"`,
      },
    });
  },
});

route({
  method: "GET",
  path: "/drivers/:id/statement",
  access: { permissions: ["advance.read", "driver.read"] },
  uuidParams: ["id"],
  query: driverMonthQuery,
  handler: ({ auth, params, query }) => driverMonthStatement(auth!, params.id!, query.month ?? thisMonth()),
});
