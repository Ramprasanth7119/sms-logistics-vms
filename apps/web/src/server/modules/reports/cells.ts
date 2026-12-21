// One value of a report as an Excel cell or as CSV text. Times are Indian wall-clock time in both.
import type { ReportColumn } from "@vms/contracts";
import { dateTimeCell } from "../exports/sheet";

type Value = string | number | null | undefined;

/** Heading rows put a name (a bunk, "Station 5") in a time column: only real instants are converted. */
const isInstant = (v: Value): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v);

export function reportCell(type: ReportColumn["type"], v: Value): string | number | Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (type === "money" || type === "number" || type === "percent" || type === "km") return Number(v);
  if (type === "date" && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00Z`);
  if (type === "datetime" && isInstant(v)) return dateTimeCell(v) ?? v;
  return v;
}

/** "2026-12-19 00:00" for a time (Excel reads it as a date), everything else unchanged. */
export function reportCsvValue(type: ReportColumn["type"], v: Value): Value {
  if (type !== "datetime" || !isInstant(v)) return v;
  return dateTimeCell(v)?.toISOString().slice(0, 16).replace("T", " ") ?? v;
}
