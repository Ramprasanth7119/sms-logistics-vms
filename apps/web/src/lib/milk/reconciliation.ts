/**
 * Shreeja billing reconciliation: match the dairy's km statement to GPS trip
 * records by vehicle + date, then flag differences for an admin to review.
 * Nothing here changes any record.
 */
import type { BillingStatementRow, Trip, Vehicle } from "./types";
import { Rng, round } from "./random";
import { routeById } from "./routes";
import { cellText, findHeader, toIsoDate, toNumber, type SheetRows } from "./sheet";

export type ReconOutcome =
  | "matched"
  | "over_billed"
  | "under_billed"
  | "duplicate_billing"
  | "missing_in_statement"
  | "no_gps_trip";

export interface ReconLine {
  key: string;
  outcome: ReconOutcome;
  vehicleRegistration: string;
  date: string;
  tripId?: string;
  route?: string;
  gpsKm?: number;
  odometerKm?: number;
  statementKm?: number;
  statementRowNo?: number;
  /** Statement km − GPS km. Positive = billed more than driven. */
  diffKm?: number;
  diffPct?: number;
  note: string;
}

export interface ReconOptions {
  tolerancePct: number;
  toleranceKm: number;
  dateWindowDays: number;
}

function tripDate(t: Trip): string {
  const ms = Date.parse(t.actualDeparture ?? t.plannedDeparture) + 5.5 * 3_600_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function dayDiff(a: string, b: string): number {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

export function reconcile(
  statement: BillingStatementRow[],
  trips: Trip[],
  vehicles: Vehicle[],
  opts: ReconOptions,
): ReconLine[] {
  const regOf = new Map(vehicles.map((v) => [v.id, v.registration]));
  const norm = (r: string) => r.replace(/[\s-]/g, "").toUpperCase();
  const gpsTrips = trips.filter((t) => t.actualReturn);
  const used = new Set<string>();
  const lines: ReconLine[] = [];
  const seenBilling = new Map<string, number>();

  for (const row of [...statement].sort((a, b) => a.rowNo - b.rowNo)) {
    const reg = norm(row.vehicleRegistration);
    const dupKey = `${reg}|${row.tripDate}|${row.statementKm}`;
    const firstRow = seenBilling.get(dupKey);
    if (firstRow !== undefined) {
      lines.push({
        key: `S${row.rowNo}`,
        outcome: "duplicate_billing",
        vehicleRegistration: row.vehicleRegistration,
        date: row.tripDate,
        statementKm: row.statementKm,
        statementRowNo: row.rowNo,
        route: row.route,
        note: `Same vehicle, date and km as statement row ${firstRow}.`,
      });
      continue;
    }
    seenBilling.set(dupKey, row.rowNo);

    // Closest unused GPS trip for this vehicle inside the date window.
    const candidates = gpsTrips
      .filter((t) => !used.has(t.id) && norm(regOf.get(t.vehicleId) ?? "") === reg && dayDiff(tripDate(t), row.tripDate) <= opts.dateWindowDays)
      .sort((a, b) => dayDiff(tripDate(a), row.tripDate) - dayDiff(tripDate(b), row.tripDate) || Math.abs(a.gpsKm - row.statementKm) - Math.abs(b.gpsKm - row.statementKm));
    const trip = candidates[0];
    if (!trip) {
      lines.push({
        key: `S${row.rowNo}`,
        outcome: "no_gps_trip",
        vehicleRegistration: row.vehicleRegistration,
        date: row.tripDate,
        statementKm: row.statementKm,
        statementRowNo: row.rowNo,
        route: row.route,
        note: "Billed, but no GPS trip for this vehicle within the date window.",
      });
      continue;
    }
    used.add(trip.id);
    const diffKm = round(row.statementKm - trip.gpsKm, 0);
    const diffPct = round((diffKm / trip.gpsKm) * 100, 1);
    const allowed = Math.max(opts.toleranceKm, (opts.tolerancePct / 100) * trip.gpsKm);
    const outcome: ReconOutcome = Math.abs(diffKm) <= allowed ? "matched" : diffKm > 0 ? "over_billed" : "under_billed";
    lines.push({
      key: `S${row.rowNo}`,
      outcome,
      vehicleRegistration: row.vehicleRegistration,
      date: row.tripDate,
      tripId: trip.id,
      route: routeById(trip.routeId).name,
      gpsKm: trip.gpsKm,
      odometerKm: trip.odometerOpen !== undefined && trip.odometerClose !== undefined ? trip.odometerClose - trip.odometerOpen : undefined,
      statementKm: row.statementKm,
      statementRowNo: row.rowNo,
      diffKm,
      diffPct,
      note:
        outcome === "matched"
          ? `Within tolerance (±${round(allowed, 0)} km).`
          : outcome === "over_billed"
            ? `Statement is ${diffKm} km more than GPS (allowed ±${round(allowed, 0)} km).`
            : `Statement is ${Math.abs(diffKm)} km less than GPS: possible short billing.`,
    });
  }

  for (const t of gpsTrips) {
    if (used.has(t.id)) continue;
    lines.push({
      key: `G${t.id}`,
      outcome: "missing_in_statement",
      vehicleRegistration: regOf.get(t.vehicleId) ?? t.vehicleId,
      date: tripDate(t),
      tripId: t.id,
      route: routeById(t.routeId).name,
      gpsKm: t.gpsKm,
      odometerKm: t.odometerOpen !== undefined && t.odometerClose !== undefined ? t.odometerClose - t.odometerOpen : undefined,
      note: "Completed GPS trip with no line in the statement: not billed.",
    });
  }
  return lines.sort((a, b) => a.date.localeCompare(b.date) || a.vehicleRegistration.localeCompare(b.vehicleRegistration));
}

export function reconSummary(lines: ReconLine[]) {
  const count = (o: ReconOutcome) => lines.filter((l) => l.outcome === o).length;
  const overKm = lines.filter((l) => l.outcome === "over_billed").reduce((s, l) => s + (l.diffKm ?? 0), 0);
  const underKm = lines.filter((l) => l.outcome === "under_billed").reduce((s, l) => s + Math.abs(l.diffKm ?? 0), 0);
  const missingKm = lines.filter((l) => l.outcome === "missing_in_statement").reduce((s, l) => s + (l.gpsKm ?? 0), 0);
  const dupKm = lines.filter((l) => l.outcome === "duplicate_billing").reduce((s, l) => s + (l.statementKm ?? 0), 0);
  return {
    total: lines.length,
    matched: count("matched"),
    over: count("over_billed"),
    under: count("under_billed"),
    duplicate: count("duplicate_billing"),
    missing: count("missing_in_statement"),
    noGps: count("no_gps_trip"),
    overKm: round(overKm, 0),
    underKm: round(underKm, 0),
    missingKm: round(missingKm, 0),
    dupKm: round(dupKm, 0),
  };
}

/**
 * Demo statement as the dairy might send it, built from the GPS trips of the
 * period with known discrepancies planted so the demo has something to find.
 */
export function demoStatement(trips: Trip[], vehicles: Vehicle[]): BillingStatementRow[] {
  const rng = new Rng("shreeja-statement-v1");
  const regOf = new Map(vehicles.map((v) => [v.id, v.registration]));
  const done = trips.filter((t) => t.actualReturn).sort((a, b) => a.plannedDeparture.localeCompare(b.plannedDeparture));
  const rows: BillingStatementRow[] = [];
  let rowNo = 0;
  done.forEach((t, i) => {
    // Plant 3 trips that never made it into the statement.
    if (i % 23 === 11 && i < 80) return;
    rowNo += 1;
    let km = round(t.gpsKm * rng.range(0.99, 1.012), 0);
    if (i % 23 === 5) km = round(t.gpsKm * rng.range(1.07, 1.12), 0); // over-billed
    if (i % 29 === 8) km = round(t.gpsKm * rng.range(0.86, 0.92), 0); // under-billed
    const row: BillingStatementRow = {
      rowNo,
      vehicleRegistration: regOf.get(t.vehicleId) ?? t.vehicleId,
      tripDate: tripDate(t),
      statementKm: km,
      route: routeById(t.routeId).name,
      reference: `SHR/${tripDate(t).slice(5).replace("-", "")}/${String(rowNo).padStart(4, "0")}`,
    };
    rows.push(row);
    if (i % 67 === 14) {
      rowNo += 1;
      rows.push({ ...row, rowNo, reference: `${row.reference}-A` }); // duplicate billing
    }
  });
  // A billed trip that GPS never saw.
  const anyTanker = vehicles.find((v) => v.category === "tanker");
  if (anyTanker && rows.length > 0) {
    rowNo += 1;
    const d = rows[Math.floor(rows.length / 2)]!.tripDate;
    rows.push({ rowNo, vehicleRegistration: anyTanker.registration, tripDate: d, statementKm: 412, route: "Kuppam → Krishnagiri", reference: `SHR/${d.slice(5).replace("-", "")}/X${rowNo}` });
  }
  return rows;
}

export const STATEMENT_HEADERS = ["Row", "Vehicle No", "Trip Date (yyyy-mm-dd)", "Route", "Statement KM", "Reference"];

const HEADERS = {
  vehicle: ["vehicle", "vehicle no", "vehicle number", "vehicle no.", "truck", "truck no", "tanker", "reg no", "registration"],
  date: ["date", "trip date", "trip date (yyyy-mm-dd)", "trip dt", "dispatch date"],
  km: ["km", "kms", "statement km", "statement kms", "distance", "distance (km)", "billed km"],
  route: ["route", "from - to", "route name"],
  reference: ["reference", "ref", "ref no", "bill no", "trip ref"],
  row: ["row", "s.no", "sno", "sl no", "#"],
};

export interface ParsedStatement {
  rows: BillingStatementRow[];
  errors: string[];
  /** Nothing in the file can be used. */
  fatal?: string;
}

/** Read an uploaded statement sheet. Never throws: problems come back as errors. */
export function parseStatement(sheet: SheetRows): ParsedStatement {
  const errors: string[] = [];
  const head = findHeader(sheet, HEADERS, ["vehicle", "date", "km"]);
  if (!head) return { rows: [], errors, fatal: "No header row found. The sheet needs columns for Vehicle No, Trip Date and Statement KM (download the template)." };
  const rows: BillingStatementRow[] = [];
  let seq = 0;
  for (let i = head.index + 1; i < sheet.length; i++) {
    const cells = sheet[i] ?? [];
    const get = (k: keyof typeof HEADERS) => (head.cols[k] === undefined ? undefined : cells[head.cols[k]!]);
    const vehicle = cellText(get("vehicle"));
    const dateRaw = get("date");
    const kmRaw = get("km");
    if (!vehicle && !cellText(dateRaw) && !cellText(kmRaw)) continue;
    seq += 1;
    const date = toIsoDate(dateRaw);
    const km = toNumber(kmRaw);
    const problems: string[] = [];
    if (!vehicle) problems.push("vehicle number is missing");
    if (!date) problems.push(`date "${cellText(dateRaw)}" is not a valid date`);
    if (km === null || km <= 0) problems.push(`km "${cellText(kmRaw)}" is not a positive number`);
    if (problems.length) {
      errors.push(`Row ${i + 1}: ${problems.join("; ")}.`);
      continue;
    }
    const rowNo = toNumber(get("row"));
    rows.push({ rowNo: rowNo && rowNo > 0 ? Math.round(rowNo) : seq, vehicleRegistration: vehicle, tripDate: date!, statementKm: Math.round(km! * 10) / 10, route: cellText(get("route")), reference: cellText(get("reference")) });
  }
  if (rows.length === 0) return { rows, errors, fatal: errors.length ? "No valid rows: every row had a problem." : "The sheet has a header row but no data rows." };
  // Row numbers must be unique for duplicate detection to report correctly.
  if (new Set(rows.map((r) => r.rowNo)).size !== rows.length) rows.forEach((r, i) => (r.rowNo = i + 1));
  return { rows, errors };
}
