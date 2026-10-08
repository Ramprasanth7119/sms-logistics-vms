// Module "rates": the lane rate card and the freight check.
import "server-only";
import { laneRateInput, laneRateListQuery, laneRateLookupQuery, laneRateUpdate } from "@vms/contracts";
import { z } from "zod";
import { route } from "../../core/router";
import { ratesService } from "./rates.service";

const monthQuery = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() });
const thisMonth = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7);

// Reading rates is part of planning a trip (trip.read); changing them needs rate.manage.
route({ method: "GET", path: "/rates", access: { permissions: ["trip.read"] }, query: laneRateListQuery, handler: ({ query }) => ratesService.list(query) });
route({ method: "GET", path: "/rates/lookup", access: { permissions: ["trip.read"] }, query: laneRateLookupQuery, handler: ({ query }) => ratesService.lookup(query) });
route({ method: "GET", path: "/rates/check", access: { permissions: ["trip.read"] }, query: monthQuery, handler: ({ query }) => ratesService.check(query.month ?? thisMonth()) });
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
