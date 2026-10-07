import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { PERMISSIONS, SYSTEM_ROLES, SYSTEM_ROLE_KEYS, type Permission } from "@vms/permissions";
import { uuidv7 } from "@vms/domain";
import type { Database } from "./client";
import { permissions, rolePermissions, roles } from "./schema";

/**
 * Make the database match the permission catalog and system role definitions in code.
 * Idempotent — runs after every migration.
 */
export async function syncCatalog(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const keys = Object.keys(PERMISSIONS) as Permission[];
    await tx
      .insert(permissions)
      .values(keys.map((key) => ({ key, module: PERMISSIONS[key].module, description: PERMISSIONS[key].description })))
      .onConflictDoUpdate({
        target: permissions.key,
        set: { module: sql`excluded.module`, description: sql`excluded.description` },
      });

    for (const key of SYSTEM_ROLE_KEYS) {
      const def = SYSTEM_ROLES[key];
      const existing = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.key, key), isNull(roles.tenantId)));
      let roleId = existing[0]?.id;
      if (roleId) {
        await tx
          .update(roles)
          .set({
            name: def.name,
            description: def.description,
            allowedScopes: [...def.allowedScopes],
            isSystem: true,
            updatedAt: new Date(),
          })
          .where(eq(roles.id, roleId));
      } else {
        roleId = uuidv7();
        await tx.insert(roles).values({
          id: roleId,
          tenantId: null,
          key,
          name: def.name,
          description: def.description,
          allowedScopes: [...def.allowedScopes],
          isSystem: true,
        });
      }

      const wanted = [...new Set(def.permissions)];
      await tx
        .delete(rolePermissions)
        .where(and(eq(rolePermissions.roleId, roleId), notInArray(rolePermissions.permissionKey, wanted)));
      await tx
        .insert(rolePermissions)
        .values(wanted.map((permissionKey) => ({ roleId: roleId!, permissionKey })))
        .onConflictDoNothing();
    }

    // Permissions removed from the catalog disappear from all roles (cascade).
    await tx.delete(permissions).where(notInArray(permissions.key, keys));
    // System roles removed from code are kept (memberships may reference them) but lose all permissions.
    const stale = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(isNull(roles.tenantId), notInArray(roles.key, [...SYSTEM_ROLE_KEYS])));
    if (stale.length > 0) {
      await tx.delete(rolePermissions).where(
        inArray(
          rolePermissions.roleId,
          stale.map((r) => r.id),
        ),
      );
    }
  });
}
