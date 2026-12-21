import "server-only";
import {
  assignTripRequest,
  cursorPageQuery,
  laneCostsQuery,
  paymentQuestionInput,
  paymentQuestionReply,
  paymentQuestionsQuery,
  stopActionRequest,
  swapVehicleRequest,
  type TripActionName,
  trackQuery,
  tripActionRequest,
  tripBillingUpdate,
  tripInput,
  tripListQuery,
  tripPaymentsQuery,
  tripUpdate,
} from "@vms/contracts";
import { route } from "@/server/core/router";
import { laneCosts } from "./lane-costs";
import { paymentQuestionsService } from "./payment-questions.service";
import { tripPlaces } from "./places";
import { tripBillingService } from "./trip-billing";
import { tripsService } from "./trips.service";

// Port of apps/api/src/modules/trips/trips.controller.ts.

route({
  method: "GET",
  path: "/trips",
  access: { permissions: ["trip.read"] },
  query: tripListQuery,
  handler: ({ auth, query }) => tripsService.list(auth!, query),
});

// Pickup and drop places already in use (sheets, earlier trips, sites, geofences) for the trip form.
route({
  method: "GET",
  path: "/trips/places",
  access: { permissions: ["trip.read"] },
  denySelf: true,
  handler: () => tripPlaces(),
});

// What a trip on a lane usually costs (trip advance, loading, unloading, commission, freight).
route({
  method: "GET",
  path: "/trips/lane-costs",
  access: { permissions: ["trip.read"] },
  denySelf: true,
  query: laneCostsQuery,
  handler: ({ query }) => laneCosts(query),
});

route({
  method: "GET",
  path: "/trips/stats",
  access: { permissions: ["trip.read"] },
  handler: ({ auth }) => tripsService.stats(auth!),
});

/** Completed trips and their freight by payment status (Unbilled / Billed / Overdue / Paid). */
route({
  method: "GET",
  path: "/trips/payments",
  access: { permissions: ["finance.read"] },
  denySelf: true,
  query: tripPaymentsQuery,
  handler: ({ query }) => tripBillingService.summary(query),
});

route({
  method: "GET",
  path: "/trips/:id",
  access: { permissions: ["trip.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => tripsService.get(auth!, params.id!),
});

route({
  method: "GET",
  path: "/trips/:id/track",
  access: { permissions: ["trip.read"] },
  uuidParams: ["id"],
  query: trackQuery.pick({ maxPoints: true }),
  handler: ({ auth, params, query }) => tripsService.track(auth!, params.id!, query.maxPoints),
});

route({
  method: "GET",
  path: "/vehicles/:id/trips",
  access: { permissions: ["trip.read"] },
  uuidParams: ["id"],
  query: cursorPageQuery,
  handler: ({ auth, params, query }) => tripsService.list(auth!, { ...query, view: "all", vehicleId: params.id! }),
});

route({
  method: "POST",
  path: "/trips",
  access: { permissions: ["trip.create"] },
  body: tripInput,
  handler: ({ auth, body }) => tripsService.create(auth!, body),
});

route({
  method: "PATCH",
  path: "/trips/:id",
  access: { permissions: ["trip.update"] },
  uuidParams: ["id"],
  body: tripUpdate,
  handler: ({ auth, params, body }) => tripsService.update(auth!, params.id!, body),
});

route({
  method: "POST",
  path: "/trips/:id/assign",
  access: { permissions: ["trip.assign"] },
  uuidParams: ["id"],
  status: 200,
  body: assignTripRequest,
  handler: ({ auth, params, body }) => tripsService.assign(auth!, params.id!, body),
});

const tripActionBody = tripActionRequest.omit({ action: true });

/** Lifecycle action routes: POST /trips/:id/<action>, each with its own permission. */
const ACTIONS: [TripActionName, "trip.update" | "trip.assign" | "trip.start" | "trip.complete" | "trip.cancel"][] = [
  ["schedule", "trip.update"],
  ["unassign", "trip.assign"],
  ["dispatch", "trip.assign"],
  ["start", "trip.start"],
  ["arrive", "trip.complete"],
  ["complete", "trip.complete"],
  ["cancel", "trip.cancel"],
  ["abort", "trip.cancel"],
  ["hold", "trip.cancel"],
  ["resume", "trip.cancel"],
];

for (const [action, permission] of ACTIONS) {
  route({
    method: "POST",
    path: `/trips/:id/${action}`,
    access: { permissions: [permission] },
    uuidParams: ["id"],
    status: 200,
    body: tripActionBody,
    handler: ({ auth, params, body }) => tripsService.act(auth!, params.id!, action, body),
  });
}

route({
  method: "POST",
  path: "/trips/:id/swap-vehicle",
  access: { permissions: ["trip.swap_vehicle"] },
  uuidParams: ["id"],
  status: 200,
  body: swapVehicleRequest,
  handler: ({ auth, params, body }) => tripsService.swapVehicle(auth!, params.id!, body),
});

/** Arrival / departure at a stop. Needs trip.start or trip.complete (checked by the service). */
route({
  method: "POST",
  path: "/trips/:id/stops/:stopId",
  access: { permissions: ["trip.read"] },
  uuidParams: ["id", "stopId"],
  status: 200,
  body: stopActionRequest,
  handler: ({ auth, params, body }) => tripsService.stopAction(auth!, params.id!, params.stopId!, body),
});

/** Finance sets a trip's payment status: Unbilled (with a reason), Billed (bill date, invoice no., credit days) or Paid. */
route({
  method: "PUT",
  path: "/trips/:id/billing",
  access: { permissions: ["invoice.manage"] },
  uuidParams: ["id"],
  status: 200,
  body: tripBillingUpdate,
  handler: ({ auth, params, body }) => tripBillingService.update(auth!, params.id!, body),
});

// ── Payment questions: the office asks finance why trips are not paid yet; finance replies once ──
// The service also refuses truck-owner logins, which hold finance.read for their own trucks.

route({
  method: "POST",
  path: "/payment-questions",
  access: { permissions: ["finance.read"] },
  body: paymentQuestionInput,
  handler: ({ auth, body }) => paymentQuestionsService.ask(auth!, body),
});

route({
  method: "GET",
  path: "/payment-questions",
  access: { permissions: ["finance.read"] },
  query: paymentQuestionsQuery,
  handler: ({ auth, query }) => paymentQuestionsService.list(auth!, query),
});

route({
  method: "GET",
  path: "/payment-questions/:id",
  access: { permissions: ["finance.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => paymentQuestionsService.get(auth!, params.id!),
});

route({
  method: "POST",
  path: "/payment-questions/:id/reply",
  access: { permissions: ["invoice.manage"] },
  uuidParams: ["id"],
  status: 200,
  body: paymentQuestionReply,
  handler: ({ auth, params, body }) => paymentQuestionsService.reply(auth!, params.id!, body.reply),
});
