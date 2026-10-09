import "server-only";
import {
  type CreateUserRequest,
  createUserRequest,
  type ListUsersQuery,
  listUsersQuery,
  type PermissionItem,
  type RoleItem,
  type UpdateMembershipRequest,
  updateMembershipRequest,
} from "@vms/contracts";
import { type Permission, PERMISSIONS, SYSTEM_ROLE_KEYS, SYSTEM_ROLES } from "@vms/permissions";
import { route } from "../../core/router";
import { canAssignRole } from "./grant-policy";
import { usersService } from "./users.service";

// Port of apps/api/src/modules/users/users.controller.ts (UsersController + RolesController).

route<unknown, ListUsersQuery>({
  method: "GET",
  path: "/users",
  access: { permissions: ["user.read"] },
  query: listUsersQuery,
  handler: ({ query }) => usersService.list(query),
});

route({
  method: "GET",
  path: "/users/:membershipId",
  access: { permissions: ["user.read"] },
  uuidParams: ["membershipId"],
  handler: ({ params }) => usersService.get(params.membershipId!),
});

route<CreateUserRequest>({
  method: "POST",
  path: "/users",
  access: { permissions: ["user.manage"] },
  body: createUserRequest,
  handler: ({ auth, body }) => usersService.create(auth!, body),
});

route<UpdateMembershipRequest>({
  method: "PATCH",
  path: "/users/:membershipId",
  access: { permissions: ["user.manage"] },
  uuidParams: ["membershipId"],
  body: updateMembershipRequest,
  handler: ({ auth, params, body }) => usersService.update(auth!, params.membershipId!, body),
});

// A one-time set-password link for a pending invitation, to pass on when email is not set up.
route({
  method: "POST",
  path: "/users/:membershipId/invite-link",
  access: { permissions: ["user.manage"] },
  uuidParams: ["membershipId"],
  handler: ({ params }) => usersService.inviteLink(params.membershipId!),
});

route({
  method: "POST",
  path: "/users/:membershipId/resend-invite",
  access: { permissions: ["user.manage"] },
  uuidParams: ["membershipId"],
  status: 202,
  handler: async ({ params }) => {
    await usersService.resendInvite(params.membershipId!);
    return { status: "sent" as const };
  },
});

route({
  method: "GET",
  path: "/roles",
  access: { permissions: ["role.read"] },
  handler: ({ auth }): RoleItem[] =>
    SYSTEM_ROLE_KEYS.map((key) => {
      const role = SYSTEM_ROLES[key];
      const scopes = auth!.scope === "tenant" ? role.allowedScopes : role.allowedScopes.filter((s) => s !== "tenant");
      return {
        key,
        name: role.name,
        description: role.description,
        allowedScopes: [...role.allowedScopes],
        permissions: [...role.permissions],
        assignable: canAssignRole(auth!, key) && scopes.length > 0,
      };
    }),
});

route({
  method: "GET",
  path: "/permissions",
  access: { permissions: ["role.read"] },
  handler: (): PermissionItem[] =>
    (Object.keys(PERMISSIONS) as Permission[])
      .filter((key) => !key.startsWith("platform."))
      .map((key) => ({ key, module: PERMISSIONS[key].module, description: PERMISSIONS[key].description })),
});
