import "server-only";
import { DEFAULT_TIME_ZONE, monthIn } from "@vms/domain";
import {
  advanceInput,
  advanceLimitsInput,
  advanceListQuery,
  advanceQueryInput,
  decideSettlementRequest,
  driverBankInput,
  driverMonthQuery,
  payAdvanceRequest,
  rejectAdvanceRequest,
  resolveQueryInput,
  settlementInput,
  calendarMonth,
} from "@vms/contracts";
import { z } from "zod";
import { Errors } from "../../core/errors";
import { route } from "../../core/router";
import { advancesService } from "./advances.service";
import { driverMonthStatement, driverMonthSummary, driverMonthWorkbook } from "./month-end.service";
import { HEAVY_THROTTLE } from "../../core/rate-limit";

// Driver advances. Requesting needs advance.request (operations), paying/rejecting, approving
// settlements and recording recoveries advance.pay (accounts). /account/* is the payee's own view
// (advance.own, drivers): always limited to the advances paid to the signed-in driver.

const versioned = z.object({ version: z.number().int().min(1) });
const monthQuery = z.object({ month: calendarMonth.optional() });

route({ method: "GET", path: "/advances", access: { permissions: ["advance.read"] }, query: advanceListQuery, handler: ({ auth, query }) => advancesService.list(auth!, query) });

route({ method: "GET", path: "/advances/recoverable", access: { permissions: ["advance.read"] }, denySelf: true, handler: () => advancesService.recoverable() });

route({ method: "GET", path: "/advances/summary", access: { permissions: ["advance.read"] }, handler: () => advancesService.summary() });

// The limits alone: the same data as /advances/settings (its `limits`), kept for one release.
route({ method: "GET", path: "/advances/limits", access: { permissions: ["advance.read"] }, deprecated: { successor: "/advances/settings" }, handler: () => advancesService.limits() });

route({
  method: "PUT",
  path: "/advances/limits",
  access: { permissions: ["advance.read", "tenant.settings.update"] },
  deprecated: { successor: "/advances/settings" },
  body: advanceLimitsInput,
  handler: async ({ auth, body }) => (await advancesService.setSettings(auth!, body)).limits,
});

route({ method: "GET", path: "/advances/settings", access: { permissions: ["advance.read"] }, handler: () => advancesService.settings() });

route({
  method: "PUT",
  path: "/advances/settings",
  access: { permissions: ["advance.read", "tenant.settings.update"] },
  body: advanceLimitsInput,
  handler: ({ auth, body }) => advancesService.setSettings(auth!, body),
});

route({ method: "GET", path: "/advances/:id", access: { permissions: ["advance.read"] }, uuidParams: ["id"], handler: ({ auth, params }) => advancesService.get(auth!, params.id!) });

route({
  method: "GET",
  path: "/advances/:id/detail",
  access: { permissions: ["advance.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => advancesService.detail(auth!, params.id!),
});

route({ method: "POST", path: "/advances", access: { permissions: ["advance.request"] }, body: advanceInput, handler: ({ auth, body }) => advancesService.create(auth!, body) });

// Settlement (spent on …) by operations or accounts; recoveries by accounts only (checked in the service).
route({
  method: "POST",
  path: "/advances/:id/settlements",
  access: { permissions: ["advance.read"] },
  uuidParams: ["id"],
  body: settlementInput,
  handler: ({ auth, params, body }) => advancesService.addSettlement(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/advances/settlements/:id/approve",
  access: { permissions: ["advance.pay"] },
  uuidParams: ["id"],
  status: 200,
  body: decideSettlementRequest,
  handler: ({ auth, params, body }) => advancesService.decideSettlement(auth!, params.id!, true, body),
});

route({
  method: "POST",
  path: "/advances/settlements/:id/reject",
  access: { permissions: ["advance.pay"] },
  uuidParams: ["id"],
  status: 200,
  body: decideSettlementRequest,
  handler: ({ auth, params, body }) => advancesService.decideSettlement(auth!, params.id!, false, body),
});

route({
  method: "POST",
  path: "/advances/:id/query/resolve",
  access: { permissions: ["advance.read"] },
  uuidParams: ["id"],
  status: 200,
  body: resolveQueryInput,
  handler: ({ auth, params, body }) => advancesService.resolveQuery(auth!, params.id!, body),
});

// What the driver sees in their account (office preview of the payee's view).
route({
  method: "GET",
  path: "/drivers/:id/account",
  access: { permissions: ["advance.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => advancesService.account(auth!, params.id!),
});

// ── The payee's own account (drivers) ──
const ownList = advanceListQuery.pick({ cursor: true, limit: true, status: true, search: true, balance: true });

route({
  method: "GET",
  path: "/account/advances",
  access: { permissions: ["advance.own"] },
  handler: async ({ auth }) => advancesService.account(auth!, (await advancesService.selfDriver(auth!)).driverId),
});

route({
  method: "GET",
  path: "/account/advances/list",
  access: { permissions: ["advance.own"] },
  query: ownList,
  handler: async ({ auth, query }) => advancesService.list(auth!, { ...query, driverId: (await advancesService.selfDriver(auth!)).driverId }),
});

route({
  method: "GET",
  path: "/account/advances/:id",
  access: { permissions: ["advance.own"] },
  uuidParams: ["id"],
  handler: async ({ auth, params }) => advancesService.detail(auth!, params.id!, await advancesService.selfDriver(auth!)),
});

route({
  method: "POST",
  path: "/account/advances/:id/acknowledge",
  access: { permissions: ["advance.own"] },
  uuidParams: ["id"],
  status: 200,
  handler: async ({ auth, params }) => advancesService.acknowledge(auth!, params.id!, await advancesService.selfDriver(auth!)),
});

route({
  method: "POST",
  path: "/account/advances/:id/query",
  access: { permissions: ["advance.own"] },
  uuidParams: ["id"],
  status: 200,
  body: advanceQueryInput,
  handler: async ({ auth, params, body }) => advancesService.raiseQuery(auth!, params.id!, body.text, await advancesService.selfDriver(auth!)),
});

route({
  method: "POST",
  path: "/account/advances/:id/settlements",
  access: { permissions: ["advance.own"] },
  uuidParams: ["id"],
  body: settlementInput,
  handler: async ({ auth, params, body }) => {
    if (body.kind !== "expense") throw Errors.forbidden("Only accounts record money coming back.");
    return advancesService.addSettlement(auth!, params.id!, body, await advancesService.selfDriver(auth!));
  },
});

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
  handler: ({ auth, params, query }) => advancesService.statement(auth!, params.id!, query.month ?? monthIn(DEFAULT_TIME_ZONE)),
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
const thisMonth = () => monthIn(DEFAULT_TIME_ZONE);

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
  throttle: HEAVY_THROTTLE,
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

/** Finance settles the trip's advances in one step (approves every settlement waiting on the trip). */
route({
  method: "POST",
  path: "/trips/:id/settle-advances",
  access: { permissions: ["advance.pay"] },
  uuidParams: ["id"],
  status: 200,
  handler: ({ auth, params }) => advancesService.settleTrip(auth!, params.id!),
});
