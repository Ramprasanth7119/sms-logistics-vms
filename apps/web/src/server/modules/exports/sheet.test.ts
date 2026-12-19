import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildSheet, dateCell, dateTimeCell, label, moneyCell, type SheetColumn } from "./sheet";

interface Row {
  name: string;
  amount: string | null;
  day: string | null;
  at: string | null;
  qty: string | null;
  ok: boolean;
}

const columns: SheetColumn<Row>[] = [
  { header: "Name", value: (r) => r.name },
  { header: "Amount", type: "money", value: (r) => r.amount },
  { header: "Day", type: "date", value: (r) => r.day },
  { header: "At", type: "datetime", value: (r) => r.at },
  { header: "Qty", type: "number", value: (r) => r.qty },
  { header: "OK", type: "bool", value: (r) => r.ok },
];

async function read(rows: Row[], truncated?: { shown: number; reason: string }) {
  const bytes = await buildSheet({ title: "Test: sheet/1", columns, rows, truncated });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as never);
  return wb.worksheets[0]!;
}

describe("buildSheet", () => {
  it("writes text that looks like a formula as plain text, never as a formula", async () => {
    const base = { amount: null, day: null, at: null, qty: null, ok: true };
    const ws = await read(["=HYPERLINK(\"http://x\",\"y\")", "+1+1", "-2", "@SUM(A1)"].map((name) => ({ name, ...base })));
    for (const [i, text] of ["=HYPERLINK(\"http://x\",\"y\")", "+1+1", "-2", "@SUM(A1)"].entries()) {
      const cell = ws.getCell(`A${i + 2}`);
      expect(cell.type).toBe(ExcelJS.ValueType.String);
      expect(cell.formula).toBeUndefined();
      expect(cell.value).toBe(text);
    }
  });

  const rows: Row[] = [
    { name: "A", amount: "1234567.5", day: "2026-12-17", at: "2026-12-17T20:00:00.000Z", qty: "42.5", ok: true },
    { name: "B", amount: null, day: null, at: null, qty: null, ok: false },
  ];

  it("writes a bold, frozen header row and sizes the columns", async () => {
    const ws = await read(rows);
    expect(ws.name).toBe("Test  sheet 1");
    expect(ws.getRow(1).values).toEqual([undefined, "Name", "Amount", "Day", "At", "Qty", "OK"]);
    expect(ws.getRow(1).font?.bold).toBe(true);
    expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(ws.getColumn(2).width).toBeGreaterThanOrEqual(12);
  });

  it("writes money as a number formatted as rupees with two decimals", async () => {
    const ws = await read(rows);
    expect(ws.getCell("B2").value).toBe(1234567.5);
    expect(ws.getColumn(2).numFmt).toBe('"₹"#,##0.00');
    expect(ws.getCell("B3").value).toBeNull();
  });

  it("writes dates as dd-mm-yyyy and instants as IST wall-clock time", async () => {
    const ws = await read(rows);
    expect(ws.getColumn(3).numFmt).toBe("dd-mm-yyyy");
    expect(ws.getCell("C2").value).toEqual(new Date("2026-12-17T00:00:00Z"));
    expect(ws.getColumn(4).numFmt).toBe("dd-mm-yyyy hh:mm");
    // 20:00 UTC on the 17th is 01:30 on the 18th in India.
    expect(ws.getCell("D2").value).toEqual(new Date("2026-12-18T01:30:00Z"));
  });

  it("writes numbers and yes/no and leaves empty values empty", async () => {
    const ws = await read(rows);
    expect(ws.getCell("E2").value).toBe(42.5);
    expect(ws.getCell("F2").value).toBe("Yes");
    expect(ws.getCell("F3").value).toBe("No");
    expect(ws.getCell("E3").value).toBeNull();
  });

  it("adds a note under the data when rows were left out", async () => {
    const ws = await read(rows, { shown: 2, reason: "limit of 2 rows" });
    expect(String(ws.getCell("A5").value)).toContain("Only the first 2 rows");
    expect((await read(rows)).getCell("A5").value).toBeNull();
  });
});

describe("cell helpers", () => {
  it("keeps money exact from decimal strings", () => {
    expect(moneyCell("0.1")).toBe(0.1);
    expect(moneyCell("19999999.99")).toBe(19999999.99);
    expect(moneyCell("12")).toBe(12);
    expect(moneyCell("-5.005")).toBe(-5.01);
    expect(moneyCell("")).toBeNull();
    expect(moneyCell("abc")).toBeNull();
  });

  it("reads dates and instants, ignoring junk", () => {
    expect(dateCell("2026-02-28")).toEqual(new Date("2026-02-28T00:00:00Z"));
    expect(dateCell("not a date")).toBeNull();
    expect(dateTimeCell("2026-12-31T19:00:00Z")).toEqual(new Date("2027-01-01T00:30:00Z"));
    expect(dateTimeCell("junk")).toBeNull();
  });

  it("makes labels", () => {
    expect(label("partially_paid")).toBe("Partially paid");
    expect(label(null)).toBe("");
  });
});
