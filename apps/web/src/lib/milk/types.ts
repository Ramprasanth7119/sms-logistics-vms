/**
 * Domain model for the SMS Logistics fleet POC.
 * Every record here is SIMULATED demo data; nothing comes from a live GPS,
 * sensor or billing system.
 */

export type ClientId = "hatsun" | "elanadu" | "shreeja";
export type VehicleCategory = "ac_container" | "tanker";
export type GpsProvider = "KT Telematics" | "WheelsEye" | "TigerJump" | "Asset Tracker";
export type Phase = 1 | 2;

export interface Client {
  id: ClientId;
  name: string;
  shortName: string;
  categories: VehicleCategory[];
  phase: Phase;
  /** Colour token used for this client in charts and map markers. */
  color: string;
}

export type GeofenceKind = "plant" | "collection" | "unloading" | "dc" | "fuel" | "workshop";

export interface Geofence {
  id: string;
  name: string;
  kind: GeofenceKind;
  clientId?: ClientId;
  lat: number;
  lng: number;
  radiusM: number;
  town: string;
}

export interface Route {
  id: string;
  name: string;
  clientId: ClientId;
  originId: string;
  /** Intermediate loading points (multi-pick tanker routes). */
  stopIds: string[];
  destinationId: string;
  /** Road path as [lng, lat] points, used by the map and the position simulator. */
  path: [number, number][];
  distanceKm: number;
  standardHours: number;
  /** Route-wise mileage target in km per litre. */
  targetKmpl: number;
  corridor: string;
}

export type DocKind = "FC" | "Insurance" | "Permit" | "PUC" | "Road tax";

export interface VehicleDocument {
  kind: DocKind;
  number: string;
  expiresOn: string; // ISO date
}

export interface Vehicle {
  id: string;
  registration: string;
  category: VehicleCategory;
  clientId: ClientId;
  homeGeofenceId: string;
  gpsProvider: GpsProvider;
  wheels: number;
  /** e.g. "12 W · 22 KL" or "14 W · 32 ft reefer" */
  bodyLabel: string;
  tankLitres: number;
  driverId: string;
  /** False when the source sheet lists the vehicle but the fleet count is not confirmed. */
  confirmed: boolean;
  hasTemperatureSensor: boolean;
  documents: VehicleDocument[];
  lastServiceOn: string;
  nextServiceKm: number;
  odometerKm: number;
  targetKmpl: number;
  model: string;
}

export interface Driver {
  id: string;
  name: string;
  phoneMasked: string;
  licenceExpiresOn: string;
  joinedOn: string;
  vehicleId: string;
  /** Days present in the last 30. */
  attendanceDays: number;
  /** Simulated absent days, by the same day index. Never a day with a trip. */
  absent?: number[];
  /** Attendance typed in the sheet, by day index (0 = 29 days ago, 29 = today). */
  marks?: Record<number, "P" | "A" | "L">;
}

export type TripStatus = "planned" | "in_transit" | "completed" | "delayed";
export type LegKind = "loaded" | "empty";

/** How we know a leg was loaded: never from GPS alone. */
export type LoadEvidence =
  | "plant_confirmation"
  | "driver_confirmation"
  | "trip_assignment"
  | "gps_only";

export type TripEventKind =
  | "geofence_exit"
  | "geofence_enter"
  | "loading_start"
  | "loading_confirmed"
  | "unloading_confirmed"
  | "stoppage"
  | "route_deviation";

export interface TripEvent {
  at: string; // ISO datetime
  kind: TripEventKind;
  geofenceId?: string;
  source: "gps" | "plant" | "driver" | "system";
  note?: string;
  minutes?: number;
}

export interface TripLeg {
  kind: LegKind;
  fromId: string;
  toId: string;
  km: number;
  evidence: LoadEvidence;
}

export interface Stoppage {
  at: string;
  minutes: number;
  lat: number;
  lng: number;
  /** Inside a known geofence (fuel stop, plant) or unexplained. */
  explained: boolean;
  label: string;
}

export interface Trip {
  id: string;
  vehicleId: string;
  driverId: string;
  routeId: string;
  clientId: ClientId;
  status: TripStatus;
  plannedDeparture: string;
  plannedArrival: string;
  actualDeparture?: string;
  actualArrival?: string;
  /** Estimated arrival for trips still running. */
  eta?: string;
  /** Back at origin (end of the round trip). */
  plannedReturn: string;
  actualReturn?: string;
  /** Simulated outcome times, including the future part of running trips. Use only via services. */
  simulated: { departure: string; arrival: string; returnStart: string; return: string };
  legs: TripLeg[];
  events: TripEvent[];
  stoppages: Stoppage[];
  deviationKm: number;
  gpsKm: number;
  delayMinutes: number;
  delayReason?: string;
  /** True when the reason is proven by records (geofence times, plant log); false = suspected. */
  delayReasonConfirmed?: boolean;
  /** Loaded on the return leg too (crates / backhaul). */
  returnLoaded: boolean;
  /** For tankers: opening/closing odometer typed by the driver. */
  odometerOpen?: number;
  odometerClose?: number;
  loadingWaitMinutes: number;
  unloadingWaitMinutes: number;
  litresLoaded?: number;
}

export interface TempReading {
  at: string;
  celsius: number;
  compressorOn: boolean;
  loaded: boolean;
}

export interface FuelEntry {
  id: string;
  vehicleId: string;
  driverId: string;
  at: string;
  litres: number;
  rate: number;
  amount: number;
  odometerKm: number;
  location: string;
  fullTank: boolean;
  source: "manual" | "excel";
}

export type MaintenanceKind =
  | "Engine oil"
  | "General service"
  | "Tyre"
  | "Battery"
  | "A/C & reefer"
  | "Breakdown";

export interface MaintenanceRecord {
  id: string;
  vehicleId: string;
  on: string;
  kind: MaintenanceKind;
  odometerKm: number;
  cost: number;
  workshop: string;
  note: string;
}

export interface BillingStatementRow {
  rowNo: number;
  vehicleRegistration: string;
  tripDate: string; // yyyy-mm-dd
  statementKm: number;
  route: string;
  reference: string;
}

export type AlertType =
  | "temperature"
  | "delay"
  | "stoppage"
  | "deviation"
  | "low_mileage"
  | "fuel_anomaly"
  | "document"
  | "maintenance"
  | "gps_offline";

export type Severity = "critical" | "warning" | "info";

export interface Alert {
  id: string;
  type: AlertType;
  severity: Severity;
  vehicleId: string;
  at: string;
  title: string;
  detail: string;
  /** Record that proves the alert, e.g. a trip or fuel entry id. */
  sourceId?: string;
}

export type LiveState = "moving" | "idle" | "stopped" | "loading" | "offline";

export interface LivePosition {
  vehicleId: string;
  lat: number;
  lng: number;
  speedKmh: number;
  heading: number;
  ignition: boolean;
  state: LiveState;
  updatedAt: string;
  tripId?: string;
  /** 0..1 progress along the current trip path. */
  progress?: number;
}

/** Ground-truth reefer faults the telemetry simulator plays back. */
export interface TempExcursion {
  vehicleId: string;
  tripId: string;
  start: string;
  minutes: number;
  peakC: number;
  compressorFault: boolean;
}

export interface FleetDataset {
  generatedFor: string; // scenario id
  now: string;
  clients: Client[];
  geofences: Geofence[];
  routes: Route[];
  vehicles: Vehicle[];
  drivers: Driver[];
  trips: Trip[];
  fuel: FuelEntry[];
  maintenance: MaintenanceRecord[];
  excursions: TempExcursion[];
}
