import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { optionalText, VEHICLE_DISPLAY_STATUSES, versioned } from "./fleet";

// ── Live tracking ───────────────────────────────────────────────────────────

export const MOTIONS = ["moving", "idle", "stopped"] as const;
export const CONNECTIVITY = ["online", "stale", "offline"] as const;

export const vehicleLive = z.object({
  vehicleId: uuid,
  registrationNumber: z.string(),
  vehicleType: z.string(),
  vendor: z.object({ id: uuid, name: z.string() }),
  driver: z.object({ id: uuid, name: z.string(), phone: z.string() }).nullable(),
  trip: z
    .object({ id: uuid, code: z.string(), status: z.string(), destination: z.string(), etaAt: isoDateTime.nullable(), progressPct: z.number().nullable() })
    .nullable(),
  latitude: z.number(),
  longitude: z.number(),
  speedKph: z.number().nullable(),
  heading: z.number().nullable(),
  ignition: z.boolean().nullable(),
  motion: z.enum(MOTIONS),
  motionSince: isoDateTime,
  connectivity: z.enum(CONNECTIVITY),
  lastAt: isoDateTime,
  fuelLevelPct: z.number().nullable(),
  odometerKm: z.string().nullable(),
  displayStatus: z.enum(VEHICLE_DISPLAY_STATUSES),
  overspeed: z.boolean(),
  geofences: z.array(z.object({ id: uuid, name: z.string() })),
  /** Position from the Demo simulation (not a real tracker). */
  simulated: z.boolean(),
});
export type VehicleLive = z.infer<typeof vehicleLive>;

// ── Demo simulation (demonstration data through the real GPS pipeline) ──────

export const TRACKING_DEMO_SCENARIOS = ["moving", "stationary", "inside", "exited", "restricted", "offline", "completed"] as const;
export type TrackingDemoScenario = (typeof TRACKING_DEMO_SCENARIOS)[number];
export const TRACKING_DEMO_SCENARIO_LABELS: Record<TrackingDemoScenario, string> = {
  moving: "Moving normally",
  stationary: "Stationary, engine on",
  inside: "Inside the plant geofence",
  exited: "Left the plant geofence",
  restricted: "Entered a restricted zone",
  offline: "GPS offline",
  completed: "Trip completed, GPS delayed",
};

export const trackingDemoAction = z.object({ action: z.enum(["seed", "start", "stop", "clear"]) });
export type TrackingDemoAction = z.infer<typeof trackingDemoAction>;

export const trackingDemoStatus = z.object({
  present: z.boolean(),
  /** Simulated movement on (positions advance while the tracking page is open). */
  on: z.boolean(),
  /** While loading (in steps): how far it got; call "seed" again until this is null. */
  loading: z.object({ done: z.number().int(), total: z.number().int() }).nullable(),
  seededAt: isoDateTime.nullable(),
  lastStepAt: isoDateTime.nullable(),
  vehicles: z.array(z.object({ vehicleId: uuid, registrationNumber: z.string(), scenario: z.enum(TRACKING_DEMO_SCENARIOS) })),
  geofences: z.array(z.object({ id: uuid, name: z.string() })),
  /** What could not be set up (e.g. fewer vehicles than scenarios). */
  notes: z.array(z.string()),
});
export type TrackingDemoStatus = z.infer<typeof trackingDemoStatus>;

export const liveResponse = z.object({
  items: z.array(vehicleLive),
  /** Active vehicles with a GPS device that has not reported yet. */
  awaitingFirstPosition: z.number().int(),
  overspeedKph: z.number(),
  serverTime: isoDateTime,
});
export type LiveResponse = z.infer<typeof liveResponse>;

/** Pushed on GET /gps/stream (server-sent events). */
export const liveStreamMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("position"), vehicle: vehicleLive }),
  z.object({ type: z.literal("connectivity"), vehicleId: uuid, connectivity: z.enum(CONNECTIVITY) }),
  z.object({ type: z.literal("geofence"), vehicleId: uuid, geofenceId: uuid, event: z.string(), at: isoDateTime }),
  z.object({ type: z.literal("trip"), tripId: uuid, status: z.string() }),
  /** An alert was raised or changed (alert screens refresh). */
  z.object({ type: z.literal("alert"), alertId: uuid, severity: z.string(), status: z.string() }),
  /** An in-app notification for the signed-in user (bell). */
  z.object({ type: z.literal("notification"), id: uuid, alertId: uuid.nullable(), link: z.string().nullable().optional(), body: z.string().optional(), title: z.string(), severity: z.string() }),
]);
export type LiveStreamMessage = z.infer<typeof liveStreamMessage>;

export const trackQuery = z.object({
  from: isoDateTime,
  to: isoDateTime,
  maxPoints: z.coerce.number().int().min(10).max(5000).default(1500),
});

export const gpsHealth = z.object({
  online: z.number().int(),
  stale: z.number().int(),
  offline: z.number().int(),
  awaitingFirstPosition: z.number().int(),
  /** Active vehicles without a GPS device. */
  withoutDevice: z.number().int(),
  invalidLast24h: z.number().int(),
  vehicles: z.array(
    z.object({
      vehicleId: uuid,
      registrationNumber: z.string(),
      vendorName: z.string(),
      connectivity: z.enum([...CONNECTIVITY, "never"]),
      lastAt: isoDateTime.nullable(),
      lastInvalidAt: isoDateTime.nullable(),
      lastInvalidReason: z.string().nullable(),
    }),
  ),
});
export type GpsHealth = z.infer<typeof gpsHealth>;

// ── Provider accounts and webhook ──────────────────────────────────────────

/** Adapters: generic JSON (documented below), Traccar position forwarding, and the demo simulator. */
export const GPS_PROVIDERS = ["generic", "traccar", "mockgps"] as const;
export type GpsProvider = (typeof GPS_PROVIDERS)[number];
export const GPS_PROVIDER_LABELS: Record<GpsProvider, string> = {
  generic: "Generic JSON (any provider or own hardware)",
  traccar: "Traccar (position forwarding)",
  mockgps: "VMS simulator (demo)",
};

export const gpsAccountInput = z.object({ provider: z.enum(GPS_PROVIDERS), name: z.string().trim().min(2).max(80) });
export const gpsAccountUpdate = z.object({ name: z.string().trim().min(2).max(80).optional(), status: z.enum(["active", "disabled"]).optional(), ...versioned });

export const gpsAccountItem = z.object({
  id: uuid,
  provider: z.enum(GPS_PROVIDERS),
  name: z.string(),
  tokenHint: z.string(),
  status: z.enum(["active", "disabled"]),
  lastSeenAt: isoDateTime.nullable(),
  lastError: z.string().nullable(),
  lastErrorAt: isoDateTime.nullable(),
  pointsReceived: z.number().int(),
  /** Path to configure at the provider, relative to the API base URL. */
  webhookPath: z.string(),
  version: z.number().int(),
});
export type GpsAccountItem = z.infer<typeof gpsAccountItem>;

/** Returned once, when the account is created or its token rotated. */
export const gpsAccountSecret = gpsAccountItem.extend({ token: z.string() });
export type GpsAccountSecret = z.infer<typeof gpsAccountSecret>;

/**
 * Generic webhook body. Send the token in the `X-VMS-Token` header (or `?token=` when a provider
 * cannot set headers). Up to 500 positions per request; duplicates are ignored.
 */
export const genericWebhookBody = z.object({
  positions: z
    .array(
      z.object({
        deviceId: z.string().trim().min(3).max(64),
        timestamp: isoDateTime,
        latitude: z.number(),
        longitude: z.number(),
        speedKph: z.number().nullable().optional(),
        heading: z.number().min(0).max(360).nullable().optional(),
        ignition: z.boolean().nullable().optional(),
        odometerKm: z.number().min(0).nullable().optional(),
        fuelLevelPct: z.number().min(0).max(100).nullable().optional(),
        /** Telematics event reported with the position. */
        event: z.enum(["sos", "harsh_braking", "harsh_acceleration", "harsh_cornering", "tamper", "power_cut"]).nullable().optional(),
      }),
    )
    .min(1)
    .max(500),
});
export type GenericWebhookBody = z.infer<typeof genericWebhookBody>;

export const webhookResponse = z.object({ accepted: z.number().int(), rejected: z.number().int(), unknownDevices: z.array(z.string()) });
export type WebhookResponse = z.infer<typeof webhookResponse>;

// ── Geofences ───────────────────────────────────────────────────────────────

export const GEOFENCE_KINDS = ["depot", "customer_site", "pickup", "delivery", "fuel_station", "parking", "restricted", "other"] as const;
export const GEOFENCE_KIND_LABELS: Record<(typeof GEOFENCE_KINDS)[number], string> = {
  depot: "Depot",
  customer_site: "Customer site",
  pickup: "Pickup point",
  delivery: "Delivery point",
  fuel_station: "Fuel station",
  parking: "Parking",
  restricted: "Restricted zone",
  other: "Other",
};
export const GEOFENCE_EVENT_TYPES = ["enter", "exit", "dwell", "unauthorized_entry"] as const;

const lngLat = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);

const geofenceFields = {
  name: z.string().trim().min(2).max(120),
  kind: z.enum(GEOFENCE_KINDS),
  shape: z.enum(["circle", "polygon"]),
  /** Null: applies to every vendor (tenant-wide users only). */
  vendorId: uuid.nullable().optional(),
  center: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  radiusM: z.number().int().min(25).max(50000).nullable().optional(),
  /** Polygon ring as [lng, lat] points (GeoJSON order), 3 to 200 points; it is closed automatically. */
  polygon: z.array(lngLat).min(3).max(200).nullable().optional(),
  customerSiteId: uuid.nullable().optional(),
  branchId: uuid.nullable().optional(),
  dwellMinutes: z.number().int().min(1).max(10080).nullable().optional(),
  restricted: z.boolean().optional(),
  status: z.enum(["active", "inactive"]).optional(),
  notes: optionalText(1000),
};

function checkShape(g: { shape?: string; center?: unknown; radiusM?: number | null; polygon?: unknown[] | null }, ctx: z.RefinementCtx) {
  if (g.shape === "circle" && (!g.center || !g.radiusM)) ctx.addIssue({ code: "custom", message: "A circle needs a centre and a radius", path: ["radiusM"] });
  if (g.shape === "polygon" && !g.polygon) ctx.addIssue({ code: "custom", message: "Draw the polygon (at least 3 points)", path: ["polygon"] });
}

export const geofenceInput = z.object(geofenceFields).superRefine(checkShape);
export type GeofenceInput = z.infer<typeof geofenceInput>;
export const geofenceUpdate = z.object(geofenceFields).partial().extend(versioned).superRefine(checkShape);
export type GeofenceUpdate = z.infer<typeof geofenceUpdate>;

export const geofenceListQuery = cursorPageQuery.extend({
  kind: z.enum(GEOFENCE_KINDS).optional(),
  status: z.enum(["active", "inactive"]).optional(),
  search: z.string().trim().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const geofenceItem = z.object({
  id: uuid,
  name: z.string(),
  kind: z.enum(GEOFENCE_KINDS),
  shape: z.enum(["circle", "polygon"]),
  vendor: z.object({ id: uuid, name: z.string() }).nullable(),
  center: z.object({ lat: z.number(), lng: z.number() }),
  radiusM: z.number().int().nullable(),
  polygon: z.array(lngLat).nullable(),
  customerSiteId: uuid.nullable(),
  branchId: uuid.nullable(),
  dwellMinutes: z.number().int().nullable(),
  restricted: z.boolean(),
  status: z.enum(["active", "inactive"]),
  notes: z.string().nullable(),
  /** Vehicles inside now. */
  vehiclesInside: z.number().int(),
  version: z.number().int(),
});
export type GeofenceItem = z.infer<typeof geofenceItem>;

export const geofenceEventQuery = cursorPageQuery.extend({
  geofenceId: uuid.optional(),
  vehicleId: uuid.optional(),
  tripId: uuid.optional(),
  type: z.enum(GEOFENCE_EVENT_TYPES).optional(),
});

export const geofenceEventItem = z.object({
  id: uuid,
  type: z.enum(GEOFENCE_EVENT_TYPES),
  at: isoDateTime,
  geofence: z.object({ id: uuid, name: z.string(), kind: z.enum(GEOFENCE_KINDS) }),
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }),
  tripId: uuid.nullable(),
  durationS: z.number().int().nullable(),
  latitude: z.number(),
  longitude: z.number(),
});
export type GeofenceEventItem = z.infer<typeof geofenceEventItem>;
