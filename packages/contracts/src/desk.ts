import { z } from "zod";
import { uuid } from "./common";

/** A truck a Trip Desk may pick. `busy`: it is on another trip (which is never named). */
export const deskVehicleItem = z.object({
  id: uuid,
  registrationNumber: z.string(),
  vehicleType: z.string(),
  /** The truck owner (a vendor). */
  ownerId: uuid,
  defaultDriverId: uuid.nullable(),
  defaultDriverName: z.string().nullable(),
  busy: z.boolean(),
});
export type DeskVehicleItem = z.infer<typeof deskVehicleItem>;

export const deskVehiclesQuery = z.object({
  /** The trip being worked on: its own truck is not "busy" for it. */
  tripId: uuid.optional(),
});
export type DeskVehiclesQuery = z.infer<typeof deskVehiclesQuery>;
