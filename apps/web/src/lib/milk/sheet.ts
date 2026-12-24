/** Small helpers for reading cells typed by hand in Excel sheets. Pure: no browser or exceljs needed. */

export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as { text?: string; result?: unknown; richText?: { text: string }[] };
    if (o.richText) return o.richText.map((r) => r.text).join("");
    if (o.text !== undefined) return String(o.text);
    if (o.result !== undefined) return cellText(o.result);
  }
  return String(v).trim();
}

function rawValue(v: unknown): unknown {
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o = v as { result?: unknown };
    if (o.result !== undefined) return o.result;
  }
  return v;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function toIsoDate(v: unknown): string | null {
  const x = rawValue(v);
  if (x instanceof Date && !Number.isNaN(x.getTime())) return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
  if (typeof x === "number" && x > 20000 && x < 80000) {
    // Excel serial date (1900 system).
    const d = new Date(Math.round((x - 25569) * 86_400_000));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = cellText(x);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`; // dd/mm/yyyy (Indian format)
  return null;
}

export function toNumber(v: unknown): number | null {
  const x = rawValue(v);
  if (typeof x === "number" && Number.isFinite(x)) return x;
  const s = cellText(x).replace(/[,₹]/g, "").replace(/km$/i, "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** "HH:MM" from an Excel time cell, a day fraction or typed text (06:40, 6:40 PM). Null when unreadable. */
export function toTime(v: unknown): string | null {
  const x = rawValue(v);
  if (x instanceof Date && !Number.isNaN(x.getTime())) return `${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}`;
  if (typeof x === "number" && x >= 0 && x < 1) {
    const mins = Math.min(1439, Math.round(x * 1440));
    return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
  }
  const m = cellText(x).match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (half === "pm" && h < 12) h += 12;
  if (half === "am" && h === 12) h = 0;
  return h < 24 && min < 60 ? `${pad(h)}:${pad(min)}` : null;
}

/** False for dates such as 31-02-2026 that have the right shape but do not exist. */
export function isRealDate(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

/** Vehicle numbers are typed with and without spaces or dashes. */
export const normReg = (r: string) => r.replace(/[\s-]/g, "").toUpperCase();

/** A worksheet as rows of cell values; row 1 of the sheet is index 0. */
export type SheetRows = unknown[][];

/** Find the header row (first 15 rows) and the column of each known heading. */
export function findHeader<K extends string>(rows: SheetRows, names: Record<K, string[]>, required: NoInfer<K>[]): { index: number; cols: Partial<Record<K, number>> } | null {
  for (let r = 0; r < Math.min(15, rows.length); r++) {
    const cols: Partial<Record<K, number>> = {};
    (rows[r] ?? []).forEach((cell, c) => {
      const t = cellText(cell).toLowerCase().replace(/\s+/g, " ").trim();
      (Object.keys(names) as K[]).forEach((k) => {
        if (cols[k] === undefined && names[k].includes(t)) cols[k] = c;
      });
    });
    if (required.every((k) => cols[k] !== undefined)) return { index: r, cols };
  }
  return null;
}

export type ImportStatus = "ok" | "check" | "skip";

/** One line of an uploaded sheet after checking. Only lines with a `value` are added. */
export interface ImportRow<T> {
  /** Row number as shown in Excel. */
  row: number;
  status: ImportStatus;
  notes: string[];
  vehicle: string;
  date: string;
  value?: T;
}

export interface ImportResult<T> {
  rows: ImportRow<T>[];
  /** Nothing in the file can be used. */
  fatal?: string;
}
