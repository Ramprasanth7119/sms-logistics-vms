// The shared sheet builder for list exports: one header row (bold, frozen), column widths, money as
// real numbers shown as ₹ with two decimals, dates as dd-mm-yyyy in IST. Pure (no database, no
// request), so it is unit-tested on its own.
import { fixed } from "@vms/domain";
import ExcelJS from "exceljs";

export type SheetColumnType = "text" | "money" | "number" | "date" | "datetime" | "bool";

export interface SheetColumn<T> {
  header: string;
  type?: SheetColumnType;
  /** Cell width in characters; defaults to the header length, at least 12. */
  width?: number;
  value: (row: T) => string | number | boolean | null | undefined;
}

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const MONEY_FORMAT = '"₹"#,##0.00';
export const DATE_FORMAT = "dd-mm-yyyy";
export const DATETIME_FORMAT = "dd-mm-yyyy hh:mm";

const IST_OFFSET_MS = 330 * 60_000;

/** A decimal string as an Excel number: normalised to two decimals as text first, so nothing is summed or drifts. */
export function moneyCell(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  try {
    const n = Number(fixed(String(v), 2));
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** "2026-12-17" as an Excel date (midnight, no zone shift). */
export function dateCell(v: string | null | undefined): Date | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const d = new Date(`${v.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** An instant as IST wall-clock time. Excel has no time zones, so the shifted time is written as if UTC. */
export function dateTimeCell(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = typeof v === "string" ? new Date(v) : v;
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + IST_OFFSET_MS);
}

function cell(type: SheetColumnType, v: string | number | boolean | null | undefined): ExcelJS.CellValue {
  if (v === null || v === undefined || v === "") return null;
  // "No data", said in the file rather than left looking like a gap or a zero.
  if (v === "—") return v;
  switch (type) {
    case "money":
      return moneyCell(typeof v === "boolean" ? null : v);
    case "number": {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    case "date":
      return dateCell(String(v));
    case "datetime":
      return dateTimeCell(String(v));
    case "bool":
      return v === true || v === "true" ? "Yes" : "No";
    default:
      return String(v);
  }
}

/** "partially_paid" as "Partially paid". */
export const label = (s: string | null | undefined): string => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : "");

export interface SheetOptions<T> {
  /** Worksheet name (Excel allows 31 characters, no `\ / ? * [ ] :`). */
  title: string;
  columns: SheetColumn<T>[];
  rows: T[];
  /** Set when more rows matched than were written; a note is added under the data. */
  truncated?: { shown: number; reason: string };
}

export async function buildSheet<T>(o: SheetOptions<T>): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "SMS Logistics VMS";
  const ws = wb.addWorksheet(o.title.slice(0, 31).replace(/[\\/?*[\]:]/g, " "));
  const types = o.columns.map((c) => c.type ?? "text");

  const head = ws.getRow(1);
  head.values = o.columns.map((c) => c.header);
  head.font = { bold: true };
  head.alignment = { vertical: "middle", wrapText: true };
  head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF3F8" } };

  o.rows.forEach((row, i) => {
    ws.getRow(i + 2).values = o.columns.map((c, j) => cell(types[j]!, c.value(row)));
  });

  o.columns.forEach((c, j) => {
    const column = ws.getColumn(j + 1);
    column.width = c.width ?? Math.min(40, Math.max(12, c.header.length + 2));
    const t = types[j]!;
    if (t === "money") column.numFmt = MONEY_FORMAT;
    if (t === "date") column.numFmt = DATE_FORMAT;
    if (t === "datetime") column.numFmt = DATETIME_FORMAT;
    if (t === "money" || t === "number") column.alignment = { horizontal: "right" };
  });

  if (o.truncated) {
    const note = ws.getRow(o.rows.length + 3);
    note.getCell(1).value = `Only the first ${o.truncated.shown} rows are included (${o.truncated.reason}). Narrow the filters and export again for the rest.`;
    note.font = { italic: true, color: { argb: "FFB45309" } };
  }
  ws.views = [{ state: "frozen", ySplit: 1 }];
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
