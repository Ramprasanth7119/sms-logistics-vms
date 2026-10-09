import { createHash } from "node:crypto";
import { IMPORT_DATASET_DEFS, type ImportDataset, type ImportSheetPreview } from "@vms/contracts";
import type ExcelJS from "exceljs";

/**
 * Pure helpers of the Excel import wizard (no database): reading cells without evaluating
 * formulas, finding the header row, suggesting a data type and column mapping, parsing dates and
 * times, and the keys that spot a repeated row or give a row a stable record id.
 */

export type Cell = ExcelJS.CellValue;

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A cell as text; formulas are never evaluated — the value Excel last calculated is used. */
export function cellText(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) {
    const s = v.toISOString();
    return s.endsWith("T00:00:00.000Z") ? s.slice(0, 10) : `${s.slice(0, 10)} ${s.slice(11, 16)}`;
  }
  if (typeof v === "object") {
    if ("result" in v) return cellText((v as { result: Cell }).result);
    if ("richText" in v) return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join("").trim();
    if ("text" in v) return String((v as { text: unknown }).text ?? "").trim();
    if ("error" in v) return "";
    return "";
  }
  return String(v).trim();
}

/** The cell as a plain value (formula → its result; rich text / links → text). */
export function plain(v: Cell): Cell {
  if (v === null || v === undefined || v instanceof Date || typeof v !== "object") return v ?? null;
  if ("result" in v) return plain((v as { result: Cell }).result);
  const t = cellText(v);
  return t || null;
}


export interface SheetData {
  headerRow: number;
  headers: string[];
  rows: { row: number; cells: Cell[] }[];
}

/** The header is the row (within the first 15) with the most text cells; data rows follow it. */
export function readSheet(ws: ExcelJS.Worksheet): SheetData | null {
  const all: { row: number; cells: Cell[] }[] = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    all.push({ row: n, cells: (row.values as Cell[]).slice(1) });
  });
  let best: { idx: number; score: number } | null = null;
  all.slice(0, 15).forEach((r, idx) => {
    const score = r.cells.filter((c) => {
      const t = cellText(c);
      return t && !/^-?[\d.,\s]+$/.test(t) && !(c instanceof Date);
    }).length;
    if (score >= 2 && (!best || score > best.score)) best = { idx, score };
  });
  if (!best) return null;
  const head = all[(best as { idx: number }).idx]!;
  const width = Math.max(head.cells.length, ...all.slice(0, 200).map((r) => r.cells.length));
  const headers = Array.from({ length: width }, (_, i) => cellText(head.cells[i] ?? null));
  const rows = all.filter((r) => r.row > head.row && r.cells.some((c) => cellText(c)));
  return { headerRow: head.row, headers, rows };
}

/**
 * Field → column by header name. Among the data types whose required columns are all present,
 * the one that recognises the most columns of the sheet wins (a booking sheet also has a vehicle
 * and a driver column, so the truck list must not win just because its few fields all match).
 * `score` is the number of recognised columns.
 */
export function suggest(headers: string[]): ImportSheetPreview["suggestion"] {
  const keys = headers.map(norm);
  let best: ImportSheetPreview["suggestion"] = { dataset: null, score: 0, mapping: {} };
  for (const def of IMPORT_DATASET_DEFS) {
    if (!def.mappable) {
      // The rate card is recognised by its own columns (and has no vehicle column).
      const isRates = keys.some((k) => k.includes("destination")) && keys.some((k) => /^(source|origin|from|loadingpoint)/.test(k)) && keys.some((k) => k.includes("freight")) && !keys.some((k) => k.startsWith("vehicle"));
      if (isRates && !best.dataset) best = { dataset: def.key, score: keys.filter((k) => /source|origin|destination|freight|loading|unloading|transit/.test(k)).length, mapping: {} };
      continue;
    }
    const mapping: Record<string, number> = {};
    const used = new Set<number>();
    for (const field of def.fields) {
      const i = keys.findIndex((k, idx) => !used.has(idx) && k && field.aliases.includes(k));
      if (i >= 0) {
        mapping[field.key] = i;
        used.add(i);
      }
    }
    if (def.fields.some((x) => x.required && !(x.key in mapping))) continue;
    const score = Object.keys(mapping).length;
    if (score > best.score || best.dataset === "rates") best = { dataset: def.key, score, mapping };
  }
  return best;
}

export const reg = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const num = (s: string) => {
  const n = Number(s.replace(/[,₹\s]/g, ""));
  return s.trim() && Number.isFinite(n) ? n : null;
};
/** Excel date, 01.10.26, 01-10-2026, 2026-10-01 → YYYY-MM-DD. */
export function day(v: Cell): string | null {
  const p = plain(v);
  if (p instanceof Date) return p.toISOString().slice(0, 10);
  const s = cellText(p);
  const isoM = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoM) return `${isoM[1]}-${isoM[2]}-${isoM[3]}`;
  const m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (!m) return null;
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3];
  const out = `${y}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  return Number.isNaN(Date.parse(`${out}T00:00:00Z`)) ? null : out;
}
/** 14:30 / 2:30 PM / an Excel time → HH:MM (default noon). */
export function time(v: Cell): string {
  const p = plain(v);
  if (p instanceof Date) return p.toISOString().slice(11, 16);
  const s = cellText(p).toUpperCase();
  const m = s.match(/^(\d{1,2})[:.](\d{2})\s*(AM|PM)?/);
  if (!m) return "12:00";
  let h = Number(m[1]);
  if (m[3] === "PM" && h < 12) h += 12;
  if (m[3] === "AM" && h === 12) h = 0;
  return `${String(Math.min(23, h)).padStart(2, "0")}:${m[2]}`;
}
/** A stable UUID (version 8) from a key: the same row always gets the same record id. */
export function stableId(key: string): string {
  const h = createHash("sha256").update(key).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const DUP_KEY: Record<Exclude<ImportDataset, "rates">, (t: Record<string, string>) => string | null> = {
  bookings: (t) => (t.lrno && !/^n\/?a$/i.test(t.lrno) ? `lr:${t.lrno.toUpperCase()}` : `${t.date}|${reg(t.vehicleno ?? "")}|${t.tripno ?? ""}`),
  indents: (t) => (t.vehicleno ? `${t.indentdate}|${reg(t.vehicleno)}|${t.origin}|${t.destination}`.toUpperCase() : null),
  trucks: (t) => reg(t.vehiclenumber ?? ""),
  fuel: (t) => (t.billno ? `bill:${t.billno.toUpperCase()}` : `${reg(t.vehicle ?? "")}|${t.date}|${t.time ?? ""}|${t.litres}`),
  expenses: (t) => `${t.date}|${reg(t.vehicle ?? "")}|${norm(t.category ?? "")}|${t.amount}|${t.reference ?? ""}|${t.description ?? ""}`,
};

