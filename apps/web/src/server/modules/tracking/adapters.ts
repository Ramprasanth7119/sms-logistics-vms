import "server-only";
import { genericWebhookBody, type GpsProvider } from "@vms/contracts";
import type { DriverEvent, NormalizedPosition } from "@vms/domain";
import { z } from "zod";
import { Errors } from "@/server/core/errors";

// Port of apps/api/src/modules/tracking/adapters.ts (unchanged apart from imports).

/**
 * GPS provider adapters (specification 07: Provider → Adapter → Normalized telemetry). Each turns
 * a provider's webhook body into normalized positions; nothing after this point knows the provider.
 * Adding a provider (or our own hardware) means adding an adapter here.
 */
export interface GpsAdapter {
  parse(body: unknown): NormalizedPosition[];
}

const KNOTS_TO_KPH = 1.852;

/** Our documented JSON format; also used by the simulator. */
const generic: GpsAdapter = {
  parse(body) {
    const parsed = genericWebhookBody.safeParse(body);
    if (!parsed.success) throw Errors.validation(parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    return parsed.data.positions.map((p) => ({
      deviceIdentifier: p.deviceId,
      timestamp: new Date(p.timestamp),
      latitude: p.latitude,
      longitude: p.longitude,
      speedKph: p.speedKph ?? null,
      heading: p.heading ?? null,
      ignition: p.ignition ?? null,
      odometerKm: p.odometerKm ?? null,
      fuelLevelPct: p.fuelLevelPct ?? null,
      event: p.event ?? null,
    }));
  },
};

/**
 * Traccar "position forwarding" (forward.type = json): one { position, device } object per request,
 * or an array of them. Speed is in knots, odometer and total distance in metres.
 */
const traccarItem = z.object({
  position: z.object({
    fixTime: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    speed: z.number().nullable().optional(),
    course: z.number().nullable().optional(),
    valid: z.boolean().optional(),
    attributes: z
      .object({
        ignition: z.boolean().optional(),
        odometer: z.number().optional(),
        totalDistance: z.number().optional(),
        fuel: z.number().optional(),
        alarm: z.string().optional(),
      })
      .loose()
      .optional(),
  }),
  device: z.object({ uniqueId: z.string().min(3).max(64) }),
});

/** Traccar alarm attribute → our driver events (several alarms may be comma-separated; the first known wins). */
const TRACCAR_ALARM_MAP: Record<string, DriverEvent> = { sos: "sos", hardBraking: "harsh_braking", hardAcceleration: "harsh_acceleration", hardCornering: "harsh_cornering", tampering: "tamper", powerCut: "power_cut", powerOff: "power_cut" };
const traccarEvent = (alarm: string | undefined): DriverEvent | null => alarm?.split(",").map((k) => TRACCAR_ALARM_MAP[k.trim()]).find(Boolean) ?? null;

const traccar: GpsAdapter = {
  parse(body) {
    const parsed = z.union([traccarItem, z.array(traccarItem).min(1).max(500)]).safeParse(body);
    if (!parsed.success) throw Errors.validation(parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    const items = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
    return items
      .filter((i) => i.position.valid !== false)
      .map(({ position: p, device }) => {
        const metres = p.attributes?.odometer ?? p.attributes?.totalDistance;
        return {
          deviceIdentifier: device.uniqueId,
          timestamp: new Date(p.fixTime),
          latitude: p.latitude,
          longitude: p.longitude,
          speedKph: p.speed == null ? null : Math.round(p.speed * KNOTS_TO_KPH * 10) / 10,
          heading: p.course ?? null,
          ignition: p.attributes?.ignition ?? null,
          odometerKm: metres == null ? null : Math.round(metres / 100) / 10,
          fuelLevelPct: p.attributes?.fuel ?? null,
          event: traccarEvent(p.attributes?.alarm),
        };
      });
  },
};

export const ADAPTERS: Record<GpsProvider, GpsAdapter> = { generic, traccar, mockgps: generic };
