import { Injectable } from "@nestjs/common";
import type { GeofenceEventItem, GeofenceInput, GeofenceItem, GeofenceUpdate, Page } from "@vms/contracts";
import { geofenceEvents, geofences, type Transaction, vehicleStates, vehicles, vendors } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, asc, desc, eq, ilike, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { assertVersion, bumpVersion, changes, found, likeTerm } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { assertBranchUsable } from "../fleet/vehicles.service";

type Row = typeof geofences.$inferSelect;
type Ring = [number, number][];

/** Close the ring and render it as WKT for PostGIS. */
function polygonWkt(ring: Ring): string {
  const closed = ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? ring : [...ring, ring[0]!];
  return `POLYGON((${closed.map(([lng, lat]) => `${lng} ${lat}`).join(", ")}))`;
}

function centroid(ring: Ring): { lat: number; lng: number } {
  const pts = ring.slice(0, ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? -1 : undefined);
  return { lng: pts.reduce((s, p) => s + p[0], 0) / pts.length, lat: pts.reduce((s, p) => s + p[1], 0) / pts.length };
}

/** Geography for a circle (buffer around the centre) or a polygon; rejects self-intersecting polygons. */
async function areaSql(tx: Transaction, g: { shape: string; center?: { lat: number; lng: number }; radiusM?: number | null; polygon?: Ring | null }): Promise<SQL> {
  if (g.shape === "circle") {
    return sql`ST_Buffer(ST_SetSRID(ST_MakePoint(${g.center!.lng}, ${g.center!.lat}), 4326)::geography, ${g.radiusM!}, 'quad_segs=16')`;
  }
  const wkt = polygonWkt(g.polygon!);
  const [check] = (await tx.execute<{ valid: boolean; area: number }>(sql`select ST_IsValid(ST_GeomFromText(${wkt}, 4326)) as valid, ST_Area(ST_GeogFromText(${wkt})) as area`)).rows;
  if (!check?.valid) throw Errors.validation([{ path: "polygon", message: "The polygon's edges cross. Redraw it." }]);
  if (check.area > 5_000_000_000) throw Errors.validation([{ path: "polygon", message: "The area is too large (max 5,000 km²)" }]);
  return sql`ST_GeogFromText(${wkt})`;
}

@Injectable()
export class GeofencesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  list(query: { kind?: string; status?: string; search?: string; cursor?: string; limit: number }): Promise<Page<GeofenceItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(geofences.deletedAt)];
      if (query.kind) filters.push(eq(geofences.kind, query.kind));
      if (query.status) filters.push(eq(geofences.status, query.status));
      if (query.search) filters.push(ilike(geofences.name, likeTerm(query.search)));
      if (query.cursor) filters.push(sql`${geofences.name} > ${query.cursor}`);
      const rows = await tx.select().from(geofences).where(and(...filters)).orderBy(asc(geofences.name)).limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      return { items: await this.enrich(tx, page), nextCursor: rows.length > query.limit ? page[page.length - 1]!.name : null };
    });
  }

  get(id: string): Promise<GeofenceItem> {
    return this.db.tx(async (tx) => (await this.enrich(tx, [await this.find(tx, id)]))[0]!);
  }

  async create(actor: AuthContext, input: GeofenceInput): Promise<GeofenceItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const vendorId = await this.vendorFor(tx, actor, input.vendorId ?? null);
      if (input.branchId) await assertBranchUsable(tx, input.branchId);
      const center = input.shape === "circle" ? input.center! : centroid(input.polygon as Ring);
      await tx.insert(geofences).values({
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
        area: (await areaSql(tx, input as never)) as unknown as string,
        customerSiteId: input.customerSiteId ?? null,
        branchId: input.branchId ?? null,
        dwellMinutes: input.dwellMinutes ?? null,
        restricted: input.restricted ?? input.kind === "restricted",
        status: input.status ?? "active",
        notes: input.notes ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await this.audit.record(tx, { action: "geofence.created", entityType: "geofence", entityId: id, after: { name: input.name, kind: input.kind, shape: input.shape } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: GeofenceUpdate): Promise<GeofenceItem> {
    await this.db.tx(async (tx) => {
      const current = await this.find(tx, id, true);
      assertVersion(current, input.version);
      const shape = input.shape ?? current.shape;
      const geometryChanged = input.shape !== undefined || input.center !== undefined || input.radiusM !== undefined || input.polygon !== undefined;
      const patch: Partial<Row> = {};
      if (input.vendorId !== undefined) patch.vendorId = await this.vendorFor(tx, actor, input.vendorId);
      if (input.branchId) await assertBranchUsable(tx, input.branchId);
      for (const k of ["name", "kind", "customerSiteId", "branchId", "dwellMinutes", "restricted", "status", "notes"] as const) {
        if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
      }
      if (geometryChanged) {
        const g = {
          shape,
          center: input.center ?? { lat: current.centerLat, lng: current.centerLng },
          radiusM: input.radiusM !== undefined ? input.radiusM : current.radiusM,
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
          area: await areaSql(tx, g),
        });
      }
      await tx
        .update(geofences)
        .set({ ...patch, updatedBy: actor.userId, version: bumpVersion(geofences.version) })
        .where(eq(geofences.id, id));
      const { area: _area, ...auditable } = patch;
      await this.audit.record(tx, { action: "geofence.updated", entityType: "geofence", entityId: id, ...changes(current as unknown as Record<string, unknown>, auditable as Record<string, unknown>) });
    });
    return this.get(id);
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      const current = await this.find(tx, id, true);
      await tx.update(geofences).set({ deletedAt: new Date(), status: "inactive", updatedBy: actor.userId, version: bumpVersion(geofences.version) }).where(eq(geofences.id, id));
      await this.audit.record(tx, { action: "geofence.deleted", entityType: "geofence", entityId: id, before: { name: current.name } });
    });
  }

  events(query: { geofenceId?: string; vehicleId?: string; tripId?: string; type?: string; cursor?: string; limit: number }): Promise<Page<GeofenceEventItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [];
      if (query.geofenceId) filters.push(eq(geofenceEvents.geofenceId, query.geofenceId));
      if (query.vehicleId) filters.push(eq(geofenceEvents.vehicleId, query.vehicleId));
      if (query.tripId) filters.push(eq(geofenceEvents.tripId, query.tripId));
      if (query.type) filters.push(eq(geofenceEvents.type, query.type));
      if (query.cursor) {
        const [at, id] = query.cursor.split("|");
        filters.push(or(lt(geofenceEvents.at, new Date(at!)), and(eq(geofenceEvents.at, new Date(at!)), lt(geofenceEvents.id, id!)))!);
      }
      const rows = await tx
        .select({ e: geofenceEvents, name: geofences.name, kind: geofences.kind, reg: vehicles.registrationNumber })
        .from(geofenceEvents)
        .innerJoin(geofences, eq(geofences.id, geofenceEvents.geofenceId))
        .innerJoin(vehicles, eq(vehicles.id, geofenceEvents.vehicleId))
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(geofenceEvents.at), desc(geofenceEvents.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: page.map(({ e, name, kind, reg }) => ({
          id: e.id,
          type: e.type as GeofenceEventItem["type"],
          at: e.at.toISOString(),
          geofence: { id: e.geofenceId, name, kind: kind as GeofenceEventItem["geofence"]["kind"] },
          vehicle: { id: e.vehicleId, registrationNumber: reg },
          tripId: e.tripId,
          durationS: e.durationS,
          latitude: e.latitude,
          longitude: e.longitude,
        })),
        nextCursor: rows.length > query.limit && last ? `${last.e.at.toISOString()}|${last.e.id}` : null,
      };
    });
  }

  // ── internals ──

  /** Vendor users create geofences for their vendor; a tenant-wide geofence needs tenant scope. */
  private async vendorFor(tx: Transaction, actor: AuthContext, vendorId: string | null): Promise<string | null> {
    if (vendorId) {
      found((await tx.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.id, vendorId), isNull(vendors.deletedAt))))[0], "Vendor");
      return vendorId;
    }
    if (actor.scope !== "tenant") {
      if (actor.vendorIds.length === 1) return actor.vendorIds[0]!;
      throw Errors.validation([{ path: "vendorId", message: "Choose the vendor this geofence is for" }]);
    }
    return null;
  }

  private async find(tx: Transaction, id: string, lock = false): Promise<Row> {
    const q = tx.select().from(geofences).where(and(eq(geofences.id, id), isNull(geofences.deletedAt)));
    return found((lock ? await q.for("update") : await q)[0], "Geofence");
  }

  private async enrich(tx: Transaction, rows: Row[]): Promise<GeofenceItem[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const vendorRows = await tx
      .select({ id: vendors.id, name: vendors.name })
      .from(vendors)
      .where(inArray(vendors.id, rows.map((r) => r.vendorId).filter((v): v is string => !!v).concat("00000000-0000-0000-0000-000000000000")));
    const inside = await tx.execute<{ id: string; n: number }>(sql`
      select g.id, count(s.vehicle_id)::int as n
      from unnest(${sql.raw(`array[${ids.map((i) => `'${i}'`).join(",")}]::uuid[]`)}) as g(id)
      left join ${vehicleStates} s on s.inside_geofences ? g.id::text and s.connectivity <> 'offline'
      group by g.id`);
    return rows.map((g) => {
      const vendor = vendorRows.find((v) => v.id === g.vendorId);
      return {
        id: g.id,
        name: g.name,
        kind: g.kind as GeofenceItem["kind"],
        shape: g.shape as GeofenceItem["shape"],
        vendor: vendor ? { id: vendor.id, name: vendor.name } : null,
        center: { lat: g.centerLat, lng: g.centerLng },
        radiusM: g.radiusM,
        polygon: g.polygon as GeofenceItem["polygon"],
        customerSiteId: g.customerSiteId,
        branchId: g.branchId,
        dwellMinutes: g.dwellMinutes,
        restricted: g.restricted,
        status: g.status as GeofenceItem["status"],
        notes: g.notes,
        vehiclesInside: inside.rows.find((r) => r.id === g.id)?.n ?? 0,
        version: g.version,
      };
    });
  }
}
