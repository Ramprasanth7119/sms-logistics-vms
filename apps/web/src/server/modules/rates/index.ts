// Module "rates": the lane rate card and the freight check.
import "server-only";
import { DEFAULT_TIME_ZONE, monthIn } from "@vms/domain";
import { laneRateInput, laneRateListQuery, laneRateLookupQuery, laneRateUpdate, calendarMonth } from "@vms/contracts";
import { z } from "zod";
import { route } from "../../core/router";
import { ratesService } from "./rates.service";

const monthQuery = z.object({ month: calendarMonth.optional() });
const thisMonth = () => monthIn(DEFAULT_TIME_ZONE);

// Reading rates is part of planning a trip (trip.read); changing them needs rate.manage.
route({ method: "GET", path: "/rates", access: { permissions: ["trip.read"] }, denySelf: true, query: laneRateListQuery, handler: ({ query }) => ratesService.list(query) });
route({ method: "GET", path: "/rates/lookup", access: { permissions: ["trip.read"] }, denySelf: true, query: laneRateLookupQuery, handler: ({ query }) => ratesService.lookup(query) });
route({ method: "GET", path: "/rates/check", access: { permissions: ["trip.read"] }, denySelf: true, query: monthQuery, handler: ({ query }) => ratesService.check(query.month ?? thisMonth()) });
route({ method: "POST", path: "/rates", access: { permissions: ["rate.manage"] }, body: laneRateInput, handler: ({ auth, body }) => ratesService.create(auth!, body) });
route({ method: "PATCH", path: "/rates/:id", access: { permissions: ["rate.manage"] }, uuidParams: ["id"], body: laneRateUpdate, handler: ({ auth, params, body }) => ratesService.update(auth!, params.id!, body) });
route({
  method: "DELETE",
  path: "/rates/:id",
  access: { permissions: ["rate.manage"] },
  uuidParams: ["id"],
  status: 204,
  handler: async ({ auth, params }) => {
    await ratesService.remove(auth!, params.id!);
  },
});
