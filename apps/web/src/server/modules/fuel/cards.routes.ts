import "server-only";
import { cardAssignRequest, cardInput, cardListQuery, cardUpdate, statementLineQuery, statementRequest } from "@vms/contracts";
import { route } from "@/server/core/router";
import { cardsService } from "./cards.service";

// Cards need no new permission: reading uses fuel.read; changing a card and entering statement lines
// use fuel.approve (the approver of fuel records; drivers hold fuel.create, not this). Toll lines also
// need finance.create (checked in the service), listing toll lines needs finance.read.

route({ method: "GET", path: "/cards", access: { permissions: ["fuel.read"] }, query: cardListQuery, handler: ({ query }) => cardsService.list(query) });

route({ method: "GET", path: "/cards/:id", access: { permissions: ["fuel.read"] }, uuidParams: ["id"], handler: ({ params }) => cardsService.get(params.id!) });

route({ method: "POST", path: "/cards", access: { permissions: ["fuel.approve"] }, body: cardInput, handler: ({ auth, body }) => cardsService.create(auth!, body) });

route({ method: "PATCH", path: "/cards/:id", access: { permissions: ["fuel.approve"] }, uuidParams: ["id"], body: cardUpdate, handler: ({ auth, params, body }) => cardsService.update(auth!, params.id!, body) });

route({
  method: "POST",
  path: "/cards/:id/assign",
  access: { permissions: ["fuel.approve"] },
  status: 200,
  uuidParams: ["id"],
  body: cardAssignRequest,
  handler: ({ auth, params, body }) => cardsService.assign(auth!, params.id!, body),
});

/** Manual entry of a bunk or FASTag statement: each line is saved on its own and reported. */
route({ method: "POST", path: "/card-statements", access: { permissions: ["fuel.approve"] }, status: 200, body: statementRequest, handler: ({ auth, body }) => cardsService.enterStatement(auth!, body.lines) });

route({ method: "GET", path: "/card-statement-lines", access: { permissions: ["fuel.read"] }, query: statementLineQuery, handler: ({ auth, query }) => cardsService.listLines(auth!, query) });
