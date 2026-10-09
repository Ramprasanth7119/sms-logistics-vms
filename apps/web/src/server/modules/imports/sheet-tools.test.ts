import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { cellText, day, DUP_KEY, readSheet, stableId, suggest, time } from "./sheet-tools";

const BOOKING_HEADERS = ["Date", "Reference No.", "Month", "Trip No", "LR NO", "Shipment ID", "Consignor", "Consignee", "Origin", "Destination", "Vehicle No.", "Opening Km", "Freight Amount", "Driver Name", "Mobile No.", "Vendor Name", "Toll Charges", "Commssion"];

describe("cells", () => {
  it("uses a formula's last result and never the formula", () => {
    expect(cellText({ formula: "SUM(A1:A3)", result: 1500 } as never)).toBe("1500");
  });
  it("reads rich text, dates and errors", () => {
    expect(cellText({ richText: [{ text: "TN36" }, { text: "BS9347" }] } as never)).toBe("TN36BS9347");
    expect(cellText(new Date("2026-10-04T00:00:00Z"))).toBe("2026-10-04");
    expect(cellText({ error: "#REF!" } as never)).toBe("");
  });
});

describe("dates and times", () => {
  it("reads the sheet formats", () => {
    expect(day("01.10.26")).toBe("2026-10-01");
    expect(day("4-10-2026")).toBe("2026-10-04");
    expect(day(new Date("2026-10-04T00:00:00Z"))).toBe("2026-10-04");
    expect(day("tomorrow")).toBeNull();
  });
  it("reads times, defaulting to noon", () => {
    expect(time("2:30 PM")).toBe("14:30");
    expect(time("12:05 AM")).toBe("00:05");
    expect(time(null)).toBe("12:00");
  });
});

describe("type and mapping suggestion", () => {
  it("recognises Today Booking and maps the required columns", () => {
    const s = suggest(BOOKING_HEADERS);
    expect(s.dataset).toBe("bookings");
    expect(s.mapping.vehicleno).toBe(10);
    expect(s.mapping.date).toBe(0);
    expect(s.mapping.commssion).toBe(17);
  });
  it("recognises the indent sheet and the truck list", () => {
    expect(suggest(["INDENT DATE", "TYPE", "ORIGIN", "DESTINATION", "VEHICLE NO", "DRIVER NAME", "MOBILE NUMBER", "STATUS"]).dataset).toBe("indents");
    expect(suggest(["S No", "Vehicle Number", "Driver Name", "Mobile Number"]).dataset).toBe("trucks");
  });
  it("recognises a diesel sheet with its own column names", () => {
    const s = suggest(["Truck No", "Bill Date", "Diesel Ltrs", "Amount", "KM Reading", "Bill No"]);
    expect(s.dataset).toBe("fuel");
    expect(s.mapping).toMatchObject({ vehicle: 0, date: 1, litres: 2, totalcost: 3, odometer: 4, billno: 5 });
  });
  it("suggests nothing when the required columns are not there", () => {
    expect(suggest(["Name", "Phone", "City"]).dataset).toBeNull();
  });
});

describe("header row", () => {
  it("skips a title row above the header", () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("June");
    ws.addRow(["FG FREIGHT FRAMEWORK"]);
    ws.addRow(["Truck No", "Bill Date", "Diesel Ltrs"]);
    ws.addRow(["TN36BS9347", "01.10.26", 210]);
    ws.addRow([]);
    ws.addRow(["TN36BS8084", "02.10.26", 180]);
    const data = readSheet(ws)!;
    expect(data.headerRow).toBe(2);
    expect(data.rows.map((r) => r.row)).toEqual([3, 5]);
  });
});

describe("row keys", () => {
  it("gives the same row the same valid record id", () => {
    const a = stableId("fuel|t|v|2026-10-04T06:30:00.000Z|210|");
    expect(a).toBe(stableId("fuel|t|v|2026-10-04T06:30:00.000Z|210|"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(stableId("fuel|t|v|2026-10-04T06:30:00.000Z|211|"));
  });
  it("spots a repeated booking by LR, or by date + truck + trip number when the LR is N/A", () => {
    expect(DUP_KEY.bookings({ lrno: "24170", date: "2026-10-01", vehicleno: "TN36BS7527" })).toBe("lr:24170");
    expect(DUP_KEY.bookings({ lrno: "N/A", date: "2026-10-01", vehicleno: "TN 36 CZ 2397", tripno: "1" })).toBe("2026-10-01|TN36CZ2397|1");
  });
  it("never treats two pending indents (no vehicle yet) as duplicates", () => {
    expect(DUP_KEY.indents({ indentdate: "2026-10-04", origin: "AKM", destination: "PUZHAL" })).toBeNull();
  });
});
