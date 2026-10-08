import "server-only";
import { efficiencyQuery, fuelEventQuery, fuelListQuery, fuelTransactionInput, fuelTransactionUpdate, rejectFuelRequest, resolveFuelEventRequest, versioned } from "@vms/contracts";
import { z } from "zod";
import { route } from "@/server/core/router";
import { fuelService } from "./fuel.service";

// Port of apps/api/src/modules/fuel/fuel.controller.ts (@Controller("fuel")).

route({
  method: "GET",
  path: "/fuel/transactions",
  access: { permissions: ["fuel.read"] },
  query: fuelListQuery,
  handler: ({ auth, query }) => fuelService.list(auth!, query),
});

route({
  method: "GET",
  path: "/fuel/transactions/:id",
  access: { permissions: ["fuel.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => fuelService.get(auth!, params.id!),
});

/** Drivers can record fuel for the vehicle they drive (fuel.create without fuel.read). */
route({
  method: "POST",
  path: "/fuel/transactions",
  access: { permissions: ["fuel.create"] },
  body: fuelTransactionInput,
  handler: ({ auth, body }) => fuelService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/fuel/transactions/:id",
  access: { permissions: ["fuel.create"] },
  uuidParams: ["id"],
  body: fuelTransactionUpdate,
  handler: ({ auth, params, body }) => fuelService.update(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/fuel/transactions/:id/approve",
  access: { permissions: ["fuel.approve"] },
  status: 200,
  uuidParams: ["id"],
  body: z.object(versioned),
  handler: ({ auth, params, body }) => fuelService.decide(auth!, params.id!, "approve", body),
});

route({
  method: "POST",
  path: "/fuel/transactions/:id/reject",
  access: { permissions: ["fuel.approve"] },
  status: 200,
  uuidParams: ["id"],
  body: rejectFuelRequest,
  handler: ({ auth, params, body }) => fuelService.decide(auth!, params.id!, "reject", body),
});

route({
  method: "GET",
  path: "/fuel/events",
  access: { permissions: ["fuel.read"] },
  query: fuelEventQuery,
  handler: ({ query }) => fuelService.listEvents(query),
});

route({
  method: "POST",
  path: "/fuel/events/:id/resolve",
  access: { permissions: ["fuel.approve"] },
  status: 200,
  uuidParams: ["id"],
  body: resolveFuelEventRequest,
  handler: ({ auth, params, body }) => fuelService.resolveEvent(auth!, params.id!, body),
});

route({
  method: "GET",
  path: "/fuel/efficiency",
  access: { permissions: ["fuel.read"] },
  query: efficiencyQuery,
  handler: ({ query }) => fuelService.efficiency(query),
});

/** Vehicle summary: last 30 days' efficiency plus recent fills and events. */
route({
  method: "GET",
  path: "/fuel/vehicles/:id",
  access: { permissions: ["fuel.read"] },
  uuidParams: ["id"],
  handler: async ({ auth, params }) => {
    const id = params.id!;
    const to = new Date();
    const from = new Date(to.getTime() - 30 * 86_400_000);
    const efficiency = await fuelService.efficiency({ from: from.toISOString(), to: to.toISOString(), vehicleId: id });
    const transactions = await fuelService.list(auth!, { vehicleId: id, limit: 10 });
    const events = await fuelService.listEvents({ vehicleId: id, limit: 10 });
    return { efficiency: efficiency.totals, transactions: transactions.items, events: events.items };
  },
});
