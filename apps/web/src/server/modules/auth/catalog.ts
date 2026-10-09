import "server-only";
import { createHash } from "node:crypto";
import { uuidv7 } from "@vms/domain";
import { type Permission, PERMISSIONS, SYSTEM_ROLE_KEYS, SYSTEM_ROLES } from "@vms/permissions";
import type { Doc } from "@/server/core/mongo";
import { type DataMode, requestContext } from "@/server/core/context";
import { database, dbNameFor, isUniqueViolation, mongoClient } from "@/server/core/mongo";
import "./collections";

// Port of packages/db/src/catalog-sync.ts.

/**
 * Make the database match the permission catalog and system role definitions in code.
 * Idempotent — runs once per process per database before the first auth operation, and from the seed script.
 */
export async function syncCatalog(mode: DataMode = "live"): Promise<void> {
  const db = await database(mode);
  // Unchanged catalog (the usual case on every cold start): one round trip instead of hundreds.
  const signature = createHash("sha256").update(JSON.stringify({ PERMISSIONS, SYSTEM_ROLES })).digest("hex");
  const meta = db.collection<{ _id: string; signature: string; at: Date }>("app_meta");
  if ((await meta.findOne({ _id: "catalog" }))?.signature === signature) return;
  const client = await mongoClient();
  // Own session: never joins a transaction that happens to be in progress for the caller.
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const permissions = db.collection<Doc>("permissions");
      const roles = db.collection<Doc>("roles");
      const rolePermissions = db.collection<Doc>("role_permissions");
      const o = { session };

      const keys = Object.keys(PERMISSIONS) as Permission[];
      await permissions.bulkWrite(
        keys.map((key) => ({
          updateOne: { filter: { _id: key }, update: { $set: { key, module: PERMISSIONS[key].module, description: PERMISSIONS[key].description } }, upsert: true },
        })),
        o,
      );

      for (const key of SYSTEM_ROLE_KEYS) {
        const def = SYSTEM_ROLES[key];
        const now = new Date();
        const existing = await roles.findOne({ key, tenantId: null }, o);
        let roleId = existing?._id as string | undefined;
        if (roleId) {
          await roles.updateOne(
            { _id: roleId },
            { $set: { name: def.name, description: def.description, allowedScopes: [...def.allowedScopes], isSystem: true, updatedAt: now } },
            o,
          );
        } else {
          roleId = uuidv7();
          await roles.insertOne(
            {
              _id: roleId,
              id: roleId,
              tenantId: null,
              key,
              name: def.name,
              description: def.description,
              allowedScopes: [...def.allowedScopes],
              isSystem: true,
              createdAt: now,
              updatedAt: now,
            },
            o,
          );
        }

        const wanted = [...new Set(def.permissions)];
        await rolePermissions.deleteMany({ roleId, permissionKey: { $nin: wanted } }, o);
        if (wanted.length)
          await rolePermissions.bulkWrite(
            wanted.map((permissionKey) => ({
              updateOne: { filter: { _id: `${roleId}:${permissionKey}` }, update: { $setOnInsert: { roleId, permissionKey } }, upsert: true },
            })),
            o,
          );
      }

      // Permissions removed from the catalog disappear from all roles (cascade).
      await permissions.deleteMany({ _id: { $nin: keys as string[] } }, o);
      await rolePermissions.deleteMany({ permissionKey: { $nin: keys } }, o);
      // System roles removed from code are kept (memberships may reference them) but lose all permissions.
      const stale = await roles.find({ tenantId: null, key: { $nin: [...SYSTEM_ROLE_KEYS] } }, { projection: { _id: 1 }, ...o }).toArray();
      if (stale.length > 0) await rolePermissions.deleteMany({ roleId: { $in: stale.map((r) => r._id) } }, o);
    });
    await meta.updateOne({ _id: "catalog" }, { $set: { signature, at: new Date() } }, { upsert: true });
  } finally {
    await session.endSession();
  }
}

const g = globalThis as unknown as { _vmsCatalog?: Map<string, Promise<void>> };

/** Run syncCatalog() once per process for the database of the current data mode. */
export function ensureCatalog(mode?: DataMode): Promise<void> {
  const m = mode ?? requestContext.get()?.dataMode ?? "live";
  const name = dbNameFor(m);
  g._vmsCatalog ??= new Map();
  let pending = g._vmsCatalog.get(name);
  if (!pending) {
    const run = async () => {
      try {
        await syncCatalog(m);
      } catch (err) {
        // Two processes inserting the same system role at once: the other one won, run again.
        if (isUniqueViolation(err)) await syncCatalog(m);
        else throw err;
      }
    };
    pending = run().catch((err) => {
      g._vmsCatalog!.delete(name); // retry on the next request
      throw err;
    });
    g._vmsCatalog.set(name, pending);
  }
  return pending;
}
