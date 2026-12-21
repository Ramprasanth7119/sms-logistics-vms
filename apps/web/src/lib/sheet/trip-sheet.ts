import type { TripListItem, TripStatusValue } from "@vms/contracts";
import { choiceFields, choiceOf, EXTERNAL } from "./client-choice";
import { dayOf, zonedMidnight } from "@vms/domain";

/**
 * Pure rules of the trips Sheet view: which cells exist, which can be edited, how a typed value
 * becomes a request, how the keyboard moves, and the per-cell saving state. No React in here, so
 * it is unit tested on its own (trip-sheet.test.ts).
 */

export const SHEET_COLUMNS = [
  { key: "date", label: "Date", width: 112, kind: "date" },
  { key: "vehicle", label: "Vehicle", width: 140, kind: "vehicle" },
  { key: "driver", label: "Driver", width: 152, kind: "driver" },
  { key: "from", label: "From", width: 144, kind: "text" },
  { key: "to", label: "To", width: 144, kind: "text" },
  { key: "customer", label: "Client", width: 116, kind: "customer" },
  { key: "lr", label: "LR number", width: 112, kind: "text" },
  { key: "cargo", label: "Cargo", width: 152, kind: "text" },
  { key: "status", label: "Status", width: 112, kind: "readonly" },
] as const;
export type SheetColumn = (typeof SHEET_COLUMNS)[number];
export type ColumnKey = SheetColumn["key"];
export const COLUMN_COUNT = SHEET_COLUMNS.length;
export const SHEET_WIDTH = SHEET_COLUMNS.reduce((n, c) => n + c.width, 0);

// ── What may be edited ──

/** Same set as LATE_EDITABLE on the server: what still changes after the trip is dispatched. */
const LATE_COLUMNS: ReadonlySet<ColumnKey> = new Set(["lr", "cargo"]);
const PLANNING: ReadonlySet<TripStatusValue> = new Set(["draft", "scheduled", "assigned"]);
/** A vehicle can be put on a trip only before it is assigned (a swap has its own screen). */
const ASSIGNABLE: ReadonlySet<TripStatusValue> = new Set(["draft", "scheduled"]);
const CLOSED: ReadonlySet<TripStatusValue> = new Set(["completed", "cancelled", "aborted"]);

export interface SheetPermissions {
  update: boolean;
  assign: boolean;
  customerRead: boolean;
  /** A Trip Desk login: the driver is the vehicle's usual driver and cannot be picked. */
  desk?: boolean;
}

export const ROUTE_ON_TRIP_PAGE = "Change the route from the trip page";

type EditableTrip = Pick<TripListItem, "status" | "stopCount" | "vehicle">;

/** Why a cell cannot be edited (shown as its tooltip), or null when it can. */
export function editBlock(col: ColumnKey, trip: EditableTrip, perms: SheetPermissions): string | null {
  if (col === "status") return "Change the status from the trip page";
  if (!perms.update) return "You cannot edit trips";
  if (CLOSED.has(trip.status)) return "A closed trip cannot be changed";
  if (col === "vehicle" || col === "driver") {
    if (!perms.assign) return "You cannot assign vehicles";
    if (!ASSIGNABLE.has(trip.status)) return "Use Swap vehicle on the trip page";
    if (col === "driver" && perms.desk) return "The driver is the vehicle's usual driver";
    if (col === "driver" && !trip.vehicle) return "Pick the vehicle first";
    return null;
  }
  if (col === "customer" && !perms.customerRead) return "You cannot list customers";
  // The sheet sends only two named stops, so waypoints and stop progress would be lost.
  if ((col === "from" || col === "to") && (trip.stopCount !== 2 || !PLANNING.has(trip.status))) return ROUTE_ON_TRIP_PAGE;
  if (!LATE_COLUMNS.has(col) && !PLANNING.has(trip.status)) return "Fixed once the trip is dispatched";
  return null;
}

// ── Reading a cell ──

export function cellText(col: ColumnKey, t: TripListItem, tz: string): string {
  switch (col) {
    case "date":
      return t.plannedDepartureAt ? dayOf(new Date(t.plannedDepartureAt), tz) : "";
    case "vehicle":
      return t.vehicle?.registrationNumber ?? "";
    case "driver":
      return t.driver?.name ?? "";
    case "from":
      return t.origin.name === "—" ? "" : t.origin.name;
    case "to":
      return t.destination.name === "—" ? "" : t.destination.name;
    case "customer":
      return t.customer?.name ?? "";
    case "lr":
      return t.lrNumber ?? "";
    case "cargo":
      return t.cargoDescription ?? "";
    case "status":
      return t.status;
  }
}

/** The value an editor starts from: ids for pickers, text for the rest. */
export function cellValue(col: ColumnKey, t: TripListItem, tz: string): string {
  if (col === "vehicle") return t.vehicle?.id ?? "";
  if (col === "driver") return t.driver?.id ?? "";
  if (col === "customer") return choiceOf(t);
  return cellText(col, t, tz);
}

// ── Turning an edit into a request ──

export type Commit =
  | { op: "none" }
  | { op: "invalid"; message: string }
  | { op: "patch"; body: Record<string, unknown> }
  | { op: "assign"; body: { vehicleId: string; driverId: string | null } };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NINE_HOURS = 9 * 3_600_000;

/** The departure instant for a new day: keeps the old time of day, or 09:00 when there was none. */
export function departureFor(day: string, previousIso: string | null | undefined, tz: string): string {
  const start = zonedMidnight(day, tz).getTime();
  if (!previousIso) return new Date(start + NINE_HOURS).toISOString();
  const prev = new Date(previousIso);
  const sinceMidnight = prev.getTime() - zonedMidnight(dayOf(prev, tz), tz).getTime();
  return new Date(start + sinceMidnight).toISOString();
}

export const cleanLr = (v: string) => v.replace(/[^\w\-/ ]/g, "").trim().toUpperCase();

/** Validate a typed value and build the request for one cell. Pure: the caller sends it. */
export function buildCommit(col: ColumnKey, input: string, t: TripListItem, tz: string): Commit {
  const value = input.trim();
  if (value === cellValue(col, t, tz).trim()) return { op: "none" };
  switch (col) {
    case "date":
      if (!DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) return { op: "invalid", message: "Enter a date" };
      return { op: "patch", body: { plannedDepartureAt: departureFor(value, t.plannedDepartureAt, tz) } };
    case "lr": {
      const lr = cleanLr(value);
      if (lr === (t.lrNumber ?? "")) return { op: "none" };
      if (lr.length === 1) return { op: "invalid", message: "Enter the full LR number" };
      return { op: "patch", body: { lrNumber: lr || null } };
    }
    case "cargo":
      if (value.length > 300) return { op: "invalid", message: "Keep the cargo under 300 characters" };
      return { op: "patch", body: { cargoDescription: value || null } };
    case "customer":
      // 3PL only flags the trip (its customer, if any, stays); a client sets the customer and clears the flag.
      if (value === EXTERNAL) return { op: "patch", body: { thirdParty: true } };
      return { op: "patch", body: value ? { customerId: value, thirdParty: false } : { customerId: null, thirdParty: false } };
    case "from":
    case "to": {
      if (value.length < 2 || value.length > 120) return { op: "invalid", message: "Enter the place (2 to 120 characters)" };
      const from = col === "from" ? value : t.origin.name;
      const to = col === "to" ? value : t.destination.name;
      return { op: "patch", body: { stops: [{ kind: "pickup", name: from }, { kind: "drop", name: to }] } };
    }
    case "vehicle":
      if (!value) return { op: "invalid", message: "Unassign the vehicle from the trip page" };
      return { op: "assign", body: { vehicleId: value, driverId: t.driver?.id ?? null } };
    case "driver":
      if (!t.vehicle) return { op: "invalid", message: "Pick the vehicle first" };
      if (!value) return { op: "invalid", message: "A trip needs a driver" };
      return { op: "assign", body: { vehicleId: t.vehicle.id, driverId: value } };
    case "status":
      return { op: "invalid", message: "Change the status from the trip page" };
  }
}

// ── The new row at the top ──

export interface NewRowDraft {
  date: string;
  vehicleId: string;
  driverId: string;
  from: string;
  to: string;
  customerId: string;
  lr: string;
  cargo: string;
  vendorId: string;
}

export const emptyDraft = (today: string, vendorId = ""): NewRowDraft => ({ date: today, vehicleId: "", driverId: "", from: "", to: "", customerId: "", lr: "", cargo: "", vendorId });

/** The draft with one cell changed. A different vehicle clears the driver. */
export function patchDraft(d: NewRowDraft, col: ColumnKey, value: string): NewRowDraft {
  switch (col) {
    case "date":
    case "from":
    case "to":
    case "lr":
    case "cargo":
      return { ...d, [col]: value };
    case "vehicle":
      return { ...d, vehicleId: value, driverId: value === d.vehicleId ? d.driverId : "" };
    case "driver":
      return { ...d, driverId: value };
    case "customer":
      return { ...d, customerId: value };
    default:
      return d;
  }
}

/** What is still missing before the new row can be created (empty when it can). */
export function draftIssues(d: NewRowDraft, desk = false): string[] {
  const issues: string[] = [];
  if (!d.vendorId && !desk) issues.push("vendor");
  if (!DAY.test(d.date)) issues.push("date");
  if (d.from.trim().length < 2) issues.push("from");
  if (d.to.trim().length < 2) issues.push("to");
  if (d.lr && cleanLr(d.lr).length === 1) issues.push("lr");
  if (d.driverId && !d.vehicleId) issues.push("vehicle");
  return issues;
}

/** The POST /trips body of a draft (the contract's tripInput). */
export function draftToInput(d: NewRowDraft, tz: string): Record<string, unknown> {
  const lr = cleanLr(d.lr);
  return {
    // The server picks the owner for a Trip Desk (the chosen truck's owner).
    vendorId: d.vendorId || undefined,
    ...choiceFields(d.customerId),
    plannedDepartureAt: departureFor(d.date, null, tz),
    lrNumber: lr || null,
    cargoDescription: d.cargo.trim() || null,
    stops: [
      { kind: "pickup", name: d.from.trim() },
      { kind: "drop", name: d.to.trim() },
    ],
    vehicleId: d.vehicleId || null,
    driverId: d.vehicleId ? d.driverId || null : null,
  };
}

// ── Keyboard ──

export interface Pos {
  row: number;
  col: number;
}

export type NavKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Tab" | "Enter" | "Home" | "End";

/**
 * Where the active cell goes for a key. Arrows stop at the edge; Tab and Shift+Tab run along the
 * row and wrap to the next or previous row; Enter goes down (Shift+Enter up), as in a sheet.
 */
export function move(pos: Pos, key: NavKey, shift: boolean, rows: number, cols: number): Pos {
  if (rows <= 0 || cols <= 0) return pos;
  const clamp = (n: number, max: number) => Math.max(0, Math.min(max - 1, n));
  let { row, col } = pos;
  switch (key) {
    case "ArrowUp":
      row -= 1;
      break;
    case "ArrowDown":
      row += 1;
      break;
    case "ArrowLeft":
      col -= 1;
      break;
    case "ArrowRight":
      col += 1;
      break;
    case "Home":
      col = 0;
      break;
    case "End":
      col = cols - 1;
      break;
    case "Enter":
      row += shift ? -1 : 1;
      break;
    case "Tab":
      col += shift ? -1 : 1;
      if (col >= cols) {
        if (row >= rows - 1) return pos;
        col = 0;
        row += 1;
      } else if (col < 0) {
        if (row <= 0) return pos;
        col = cols - 1;
        row -= 1;
      }
      break;
  }
  return { row: clamp(row, rows), col: clamp(col, cols) };
}

// ── Per-cell saving state ──

/** `typed` is what the user entered (an id for pickers), `shown` its label; a failed cell keeps both so the edit can be corrected and retried. */
export type CellState = { status: "saving"; shown: string; typed: string } | { status: "saved" } | { status: "error"; message: string; shown: string; typed: string };
export type CellStates = Readonly<Record<string, CellState>>;
export const cellId = (tripId: string, col: ColumnKey) => `${tripId}:${col}`;

export type CellAction =
  | { type: "saving"; id: string; shown: string; typed: string }
  | { type: "saved"; id: string }
  | { type: "failed"; id: string; message: string; shown: string; typed: string }
  | { type: "clear"; id: string };

/** Saving shows the typed value at once; saved is a brief tick; failed keeps the typed value with the message, so editing the cell again starts from it. */
export function cellReducer(state: CellStates, a: CellAction): CellStates {
  if (a.type === "clear") {
    if (!(a.id in state)) return state;
    const { [a.id]: _gone, ...rest } = state;
    return rest;
  }
  const next: CellState =
    a.type === "saving" ? { status: "saving", shown: a.shown, typed: a.typed } : a.type === "saved" ? { status: "saved" } : { status: "error", message: a.message, shown: a.shown, typed: a.typed };
  return { ...state, [a.id]: next };
}
