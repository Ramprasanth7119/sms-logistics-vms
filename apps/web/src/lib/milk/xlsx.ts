"use client";

import type { SheetRows } from "./sheet";

/** Excel in the browser: files are read and written on the device and never sent to the server. */
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;

/** The first non-empty worksheet of an .xlsx file. Never throws. */
export async function readXlsx(file: File): Promise<{ rows: SheetRows } | { fatal: string }> {
  if (!/\.xlsx$/i.test(file.name)) return { fatal: `"${file.name}" is not an .xlsx file. In Excel, use Save As and choose Excel Workbook (.xlsx).` };
  if (file.size > MAX_BYTES) return { fatal: "This file is larger than 5 MB. Split it into smaller files." };
  try {
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.worksheets.find((w) => w.actualRowCount > 0);
    if (!ws) return { fatal: "The file is empty." };
    if (ws.rowCount > MAX_ROWS) return { fatal: `This sheet has more than ${MAX_ROWS.toLocaleString("en-IN")} rows. Split it into smaller files.` };
    const cols = Math.min(ws.columnCount, 60);
    const rows: SheetRows = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      rows.push(Array.from({ length: cols }, (_, c) => row.getCell(c + 1).value));
    }
    return { rows };
  } catch {
    return { fatal: "This file could not be opened. Save it again as Excel Workbook (.xlsx) and try once more." };
  }
}

export async function downloadXlsx(name: string, rows: unknown[][], sheetName = "Demo data"): Promise<void> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName.slice(0, 31).replace(/[\\/*?:[\]]/g, " "));
  rows.forEach((r) => ws.addRow(r));
  ws.getRow(1).font = { bold: true };
  const head = rows[0] ?? [];
  head.forEach((h, i) => {
    const longest = Math.max(String(h).length, ...rows.slice(1, 200).map((r) => String(r[i] ?? "").length));
    ws.getColumn(i + 1).width = Math.min(48, Math.max(10, longest + 2));
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
