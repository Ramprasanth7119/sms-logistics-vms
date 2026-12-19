import { z } from "zod";
import { SCOPE_TYPES, SYSTEM_ROLE_KEYS } from "@vms/permissions";
import { cursorPageQuery, email, isoDateTime, phoneE164, uuid } from "./common";

export const MEMBERSHIP_STATUSES = ["active", "invited", "disabled"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const userListItem = z.object({
  membershipId: uuid,
  userId: uuid,
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  status: z.enum(MEMBERSHIP_STATUSES),
  role: z.object({ key: z.string(), name: z.string() }),
  scopeType: z.enum(SCOPE_TYPES),
  vendors: z.array(z.object({ id: uuid, name: z.string() })),
  /** Client and Trip Desk logins only: the customers this login was given (its children are added automatically). */
  customers: z.array(z.object({ id: uuid, name: z.string() })).default([]),
  mfaEnabled: z.boolean(),
  lastLoginAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
  version: z.number().int(),
});
export type UserListItem = z.infer<typeof userListItem>;

export const listUsersQuery = cursorPageQuery.extend({
  search: z.string().trim().max(100).optional(),
  status: z.enum(MEMBERSHIP_STATUSES).optional(),
  roleKey: z.enum(SYSTEM_ROLE_KEYS).optional(),
});
export type ListUsersQuery = z.infer<typeof listUsersQuery>;

export const createUserRequest = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: email.optional(),
    phone: phoneE164.optional(),
    roleKey: z.enum(SYSTEM_ROLE_KEYS),
    scopeType: z.enum(SCOPE_TYPES),
    vendorIds: z.array(uuid).max(100).default([]),
    /** Customer and desk scope (client and Trip Desk logins) only. */
    customerIds: z.array(uuid).max(50).default([]),
  })
  .refine((v) => v.email || v.phone, { message: "Provide an email or a phone number", path: ["email"] })
  .refine((v) => (v.scopeType === "customer" || v.scopeType === "desk" ? v.customerIds.length > 0 : v.customerIds.length === 0), {
    message: "Client and Trip Desk logins need at least one client; other roles have none",
    path: ["customerIds"],
  })
  .refine((v) => v.scopeType === "tenant" || v.scopeType === "customer" || v.scopeType === "desk" || v.vendorIds.length > 0, {
    message: "Select at least one vendor",
    path: ["vendorIds"],
  })
  .refine((v) => (v.scopeType !== "tenant" && v.scopeType !== "customer" && v.scopeType !== "desk") || v.vendorIds.length === 0, {
    message: "Vendors can only be set for vendor-scoped access",
    path: ["vendorIds"],
  })
  .refine((v) => v.scopeType !== "self" || v.vendorIds.length === 1, {
    message: "A driver belongs to exactly one vendor",
    path: ["vendorIds"],
  });
export type CreateUserRequest = z.infer<typeof createUserRequest>;

export const updateMembershipRequest = z
  .object({
    roleKey: z.enum(SYSTEM_ROLE_KEYS).optional(),
    scopeType: z.enum(SCOPE_TYPES).optional(),
    vendorIds: z.array(uuid).max(100).optional(),
    customerIds: z.array(uuid).max(50).optional(),
    status: z.enum(["active", "disabled"]).optional(),
    /** Optimistic concurrency: the version the client last saw. */
    version: z.number().int().min(1),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "version"), { message: "Nothing to update" });
export type UpdateMembershipRequest = z.infer<typeof updateMembershipRequest>;

export const roleItem = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  allowedScopes: z.array(z.enum(SCOPE_TYPES)),
  permissions: z.array(z.string()),
  assignable: z.boolean(),
});
export type RoleItem = z.infer<typeof roleItem>;

export const permissionItem = z.object({ key: z.string(), module: z.string(), description: z.string() });
export type PermissionItem = z.infer<typeof permissionItem>;
