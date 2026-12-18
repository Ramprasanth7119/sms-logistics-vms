import "server-only";
import { ADVANCE_TYPE_LABELS, type AdvanceItem, TRIP_STATUS_LABELS, type TripDetail } from "@vms/contracts";
import { buildTripTimeline, destinationSummary, type DestinationSummary, summarizeTripAdvances, type TimelineEntry, type TripAdvanceSummary } from "@vms/domain";
import ExcelJS from "exceljs";
import { PDFDocument, type PDFPage, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { sys, tx } from "@/server/core/mongo";
import { HEAVY_THROTTLE } from "@/server/core/rate-limit";
import { route } from "@/server/core/router";
import { tenantSettings } from "@/server/core/tenant-settings";
import { advancesService } from "@/server/modules/advances/advances.service";
import { A4, BRAND, drawFooter, drawHeader, drawTrip, type Fonts, FOOTER_H, headH, HEADER_H, INK, layTrip, LINE, M, type Meta, MUTED, notesH, PAD, plain, wrap } from "./history-pdf";
import { tripsService } from "./trips.service";

/**
 * One trip's report, as PDF or Excel: every stage with its time and who did it, the stops (with
 * reaching the destination and unloading), LR, advances with their settlement, and the journey.
 * It reads the same trip detail the trip page shows, so the caller's scope and permissions apply
 * unchanged; the advances part is included only for callers who can read advances. Every download
 * is audited.
 */
export const tripReportQuery = z.object({ format: z.enum(["pdf", "xlsx"]).default("pdf") });

export interface TripReportData {
  trip: TripDetail;
  timeline: TimelineEntry[];
  destination: DestinationSummary | null;
  /** null when the caller cannot read advances. */
  advances: { items: AdvanceItem[]; summary: TripAdvanceSummary } | null;
  meta: Meta;
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

route({
  method: "GET",
  path: "/trips/:id/report",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["trip.read"] },
  uuidParams: ["id"],
  query: tripReportQuery,
  handler: async ({ auth, params, query }) => {
    const data = await tripReportData(auth!, params.id!);
    const bytes = query.format === "pdf" ? await renderTripReportPdf(data) : await renderTripReportXlsx(data);
    await tx(() =>
      auditService.record({
        action: "trip.report_exported",
        entityType: "trip",
        entityId: data.trip.id,
        after: { format: query.format, code: data.trip.code, advances: !!data.advances },
      }),
    );
    const name = `VMS_Trip_${data.trip.code.replace(/[^A-Za-z0-9_-]/g, "_")}.${query.format}`;
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "content-type": query.format === "pdf" ? "application/pdf" : XLSX,
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  },
});

export async function tripReportData(actor: AuthContext, id: string): Promise<TripReportData> {
  const trip = await tripsService.get(actor, id);
  const settings = await tenantSettings();
  const tenant = await sys("tenants").findOne({ _id: actor.tenantId! }, { projection: { name: 1 } });
  let advances: TripReportData["advances"] = null;
  if (actor.permissions.has("advance.read")) {
    const page = await advancesService.list(actor, { tripId: id, limit: 100 } as never);
    advances = { items: page.items, summary: summarizeTripAdvances(page.items) };
  }
  return {
    trip,
    timeline: buildTripTimeline(trip.events),
    destination: destinationSummary(trip.stops, trip.arrivedAt),
    advances,
    meta: { org: (tenant?.name as string | undefined) ?? "SMS Logistics", period: "", timezone: settings.timezone, generatedAt: new Date() },
  };
}

const fmt = (iso: string | null | undefined, tz: string): string =>
  iso ? new Date(iso).toLocaleString("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "-";

const minutesText = (m: number | null): string => (m === null ? "-" : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

/** The facts of the journey: planned against actual times and distance. */
export function journeyFacts(t: TripDetail, tz: string): [string, string][] {
  const late =
    t.expectedArrivalAt && t.arrivedAt ? Math.round((Date.parse(t.arrivedAt) - Date.parse(t.expectedArrivalAt)) / 60_000) : null;
  const km = (s: string | null) => (s && Number(s) > 0 ? `${Number(s).toLocaleString("en-IN", { maximumFractionDigits: 1 })} km` : "-");
  return [
    ["Planned departure", fmt(t.plannedDepartureAt, tz)],
    ["Left the pickup", fmt(t.startedAt, tz)],
    ["Expected arrival", fmt(t.expectedArrivalAt, tz)],
    ["Reached destination", fmt(t.arrivedAt, tz)],
    ["Against plan", late === null ? "-" : late > 0 ? `${minutesText(late)} late` : late < 0 ? `${minutesText(-late)} early` : "On time"],
    ["Completed", fmt(t.completedAt, tz)],
    ["Distance planned", km(t.estimatedDistanceKm)],
    ["Distance actual", t.actualDistanceKm ? `${km(t.actualDistanceKm)} (${t.distanceSource === "gps" ? "GPS" : "odometer"})` : "-"],
    ["Odometer start / end", `${t.startOdometerKm ?? "-"} / ${t.endOdometerKm ?? "-"}`],
  ];
}

const money = (v: string): string => `Rs ${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The advance lines of the report: what was given and how far each is settled. */
export function advanceLines(items: AdvanceItem[]): string[][] {
  return items.map((a) => [
    a.code,
    ADVANCE_TYPE_LABELS[a.type],
    a.status,
    a.amount,
    a.balance?.tracked ? a.balance.settled : "",
    a.balance?.tracked ? a.balance.recovered : "",
    a.balance?.tracked ? a.balance.pending : "",
    a.balance?.tracked ? a.balance.outstanding : "",
    a.narration ?? "",
  ]);
}

// ── PDF ───────────────────────────────────────────────────────────────────────────────────────

const TITLE = "Trip Report";

export async function renderTripReportPdf(d: TripReportData): Promise<Uint8Array> {
  const { trip: t, meta } = d;
  const tz = meta.timezone;
  const doc = await PDFDocument.create();
  const f: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  doc.setTitle(`${TITLE} ${t.code}`);
  doc.setAuthor(meta.org);
  doc.setCreator("SMS Logistics Fleet Management System");
  doc.setProducer("SMS Logistics Fleet Management System");
  doc.setCreationDate(meta.generatedAt);
  const generated = fmt(meta.generatedAt.toISOString(), tz);
  const width = A4[0] - M * 2;
  const bottom = M + FOOTER_H;
  const facts: [string, string][] = [
    ["Organization", meta.org],
    ["Trip", t.code],
    ["Status", TRIP_STATUS_LABELS[t.status] ?? t.status],
    ["Generated", generated],
  ];

  let page: PDFPage = doc.addPage(A4);
  drawHeader(page, f, meta, generated, 1, { title: TITLE, facts });
  let y = A4[1] - M - HEADER_H;

  // the same summary card as the history report
  const laid = layTrip(t, f, meta, width);
  const notes = laid.notes.slice(0, 4);
  const cardH = headH(laid) + notesH(notes.length) + PAD;
  drawTrip(page, f, laid, y, width, cardH, true, notes);
  y -= cardH + 10;

  const ensure = (h: number) => {
    if (y - h >= bottom) return;
    page = doc.addPage(A4);
    drawHeader(page, f, meta, generated, 1, { title: TITLE, facts });
    y = A4[1] - M - HEADER_H;
  };
  const heading = (text: string) => {
    ensure(34);
    page.drawText(text.toUpperCase(), { x: M, y: y - 8, size: 8, font: f.bold, color: BRAND });
    page.drawLine({ start: { x: M, y: y - 12 }, end: { x: M + width, y: y - 12 }, thickness: 0.75, color: LINE });
    y -= 20;
  };
  /** A row of columns; each cell wraps inside its own width. */
  const row = (cells: string[], widths: number[], opts: { bold?: boolean; muted?: boolean } = {}) => {
    const font = opts.bold ? f.bold : f.regular;
    const lines = cells.map((c, i) => wrap(plain(c, font), font, 8, widths[i]! - 6));
    const h = Math.max(...lines.map((l) => l.length)) * 10 + 4;
    ensure(h);
    let x = M;
    lines.forEach((ls, i) => {
      ls.forEach((ln, j) => page.drawText(ln, { x, y: y - 8 - j * 10, size: 8, font, color: opts.muted ? MUTED : INK }));
      x += widths[i]!;
    });
    y -= h;
  };
  const pct = (...p: number[]) => p.map((n) => (n / 100) * width);

  heading("Stages");
  if (!d.timeline.length) row(["No steps recorded."], [width], { muted: true });
  else {
    const w = pct(26, 34, 40);
    row(["Time", "Stage", "Done by"], w, { bold: true, muted: true });
    for (const e of d.timeline) row([fmt(e.at, tz), `${e.label}${e.reason ? ` (${e.reason})` : ""}`, e.by], w);
  }
  y -= 8;

  heading("Stops and destination");
  const sw = pct(24, 22, 27, 27);
  row(["Stop", "Reached", "Unloading started", "Unloading finished"], sw, { bold: true, muted: true });
  for (const s of t.stops) {
    const kind = s.seq === 0 ? "pickup" : s.kind === "drop" ? "drop" : "waypoint";
    row(
      [`${s.name} (${kind})`, `${fmt(s.arrivedAt, tz)}${s.arrivalSource === "gps" ? " (GPS)" : ""}`, s.kind === "drop" ? fmt(s.unloadStartedAt, tz) : "", s.kind === "drop" ? fmt(s.unloadFinishedAt, tz) : ""],
      sw,
    );
  }
  if (d.destination?.unloadingMinutes != null) row([`Unloading took ${minutesText(d.destination.unloadingMinutes)}.`], [width], { muted: true });
  y -= 8;

  heading("Journey");
  const jw = pct(34, 66);
  for (const [k, v] of journeyFacts(t, tz)) row([k, v], jw);
  if (t.segments.length > 1) {
    for (const s of t.segments) row(["Vehicle", `${s.vehicle.registrationNumber}: ${fmt(s.startsAt, tz)} to ${s.endsAt ? fmt(s.endsAt, tz) : "now"}`], jw);
  }
  y -= 8;

  heading("LR and cargo");
  for (const [k, v] of [
    ["LR number", t.lrNumber ?? "-"],
    ["E-way bill", t.ewayBillNumber ?? "-"],
    ["Customer", t.customer?.name ?? "-"],
    ["Cargo", t.cargoDescription ?? "-"],
  ] as [string, string][]) row([k, v], jw);
  y -= 8;

  heading("Advances");
  if (!d.advances) row(["Advances are not shown for this account."], [width], { muted: true });
  else if (!d.advances.items.length) row(["No advance on this trip."], [width], { muted: true });
  else {
    const aw = pct(13, 12, 10, 13, 13, 13, 13, 13);
    row(["Code", "Type", "Status", "Given", "Settled", "Recovered", "Pending", "Balance"], aw, { bold: true, muted: true });
    for (const a of advanceLines(d.advances.items)) row([a[0]!, a[1]!, a[2]!, money(a[3]!), a[4] ? money(a[4]) : "-", a[5] ? money(a[5]) : "-", a[6] ? money(a[6]) : "-", a[7] ? money(a[7]) : "-"], aw);
    const s = d.advances.summary;
    row(["Total", "", "", money(s.given), money(s.settled), money(s.recovered), money(s.pending), money(s.balance)], aw, { bold: true });
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => drawFooter(p, f, meta, generated, i + 1, pages.length, `${TITLE} ${t.code}`));
  return doc.save();
}

// ── Excel ─────────────────────────────────────────────────────────────────────────────────────

export async function renderTripReportXlsx(d: TripReportData): Promise<Uint8Array> {
  const { trip: t, meta } = d;
  const tz = meta.timezone;
  const wb = new ExcelJS.Workbook();
  wb.creator = "SMS Logistics Fleet Management System";
  wb.created = meta.generatedAt;
  const sheet = (name: string, columns: { header: string; width: number }[]) => {
    const ws = wb.addWorksheet(name);
    ws.columns = columns.map((c) => ({ header: c.header, width: c.width }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    return ws;
  };

  const summary = sheet("Summary", [
    { header: "Item", width: 26 },
    { header: "Value", width: 60 },
  ]);
  const vehicle = t.vehicle?.registrationNumber ?? "-";
  summary.addRows([
    ["Trip", t.code],
    ["Status", TRIP_STATUS_LABELS[t.status] ?? t.status],
    ["Route", `${t.origin.name} -> ${t.destination.name}`],
    ["Vendor", t.vendor.name],
    ["Customer", t.customer?.name ?? "-"],
    ["Vehicle", vehicle],
    ["Driver", t.driver?.name ?? "-"],
    ["LR number", t.lrNumber ?? "-"],
    ["E-way bill", t.ewayBillNumber ?? "-"],
    ["Cargo", t.cargoDescription ?? "-"],
    ...journeyFacts(t, tz),
    ["Unloading time", minutesText(d.destination?.unloadingMinutes ?? null)],
    ["Generated", fmt(meta.generatedAt.toISOString(), tz)],
  ]);

  const stages = sheet("Stages", [
    { header: "Time", width: 22 },
    { header: "Status", width: 16 },
    { header: "Stage", width: 46 },
    { header: "Done by", width: 22 },
    { header: "Reason", width: 30 },
  ]);
  for (const e of d.timeline) stages.addRow([fmt(e.at, tz), e.status ? (TRIP_STATUS_LABELS[e.status] ?? e.status) : "", e.label, e.by, e.reason ?? ""]);

  const stops = sheet("Stops", [
    { header: "Stop", width: 30 },
    { header: "Kind", width: 12 },
    { header: "Reached", width: 22 },
    { header: "Reached by", width: 12 },
    { header: "Unloading started", width: 22 },
    { header: "Unloading finished", width: 22 },
    { header: "Left", width: 22 },
  ]);
  for (const s of t.stops) stops.addRow([s.name, s.kind, fmt(s.arrivedAt, tz), s.arrivalSource ?? "", s.kind === "drop" ? fmt(s.unloadStartedAt, tz) : "", s.kind === "drop" ? fmt(s.unloadFinishedAt, tz) : "", fmt(s.departedAt, tz)]);

  if (d.advances) {
    const adv = sheet("Advances", [
      { header: "Code", width: 16 },
      { header: "Type", width: 14 },
      { header: "Status", width: 12 },
      { header: "Given", width: 14 },
      { header: "Settled", width: 14 },
      { header: "Recovered", width: 14 },
      { header: "Pending", width: 14 },
      { header: "Balance", width: 14 },
      { header: "Narration", width: 40 },
    ]);
    // money stays an exact decimal string in the sheet (no float arithmetic)
    for (const a of advanceLines(d.advances.items)) adv.addRow(a);
    const s = d.advances.summary;
    const total = adv.addRow(["Total", "", "", s.given, s.settled, s.recovered, s.pending, s.balance, ""]);
    total.font = { bold: true };
  }
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

