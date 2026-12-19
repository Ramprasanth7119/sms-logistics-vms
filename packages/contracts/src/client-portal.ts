import { z } from "zod";
import { calendarDay, cursorPageQuery, isoDateTime, uuid } from "./common";
import { TRIP_STATUSES } from "./trips";

/** What a client login sees of the money side of a trip: a status and a due date, never an amount. */
export const CLIENT_PAYMENT_STATUSES = ["unbilled", "billed", "paid"] as const;
export type ClientPaymentStatus = (typeof CLIENT_PAYMENT_STATUSES)[number];

export const CLIENT_PAYMENT_LABELS: Record<ClientPaymentStatus, string> = { unbilled: "Unbilled", billed: "Billed", paid: "Paid" };

export const clientTripsQuery = cursorPageQuery.extend({
  status: z.enum(TRIP_STATUSES).optional(),
  paymentStatus: z.enum(CLIENT_PAYMENT_STATUSES).optional(),
  from: calendarDay.optional(),
  to: calendarDay.optional(),
  search: z.string().trim().max(60).optional(),
});
export type ClientTripsQuery = z.infer<typeof clientTripsQuery>;

export const clientExportQuery = clientTripsQuery.omit({ cursor: true, limit: true });

export const clientTripItem = z
  .object({
    id: uuid,
    tripNo: z.string(),
    date: isoDateTime,
    customerName: z.string().nullable(),
    vehicleNo: z.string().nullable(),
    from: z.string().nullable(),
    to: z.string().nullable(),
    status: z.enum(TRIP_STATUSES),
    reachedAt: isoDateTime.nullable(),
    paymentStatus: z.enum(CLIENT_PAYMENT_STATUSES),
    paymentDueDate: z.string().nullable(),
  })
  .strict();
export type ClientTripItem = z.infer<typeof clientTripItem>;

export const clientTripsPage = z.object({ items: z.array(clientTripItem), nextCursor: z.string().nullable() });
export type ClientTripsPage = z.infer<typeof clientTripsPage>;
