import type { Method } from "@/server/core/router";

/**
 * The only routes a Trip Desk login (scope "desk") may call besides /auth/*. Anything else is refused
 * by the guard before its own permission check, so a new route is closed to the desk by default.
 */
const DESK_ROUTES = new Set<string>([
  "GET /trips",
  "GET /trips/places",
  "GET /trips/stats",
  "GET /trips/:id",
  "POST /trips",
  "PATCH /trips/:id",
  "POST /trips/:id/assign",
  "POST /trips/:id/schedule",
  "POST /trips/:id/unassign",
  "POST /trips/:id/dispatch",
  "POST /trips/:id/start",
  "POST /trips/:id/arrive",
  "POST /trips/:id/complete",
  "POST /trips/:id/stops/:stopId",
  "POST /files/uploads",
  "POST /files/:id/complete",
  "GET /files",
  "GET /files/:id/download-url",
  "GET /desk/vehicles",
  "GET /desk/trips/export",
  // Excel import wizard (bookings, own clients; the import service enforces the limits). No undo and no one-step upload.
  "POST /imports/inspect",
  "POST /imports/run",
  "POST /imports/report",
  "GET /imports",
  "GET /imports/:id",
]);

export function deskMayCall(method: Method, path: string): boolean {
  return DESK_ROUTES.has(`${method} ${path}`);
}
