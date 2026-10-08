import "server-only";
import type { GeofenceEventItem, GeofenceInput, GeofenceItem, GeofenceUpdate, Page } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col, type Doc, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, changes, found, likeRegex } from "@/server/core/query";
import { assertBranchUsable } from "@/server/modules/fleet/vehicles.service";
import { areaGeometry, isValidRing, type Ring, ringAreaM2 } from "./geometry";

// Port of apps/api/src/modules/tracking/geofences.service.ts. The PostGIS `area` geography is
// stored as a GeoJSON polygon; validity and area checks run in code (./geometry).

type Row = Doc;

function centroid(ring: Ring): { lat: number; lng: number } {
  const pts = ring.slice(0, ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? -1 : undefined);
  return { lng: pts.reduce((s, p) => s + p[0], 0) / pts.length, lat: pts.reduce((s, p) => s + p[1], 0) / pts.length };
}

/** Geometry for a circle (buffer around the centre) or a polygon; rejects self-intersecting polygons. */
function area(g: { shape: string; center?: { lat: number; lng: number }; radiusM?: number | null; polygon?: Ring | null }) {
  if (g.shape === "circle") return areaGeometry(g);
  if (!isValidRing(g.polygon!)) throw Errors.validation([{ path: "polygon", message: "The polygon's edges cross. Redraw it." }]);
  if (ringAreaM2(g.polygon!) > 5_000_000_000) throw Errors.validation([{ path: "polygon", message: "The area is too large (max 5,000 km²)" }]);
  return areaGeometry(g);
}

/**
 * The old geofences_update policy: tenant-wide geofences (no vendor) can be changed only by
 * tenant-scope users; for anyone else the UPDATE matched no row.
 */
function updatable(actor: AuthContext): Filter<Doc> {
  return actor.scope === "tenant" ? {} : { vendorId: { $ne: null } };
}

export class GeofencesService {
  list(query: { kind?: string; status?: string; search?: string; cursor?: string; limit: number }): Promise<Page<GeofenceItem>> {
    return tx(async () => {
      const filter: Filter<Doc> = { deletedAt: null };
      if (query.kind) filter.kind = query.kind;
      if (query.status) filter.status = query.status;
      if (query.search || query.cursor) {
        filter.name = { ...(query.search ? { $regex: likeRegex(query.search) } : {}), ...(query.cursor ? { $gt: query.cursor } : {}) };
      }
      const rows = await col("geofences")
        .find(filter, { sort: { name: 1 }, limit: query.limit + 1, collation: { locale: "en" } })
        .toArray();
      const page = rows.slice(0, query.limit);
      return { items: await this.enrich(page), nextCursor: rows.length > query.limit ? String(page[page.length - 1]!.name) : null };
    });
  }

  get(id: string): Promise<GeofenceItem> {
    return tx(async () => (await this.enrich([await this.find(id)]))[0]!);
  }

  async create(actor: AuthContext, input: GeofenceInput): Promise<GeofenceItem> {
    const id = uuidv7();
    await tx(async () => {
      const vendorId = await this.vendorFor(actor, input.vendorId ?? null);
      if (input.branchId) await assertBranchUsable(input.branchId);
      const center = input.shape === "circle" ? input.center! : centroid(input.polygon as Ring);
      await col("geofences").insertOne({
        id,
        tenantId: actor.tenantId!,
        vendorId,
        name: input.name,
        kind: input.kind,
        shape: input.shape,
        centerLat: center.lat,
        centerLng: center.lng,
        radiusM: input.shape === "circle" ? input.radiusM! : null,
        polygon: input.shape === "polygon" ? input.polygon : null,
        area: area(input as never),
        customerSiteId: input.customerSiteId ?? null,
        branchId: input.branchId ?? null,
        dwellMinutes: input.dwellMinutes ?? null,
        restricted: input.restricted ?? input.kind === "restricted",
        status: input.status ?? "active",
        notes: input.notes ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await auditService.record({ action: "geofence.created", entityType: "geofence", entityId: id, after: { name: input.name, kind: input.kind, shape: input.shape } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: GeofenceUpdate): Promise<GeofenceItem> {
    await tx(async () => {
      const current = await this.find(id);
      assertVersion(current as unknown as { version: number }, input.version);
      const shape = input.shape ?? current.shape;
      const geometryChanged = input.shape !== undefined || input.center !== undefined || input.radiusM !== undefined || input.polygon !== undefined;
      const patch: Record<string, unknown> = {};
      if (input.vendorId !== undefined) patch.vendorId = await this.vendorFor(actor, input.vendorId);
      if (input.branchId) await assertBranchUsable(input.branchId);
      for (const k of ["name", "kind", "customerSiteId", "branchId", "dwellMinutes", "restricted", "status", "notes"] as const) {
        if (input[k] !== undefined) patch[k] = input[k];
      }
      if (geometryChanged) {
        const g = {
          shape,
          center: input.center ?? { lat: current.centerLat as number, lng: current.centerLng as number },
          radiusM: input.radiusM !== undefined ? input.radiusM : (current.radiusM as number | null),
          polygon: (input.polygon !== undefined ? input.polygon : current.polygon) as Ring | null,
        };
        if (shape === "circle" && !g.radiusM) throw Errors.validation([{ path: "radiusM", message: "A circle needs a radius" }]);
        if (shape === "polygon" && !g.polygon) throw Errors.validation([{ path: "polygon", message: "Draw the polygon" }]);
        const center = shape === "circle" ? g.center : centroid(g.polygon!);
        Object.assign(patch, {
          shape,
          centerLat: center.lat,
          centerLng: center.lng,
          radiusM: shape === "circle" ? g.radiusM : null,
          polygon: shape === "polygon" ? g.polygon : null,
          area: area(g),
        });
      }
      await col("geofences").updateOne({ _id: id, ...updatable(actor) }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      const { area: _area, ...auditable } = patch;
      await auditService.record({ action: "geofence.updated", entityType: "geofence", entityId: id, ...changes(current as Record<string, unknown>, auditable) });
    });
    return this.get(id);
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    await tx(async () => {
      const current = await this.find(id);
      await col("geofences").updateOne(
        { _id: id, ...updatable(actor) },
        { $set: { deletedAt: new Date(), status: "inactive", updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await auditService.record({ action: "geofence.deleted", entityType: "geofence", entityId: id, before: { name: current.name } });
    });
  }

  events(query: { geofenceId?: string; vehicleId?: string; tripId?: string; type?: string; cursor?: string; limit: number }): Promise<Page<GeofenceEventItem>> {
    return tx(async () => {
      const filter: Filter<Doc> = {};
      if (query.geofenceId) filter.geofenceId = query.geofenceId;
      if (query.vehicleId) filter.vehicleId = query.vehicleId;
      if (query.tripId) filter.tripId = query.tripId;
      if (query.type) filter.type = query.type;
      if (query.cursor) {
        const [at, id] = query.cursor.split("|");
        filter.$or = [{ at: { $lt: new Date(at!) } }, { at: new Date(at!), _id: { $lt: id! } }];
      }
      // Inner joins with geofences and vehicles: fetch a page, then drop events whose geofence or
      // vehicle the caller cannot see, topping up until the page is full.
      const out: { e: Doc; name: string; kind: string; reg: string }[] = [];
      let lastRaw: Doc | undefined;
      let exhausted = false;
      while (out.length < query.limit + 1 && !exhausted) {
        const pageFilter: Filter<Doc> = lastRaw
          ? { $and: [filter, { $or: [{ at: { $lt: lastRaw.at } }, { at: lastRaw.at, _id: { $lt: lastRaw._id } }] }] }
          : filter;
        const want = query.limit + 1 - out.length;
        const batch = await col("geofence_events").find(pageFilter, { sort: { at: -1, _id: -1 }, limit: want }).toArray();
        if (batch.length < want) exhausted = true;
        if (!batch.length) break;
        lastRaw = batch[batch.length - 1];
        const fences = await col("geofences")
          .find({ _id: { $in: [...new Set(batch.map((e) => String(e.geofenceId)))] } }, { projection: { _id: 1, name: 1, kind: 1 } })
          .toArray();
        const vehicles = await col("vehicles")
          .find({ _id: { $in: [...new Set(batch.map((e) => String(e.vehicleId)))] } }, { projection: { _id: 1, registrationNumber: 1 } })
          .toArray();
        for (const e of batch) {
          const f = fences.find((x) => String(x._id) === String(e.geofenceId));
          const v = vehicles.find((x) => String(x._id) === String(e.vehicleId));
          if (f && v) out.push({ e, name: String(f.name), kind: String(f.kind), reg: String(v.registrationNumber) });
        }
      }
      const rows = out.slice(0, query.limit + 1);
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: page.map(({ e, name, kind, reg }) => ({
          id: String(e._id),
          type: e.type as GeofenceEventItem["type"],
          at: (e.at as Date).toISOString(),
          geofence: { id: String(e.geofenceId), name, kind: kind as GeofenceEventItem["geofence"]["kind"] },
          vehicle: { id: String(e.vehicleId), registrationNumber: reg },
          tripId: e.tripId ?? null,
          durationS: e.durationS ?? null,
          latitude: e.latitude,
          longitude: e.longitude,
        })),
        nextCursor: rows.length > query.limit && last ? `${(last.e.at as Date).toISOString()}|${String(last.e._id)}` : null,
      };
    });
  }

  // ── internals ──

  /** Vendor users create geofences for their vendor; a tenant-wide geofence needs tenant scope. */
  private async vendorFor(actor: AuthContext, vendorId: string | null): Promise<string | null> {
    if (vendorId) {
      found(await col("vendors").findOne({ _id: vendorId, deletedAt: null }, { projection: { _id: 1 } }), "Vendor");
      return vendorId;
    }
    if (actor.scope !== "tenant") {
      if (actor.vendorIds.length === 1) return actor.vendorIds[0]!;
      throw Errors.validation([{ path: "vendorId", message: "Choose the vendor this geofence is for" }]);
    }
    return null;
  }

  private async find(id: string): Promise<Row> {
    return found(await col("geofences").findOne({ _id: id, deletedAt: null }), "Geofence");
  }

  private async enrich(rows: Row[]): Promise<GeofenceItem[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => String(r._id));
    const vendorIds = rows.map((r) => r.vendorId).filter((v): v is string => !!v);
    const vendorRows = vendorIds.length ? await col("vendors").find({ _id: { $in: vendorIds } }, { projection: { _id: 1, name: 1 } }).toArray() : [];
    // count of visible vehicle_states whose inside_geofences has the geofence id and that are not offline
    const states = await col("vehicle_states")
      .find({ connectivity: { $ne: "offline" }, $or: ids.map((id) => ({ [`insideGeofences.${id}`]: { $exists: true } })) }, { projection: { insideGeofences: 1 } })
      .toArray();
    const inside = new Map<string, number>();
    for (const s of states) for (const id of Object.keys((s.insideGeofences as object) ?? {})) inside.set(id, (inside.get(id) ?? 0) + 1);
    return rows.map((g) => {
      const vendor = vendorRows.find((v) => String(v._id) === g.vendorId);
      return {
        id: String(g._id),
        name: g.name,
        kind: g.kind as GeofenceItem["kind"],
        shape: g.shape as GeofenceItem["shape"],
        vendor: vendor ? { id: String(vendor._id), name: String(vendor.name) } : null,
        center: { lat: g.centerLat, lng: g.centerLng },
        radiusM: g.radiusM ?? null,
        polygon: (g.polygon ?? null) as GeofenceItem["polygon"],
        customerSiteId: g.customerSiteId ?? null,
        branchId: g.branchId ?? null,
        dwellMinutes: g.dwellMinutes ?? null,
        restricted: !!g.restricted,
        status: g.status as GeofenceItem["status"],
        notes: g.notes ?? null,
        vehiclesInside: inside.get(String(g._id)) ?? 0,
        version: g.version,
      };
    });
  }
}

export const geofencesService = new GeofencesService();
