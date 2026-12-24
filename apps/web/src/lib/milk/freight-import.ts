import type { Trip, Vehicle } from "./types";
import { Rng } from "./random";
import { routeById } from "./routes";
import type { MilkRates } from "./settings";
import { cellText, findHeader, isRealDate, normReg, toIsoDate, toNumber, type ImportResult, type ImportRow, type SheetRows } from "./sheet";

export interface FreightEntry {
  tripId: string;
  vehicleId: string;
  date: string;
  amount: number;
  billNo: string;
}

export const FREIGHT_HEADERS = ["Vehicle number", "Trip date (dd-mm-yyyy)", "Freight amount (₹)", "Route", "Bill number"];

const NAMES = {
  vehicle: ["vehicle number", "vehicle no", "vehicle no.", "vehicle", "truck no", "truck", "reg no"],
  date: ["trip date (dd-mm-yyyy)", "trip date", "date", "loading date", "bill date"],
  amount: ["freight amount (₹)", "freight amount", "freight", "freight income", "amount", "income", "bill amount"],
  route: ["route", "from - to", "route name"],
  bill: ["bill number", "bill no", "bill no.", "invoice number", "invoice no", "lr number", "lr no"],
};

const istDay = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 10);
const num = (n: number) => Math.round(n).toLocaleString("en-IN");

function completed(trips: Trip[], vehicles: Vehicle[]): Trip[] {
  const ids = new Set(vehicles.map((v) => v.id));
  return trips.filter((t) => t.actualReturn && t.actualDeparture && ids.has(t.vehicleId));
}

/** Match each freight line to one completed trip by vehicle and trip date. Lines without a trip are skipped with a reason. */
export function checkFreightSheet(sheet: SheetRows, ctx: { vehicles: Vehicle[]; trips: Trip[]; existing: Record<string, FreightEntry> }): ImportResult<FreightEntry> {
  const head = findHeader(sheet, NAMES, ["vehicle", "date", "amount"]);
  if (!head) return { rows: [], fatal: "The column names were not found. The sheet needs Vehicle number, Trip date and Freight amount. Download the template to see the format." };
  const byReg = new Map(ctx.vehicles.map((v) => [normReg(v.registration), v]));
  const tripsOn = new Map<string, Trip[]>();
  for (const t of completed(ctx.trips, ctx.vehicles)) {
    const k = `${t.vehicleId}|${istDay(t.actualDeparture!)}`;
    tripsOn.set(k, [...(tripsOn.get(k) ?? []), t]);
  }
  const used = new Set<string>();
  const bills = new Set<string>();
  const rows: ImportRow<FreightEntry>[] = [];
  for (let i = head.index + 1; i < sheet.length; i++) {
    const cells = sheet[i] ?? [];
    if (cells.every((c) => !cellText(c))) continue;
    const get = (k: keyof typeof NAMES) => (head.cols[k] === undefined ? undefined : cells[head.cols[k]!]);
    const notes: string[] = [];
    const regText = cellText(get("vehicle"));
    const v = byReg.get(normReg(regText));
    const date = toIsoDate(get("date"));
    const dateOk = date !== null && isRealDate(date);
    const amount = toNumber(get("amount"));
    const billNo = cellText(get("bill"));
    if (!regText) notes.push("Vehicle number is missing.");
    else if (!v) notes.push("Vehicle is not in the fleet.");
    if (!dateOk) notes.push("Date is missing or not valid.");
    if (amount === null || amount <= 0) notes.push("Freight amount must be more than 0.");
    const base = { row: i + 1, vehicle: v?.registration ?? (regText || "—"), date: dateOk ? date! : cellText(get("date")) || "—" };
    if (notes.length || !v || !dateOk) {
      rows.push({ ...base, status: "skip", notes });
      continue;
    }
    if (billNo && bills.has(billNo.toUpperCase())) {
      rows.push({ ...base, status: "skip", notes: [`Bill ${billNo} is in the sheet twice.`] });
      continue;
    }
    const day = tripsOn.get(`${v.id}|${date}`) ?? [];
    const trip = day.find((t) => !used.has(t.id));
    if (!trip) {
      rows.push({ ...base, status: "skip", notes: [day.length ? "This trip already has a freight line in the sheet." : "No completed trip for this vehicle on this date."] });
      continue;
    }
    used.add(trip.id);
    if (billNo) bills.add(billNo.toUpperCase());
    const old = ctx.existing[trip.id];
    if (old && old.amount !== Math.round(amount!)) notes.push(`Replaces the earlier amount of ₹${num(old.amount)}.`);
    rows.push({ ...base, status: notes.length ? "check" : "ok", notes, value: { tripId: trip.id, vehicleId: v.id, date: date!, amount: Math.round(amount!), billNo } });
  }
  return rows.length ? { rows } : { rows, fatal: "The sheet has column names but no entries." };
}

/** A sample freight sheet for this demo fleet. `problems` adds lines with typical mistakes and leaves some trips out. */
export function sampleFreightSheet(vehicles: Vehicle[], trips: Trip[], s: MilkRates, opts: { count?: number; problems: boolean }): SheetRows {
  type Line = (string | number)[];
  const rng = new Rng("freight-sample");
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  const dmy = (iso: string) => istDay(iso).split("-").reverse().join("-");
  const out: Line[] = [];
  for (const t of completed(trips, vehicles).sort((a, b) => a.actualDeparture!.localeCompare(b.actualDeparture!))) {
    if (opts.count !== undefined && out.length >= opts.count) break;
    const factor = rng.range(0.94, 1.12);
    if (opts.problems && rng.range(0, 1) < 0.08) continue; // bill not received yet
    const v = byId.get(t.vehicleId)!;
    const km = t.legs.filter((l) => l.kind === "loaded").reduce((sum, l) => sum + l.km, 0);
    const perKm = v.category === "tanker" ? s.assumedRateTankerPerKm : s.assumedRateAcPerKm;
    out.push([v.registration, dmy(t.actualDeparture!), Math.round((km * perKm * factor) / 50) * 50, routeById(t.routeId).name, `FB-${String(out.length + 1).padStart(4, "0")}`]);
  }
  const [a, b, c] = out;
  if (opts.problems && a && b && c) {
    out.push([...a]); // the same bill twice
    out.push([b[0]!, "01-01-2025", b[2]!, b[3]!, "FB-9001"]); // no trip that day
    out.push([c[0]!, c[1]!, 0, c[3]!, "FB-9002"]); // amount not filled
    out.push(["TN 00 XX 0000", c[1]!, c[2]!, c[3]!, "FB-9003"]); // not our vehicle
  }
  return [FREIGHT_HEADERS, ...out];
}
