import { z } from "zod";
import { uuid } from "./common";

/**
 * Excel import wizard: inspect a workbook (sheets, columns, sample rows, suggested mapping) →
 * validate with the reviewed mapping (nothing saved) → commit the selected rows after confirmation.
 * The file is sent with each step and never stored; only committed rows become VMS records.
 */

export const IMPORT_DATASETS = ["bookings", "indents", "trucks", "fuel", "expenses", "rates"] as const;
export type ImportDataset = (typeof IMPORT_DATASETS)[number];

export interface ImportFieldDef {
  /** Internal key; for the booking, indent and truck sheets it is the header the importer reads. */
  key: string;
  label: string;
  /** Needs a column and a value on every row. */
  required?: boolean;
  /** Normalized header names (lowercase letters and digits) that map here automatically. */
  aliases: string[];
  hint?: string;
}

export interface ImportDatasetDef {
  key: ImportDataset;
  label: string;
  description: string;
  /** Where the records appear after the import. */
  appearsIn: string[];
  /** False: the layout is read as is (the rate card), so there is no column mapping. */
  mappable: boolean;
  fields: ImportFieldDef[];
}

const f = (key: string, label: string, aliases: string[] = [], extra: Partial<ImportFieldDef> = {}): ImportFieldDef => ({ key, label, aliases: [key, ...aliases], ...extra });

export const IMPORT_DATASET_DEFS: ImportDatasetDef[] = [
  {
    key: "bookings",
    label: "Bookings (Today Booking)",
    description: "One row per trip: LR, consignor, origin → destination, vehicle, freight and charges. Trips, freight income, trip charges and trip advances are created.",
    appearsIn: ["Trips", "Daily board", "Expenses & income", "Advances", "Dashboard", "Reports"],
    mappable: true,
    fields: [
      f("date", "Date", ["bookingdate", "tripdate", "loadingdate"], { required: true }),
      f("vehicleno", "Vehicle number", ["vehiclenumber", "vehicle", "truckno", "lorryno", "regno", "registrationnumber"], { required: true }),
      f("tripno", "Trip number", ["tripnumber", "sno"]),
      f("lrno", "LR number", ["lr", "lrnumber", "lorryreceipt"]),
      f("shipmentid", "Shipment ID", ["shipment"]),
      f("consignor", "Consignor", ["customer", "fromparty"]),
      f("consignee", "Consignee", []),
      f("origin", "Origin", ["from", "source", "loadingpoint"]),
      f("destination", "Destination", ["to", "unloadingpoint", "dest"]),
      f("ownmarketvehicle", "Own / market vehicle", ["ownmarket", "vehiclecategory"]),
      f("vendorname", "Vendor name", ["vendor", "transporter"]),
      f("vendorfreight", "Vendor freight", ["marketfreight", "hirecharges"]),
      f("drivername", "Driver name", ["driver"]),
      f("mobileno", "Driver mobile", ["mobile", "mobilenumber", "drivermobile", "phone"]),
      f("freightamount", "Freight amount", ["freight", "totalfreight", "amount"]),
      f("tripadvance", "Trip advance", ["advance"]),
      f("tollcharges", "Toll charges", ["toll"]),
      f("dieselcharges", "Diesel charges", ["diesel", "fuelcharges"]),
      f("loadingcharges", "Loading charges", ["loading"]),
      f("unloadingcharges", "Unloading charges", ["unloading"]),
      f("commssion", "Commission", ["commission"]),
      f("product", "Product", ["material", "goods"]),
      f("actualweight", "Actual weight", ["weight"]),
      f("vertical", "Vertical", []),
      f("modeofcustomer", "Mode of customer", []),
    ],
  },
  {
    key: "indents",
    label: "Indents (Indent sheet)",
    description: "MRF loads. PLACED rows become loads assigned to the vehicle; PENDING rows wait for a vehicle.",
    appearsIn: ["Trips", "Daily board", "Dashboard"],
    mappable: true,
    fields: [
      f("indentdate", "Indent date", ["date"], { required: true }),
      f("type", "Type", ["indenttype"]),
      f("origin", "Origin", ["from", "source"], { required: true }),
      f("destination", "Destination", ["to"], { required: true }),
      f("vehicleno", "Vehicle number", ["vehiclenumber", "vehicle", "truckno"]),
      f("drivername", "Driver name", ["driver"]),
      f("mobilenumber", "Driver mobile", ["mobile", "mobileno", "phone"]),
      f("status", "Status", ["indentstatus"]),
    ],
  },
  {
    key: "trucks",
    label: "Trucks and default drivers",
    description: "Vehicle number, driver name and mobile. New trucks and drivers are created; a different driver for a truck ends the old assignment.",
    appearsIn: ["Vehicles", "Vehicle 360", "Drivers", "Daily board"],
    mappable: true,
    fields: [
      f("vehiclenumber", "Vehicle number", ["vehicleno", "vehicle", "truckno", "regno", "registrationnumber"], { required: true }),
      f("drivername", "Driver name", ["driver"]),
      f("mobilenumber", "Driver mobile", ["mobile", "mobileno", "phone", "drivermobile"]),
    ],
  },
  {
    key: "fuel",
    label: "Diesel / fuel fills",
    description: "One row per fill. Saved as fuel records (pending approval) for the vehicle; the trip under way at the time is linked.",
    appearsIn: ["Fuel & mileage", "Vehicle 360", "Dashboard", "Reports"],
    mappable: true,
    fields: [
      f("vehicle", "Vehicle number", ["vehicleno", "vehiclenumber", "truckno", "regno"], { required: true }),
      f("date", "Date", ["filldate", "filledon", "billdate", "filledat"], { required: true }),
      f("time", "Time", ["filltime"]),
      f("litres", "Litres", ["liters", "ltrs", "qty", "quantity", "dieselliters", "dieselltrs", "dieselqty"], { required: true }),
      f("totalcost", "Amount (₹)", ["amount", "cost", "total", "dieselcharges", "dieselamount", "fuelamount"]),
      f("price", "Price per litre", ["rate", "priceperlitre", "rateperlitre", "dieselrate"]),
      f("odometer", "Odometer (km)", ["km", "odometerkm", "kmreading", "openingkm", "odo"]),
      f("billno", "Bill number", ["billnumber", "bill", "invoiceno", "receiptno"]),
      f("station", "Fuel station", ["bunk", "pump", "stationname", "petrolbunk"]),
    ],
  },
  {
    key: "expenses",
    label: "Expenses (toll, repairs, other costs)",
    description: "One row per expense with its category (Toll, Repairs, Parking…). Posted to finance when you may post, otherwise sent for approval.",
    appearsIn: ["Expenses & income", "Vehicle 360", "Dashboard", "Reports"],
    mappable: true,
    fields: [
      f("date", "Date", ["expensedate", "entrydate", "billdate"], { required: true }),
      f("category", "Category", ["expensetype", "type", "head", "expensehead"], { required: true, hint: "Matched to a VMS expense category by name, e.g. Toll, Repairs, Parking" }),
      f("amount", "Amount (₹)", ["total", "value", "expenseamount"], { required: true }),
      f("vehicle", "Vehicle number", ["vehicleno", "vehiclenumber", "truckno", "regno"]),
      f("description", "Description", ["details", "narration", "remarks", "particulars"]),
      f("reference", "Reference / bill no.", ["billno", "billnumber", "ref", "receiptno", "voucherno"]),
    ],
  },
  {
    key: "rates",
    label: "Freight rate card (FG Freight)",
    description: "Source, destination, total freight, loading, unloading and market freight per lane. The layout is read as is.",
    appearsIn: ["Rate card", "Daily board (freight when blank)", "Freight check"],
    mappable: false,
    fields: [],
  },
];

export const importInspectRequest = z.object({
  fileName: z.string().trim().min(1).max(200),
  /** The workbook, base64 encoded (≤ 3 MB: the request must stay under the 4.5 MB hosting limit). */
  contentBase64: z.string().min(1).max(4_300_000),
});
export type ImportInspectRequest = z.infer<typeof importInspectRequest>;

export interface ImportSheetPreview {
  name: string;
  /** Data rows under the header. */
  rowCount: number;
  headerRow: number;
  columns: { index: number; header: string; samples: string[] }[];
  sample: { row: number; cells: string[] }[];
  suggestion: { dataset: ImportDataset | null; score: number; mapping: Record<string, number> };
}

export interface ImportInspectResult {
  fileName: string;
  sizeBytes: number;
  sheets: ImportSheetPreview[];
}

export const importRunRequest = importInspectRequest.extend({
  sheetName: z.string().min(1).max(120),
  dataset: z.enum(IMPORT_DATASETS),
  /** VMS field key → column index of the sheet (unmapped columns are ignored). */
  mapping: z.record(z.string().max(40), z.number().int().min(0).max(500)).default({}),
  /** Sheet row numbers to include (default: every data row). */
  rows: z.array(z.number().int().min(1)).max(20_000).optional(),
  /** validate: nothing saved. commit: saved, needs `confirm: true`. */
  mode: z.enum(["validate", "commit"]),
  confirm: z.boolean().optional(),
  /** Expenses without a vehicle are booked to this fleet. */
  vendorId: uuid.optional(),
  /** Rate card: the customer and the date the rates apply from when the sheet does not say. */
  customerId: uuid.optional(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type ImportRunRequest = z.infer<typeof importRunRequest>;

export type ImportRowOutcome = "created" | "updated" | "unchanged" | "invalid" | "duplicate" | "failed";

export interface ImportRunRow {
  row: number;
  outcome: ImportRowOutcome;
  message: string;
}

export interface ImportRunResult {
  /** The logged import attempt (commit only). */
  runId: string | null;
  dataset: ImportDataset;
  sheetName: string;
  fileName: string;
  mode: "validate" | "commit";
  /** preview (validate) · success · partial (some rows failed) · failed (nothing saved). */
  status: "preview" | "success" | "partial" | "failed";
  counts: { total: number; valid: number; invalid: number; duplicate: number; created: number; updated: number; unchanged: number; failed: number };
  rows: ImportRunRow[];
  /** Required fields without a column. */
  missingRequired: string[];
  ignoredColumns: string[];
  message: string | null;
}

export interface ImportRunListItem {
  id: string;
  dataset: string;
  fileName: string;
  sheetName: string | null;
  status: "success" | "partial" | "failed";
  counts: Partial<ImportRunResult["counts"]> & { created?: number; updated?: number; unchanged?: number; skipped?: number };
  importedBy: string | null;
  importedAt: string;
  message: string | null;
}
