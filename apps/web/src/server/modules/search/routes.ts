import "server-only";
import { normalizeRegistration } from "@vms/domain";
import type { Permission } from "@vms/permissions";
import { z } from "zod";
import { col } from "../../core/mongo";
import { likeRegex } from "../../core/query";
import { route } from "../../core/router";
import { tripsService } from "../trips/trips.service";

// Port of apps/api/src/modules/search/search.controller.ts.

export interface SearchResult {
  type: "vehicle" | "driver" | "trip" | "vendor" | "customer";
  id: string;
  title: string;
  subtitle: string | null;
}

const PER_TYPE = 5;
const searchQuery = z.object({ q: z.string().trim().min(2).max(60) });

/**
 * Quick search for the top bar: vehicles, drivers, trips (code or LR), vendors, customers. Only
 * searches what the caller may read; col() limits rows to their scope. The kinds are queried in
 * parallel (each is one indexed query).
 */
route<unknown, z.infer<typeof searchQuery>>({
  method: "GET",
  path: "/search",
  access: "authenticated",
  query: searchQuery,
  handler: async ({ auth, query: { q } }): Promise<SearchResult[]> => {
    const term = likeRegex(q);
    const can = (p: Permission) => auth!.permissions.has(p);
    const none = Promise.resolve([] as SearchResult[]);
    const groups = await Promise.all([
      can("vehicle.read")
        ? col("vehicles")
            .find(
              { deletedAt: null, $or: [{ registrationNumber: likeRegex(normalizeRegistration(q)) }, { model: term }] },
              { sort: { registrationNumber: 1 }, limit: PER_TYPE, projection: { registrationNumber: 1, make: 1, model: 1 } },
            )
            .toArray()
            .then((rows) => rows.map((r) => ({ type: "vehicle" as const, id: String(r._id), title: r.registrationNumber, subtitle: [r.make, r.model].filter(Boolean).join(" ") || null })))
        : none,
      can("driver.read")
        ? col("drivers")
            .find({ deletedAt: null, $or: [{ name: term }, { code: term }, { phone: term }] }, { sort: { name: 1 }, limit: PER_TYPE, projection: { name: 1, code: 1, phone: 1 } })
            .toArray()
            .then((rows) => rows.map((r) => ({ type: "driver" as const, id: String(r._id), title: r.name, subtitle: `${r.code} · ${r.phone}` })))
        : none,
      can("trip.read")
        ? (auth!.scope === "self" ? tripsService.selfFilter(auth!) : Promise.resolve({}))
            .then((mine) => col("trips").find({ $and: [{ deletedAt: null, $or: [{ code: term }, { lrNumber: term }] }, mine] }, { sort: { _id: -1 }, limit: PER_TYPE, projection: { code: 1, lrNumber: 1, status: 1 } })
            .toArray()
            .then((rows) => rows.map((r) => ({ type: "trip" as const, id: String(r._id), title: r.code, subtitle: [r.lrNumber && `LR ${r.lrNumber}`, String(r.status).replace(/_/g, " ")].filter(Boolean).join(" · ") }))),
            )
        : none,
      can("vendor.read")
        ? col("vendors")
            .find({ deletedAt: null, $or: [{ name: term }, { code: term }] }, { limit: PER_TYPE, projection: { name: 1, code: 1 } })
            .toArray()
            .then((rows) => rows.map((r) => ({ type: "vendor" as const, id: String(r._id), title: r.name, subtitle: r.code })))
        : none,
      can("customer.read")
        ? col("customers")
            .find({ deletedAt: null, $or: [{ name: term }, { code: term }] }, { limit: PER_TYPE, projection: { name: 1, code: 1 } })
            .toArray()
            .then((rows) => rows.map((r) => ({ type: "customer" as const, id: String(r._id), title: r.name, subtitle: r.code })))
        : none,
    ]);
    return groups.flat() as SearchResult[];
  },
});
