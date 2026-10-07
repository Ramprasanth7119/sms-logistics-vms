import { z } from "zod";
import { cursorPageQuery, email, isoDateTime, uuid } from "./common";

export const TENANT_STATUSES = ["active", "suspended"] as const;

export const tenantItem = z.object({
  id: uuid,
  name: z.string(),
  slug: z.string(),
  countryCode: z.string(),
  currency: z.string(),
  timezone: z.string(),
  status: z.enum(TENANT_STATUSES),
  createdAt: isoDateTime,
});
export type TenantItem = z.infer<typeof tenantItem>;

export const createTenantRequest = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/, "Use 3–50 lowercase letters, digits and hyphens"),
  countryCode: z.enum(["IN", "AE"]).default("IN"),
  currency: z.enum(["INR", "AED"]).default("INR"),
  timezone: z.string().min(3).max(64).default("Asia/Kolkata"),
  admin: z.object({ name: z.string().trim().min(2).max(120), email }),
});
export type CreateTenantRequest = z.infer<typeof createTenantRequest>;

export const listTenantsQuery = cursorPageQuery.extend({ search: z.string().trim().max(100).optional() });

export const vendorSummary = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  status: z.string(),
});
export type VendorSummary = z.infer<typeof vendorSummary>;
