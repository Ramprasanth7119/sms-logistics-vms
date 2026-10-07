import { integer, timestamp, uuid } from "drizzle-orm/pg-core";

export const tsz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/** created/updated timestamps (UTC). */
export const timestamps = {
  createdAt: tsz("created_at").notNull().defaultNow(),
  updatedAt: tsz("updated_at").notNull().defaultNow(),
};

/** Who created / last changed the row. */
export const actors = {
  createdBy: uuid("created_by"),
  updatedBy: uuid("updated_by"),
};

/**
 * Columns every synchronized entity carries so the offline engine can work without a redesign:
 * optimistic-concurrency version and soft-delete tombstone.
 */
export const syncColumns = {
  version: integer("version").notNull().default(1),
  deletedAt: tsz("deleted_at"),
};
