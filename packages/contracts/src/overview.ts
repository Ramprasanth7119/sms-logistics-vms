import { z } from "zod";

/** Each block is null when the caller lacks the permission to see it. */
export const overviewResponse = z.object({
  vendors: z.object({ active: z.number().int(), total: z.number().int() }).nullable(),
  users: z.object({ active: z.number().int(), invited: z.number().int(), disabled: z.number().int() }).nullable(),
  fleet: z
    .object({
      vehicles: z.number().int(),
      byStatus: z.record(z.string(), z.number().int()),
      drivers: z.number().int(),
      compliance: z.object({ expired: z.number().int(), expiringSoon: z.number().int(), missing: z.number().int() }),
    })
    .nullable(),
  security: z
    .object({
      signInsLast24h: z.number().int(),
      failedSignInsLast24h: z.number().int(),
      lockoutsLast7d: z.number().int(),
      usersWithMfa: z.number().int(),
    })
    .nullable(),
});
export type OverviewResponse = z.infer<typeof overviewResponse>;

export const ACTIVITY_CATEGORIES = ["security", "access", "files", "other"] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const activityQuery = z.object({ days: z.coerce.number().int().min(7).max(90).default(14) });

export const activityResponse = z.object({
  timezone: z.string(),
  days: z.array(
    z.object({
      date: z.string(),
      security: z.number().int(),
      access: z.number().int(),
      files: z.number().int(),
      other: z.number().int(),
    }),
  ),
});
export type ActivityResponse = z.infer<typeof activityResponse>;
