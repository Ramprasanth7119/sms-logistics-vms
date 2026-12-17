import "server-only";
import { type TripDetail, TRIP_STATUS_LABELS, TRIP_STATUSES, calendarDay } from "@vms/contracts";
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { sys, tx } from "@/server/core/mongo";
import { route } from "@/server/core/router";
import { addDays, tenantSettings } from "@/server/core/tenant-settings";
import { zonedMidnight } from "@/server/modules/reports/shared";
import { tripsService } from "./trips.service";
import { HEAVY_THROTTLE } from "@/server/core/rate-limit";

/**
 * Trip History report as a real PDF (A4 portrait, five trips a page). The trips come from the same
 * list and detail reads as the screens, so the caller's permissions and scope apply unchanged:
 * either the trips matching the History filters (newest first, at most MAX), or the picked ids
 * (ids the caller cannot see are left out). Every export is audited.
 */
const MAX = 200;
const day = calendarDay;
export const tripHistoryPdfQuery = z.object({
  view: z.enum(["history", "active", "upcoming", "all"]).default("history"),
  status: z.enum(TRIP_STATUSES).optional(),
  vendorId: z.uuid().optional(),
  vehicleId: z.uuid().optional(),
  driverId: z.uuid().optional(),
  search: z.string().trim().max(60).optional(),
  delayed: z.enum(["true", "false"]).optional(),
  from: day.optional(),
  to: day.optional(),
  /** Picked trips, comma-separated, in the order to print. */
  ids: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").filter(Boolean) : undefined))
    .pipe(z.array(z.uuid()).max(MAX).optional()),
  limit: z.coerce.number().int().min(1).max(MAX).default(MAX),
});
export type TripHistoryPdfQuery = z.infer<typeof tripHistoryPdfQuery>;

route({
  method: "GET",
  path: "/trips/history/pdf",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["trip.read"] },
  query: tripHistoryPdfQuery,
  handler: async ({ auth, query }) => {
    const { bytes, count, today } = await tripHistoryPdf(auth!, query);
    await tx(() =>
      auditService.record({
        action: "trip.history_exported",
        entityType: "trip",
        entityId: auth!.tenantId!,
        after: { format: "pdf", trips: count, picked: !!query.ids, filters: { ...query, ids: undefined } },
      }),
    );
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="VMS_MRF_Trip_History_${today}.pdf"`,
        "cache-control": "no-store",
      },
    });
  },
});

async function tripHistoryPdf(actor: AuthContext, q: TripHistoryPdfQuery) {
  return tx(async () => {
    const settings = await tenantSettings();
    const tenant = await sys("tenants").findOne({ _id: actor.tenantId! }, { projection: { name: 1 } });
    const org = (tenant?.name as string | undefined) ?? "SMS Logistics";
    let ids = q.ids;
    if (!ids) {
      const page = await tripsService.list(actor, {
        view: q.view,
        status: q.status,
        vendorId: q.vendorId,
        vehicleId: q.vehicleId,
        driverId: q.driverId,
        search: q.search || undefined,
        delayed: q.delayed,
        from: q.from ? zonedMidnight(q.from, settings.timezone).toISOString() : undefined,
        to: q.to ? zonedMidnight(addDays(q.to, 1), settings.timezone).toISOString() : undefined,
        limit: q.limit,
      });
      ids = page.items.map((t) => t.id);
    }
    const loaded = await tripsService.loadMany(actor, ids);
    const byId = new Map(loaded.map((t) => [t.id, t]));
    const trips = ids.map((id) => byId.get(id)).filter((t): t is TripDetail => !!t);
    if (!trips.length) throw Errors.validation([{ path: "trips", message: "No trips match these filters." }], "There are no trips to export.");
    const period = q.from ? `${dateLabel(q.from)} – ${dateLabel(q.to ?? settings.today)}` : q.to ? `Up to ${dateLabel(q.to)}` : "All dates";
    const bytes = await renderTripHistory(trips, { org, period, timezone: settings.timezone, generatedAt: new Date() });
    return { bytes, count: trips.length, today: settings.today };
  });
}

// ── layout ──────────────────────────────────────────────────────────────────────────────────────

export const A4: [number, number] = [595.28, 841.89];
export const M = 36; // page margin
export const HEADER_H = 78;
export const FOOTER_H = 26;
const PER_PAGE = 5;
const GAP = 8; // between trips
export const PAD = 9; // inside a trip
const COLS = 3;

export const INK = rgb(0.09, 0.09, 0.11);
export const MUTED = rgb(0.42, 0.43, 0.47);
export const LINE = rgb(0.84, 0.85, 0.87);
export const BRAND = rgb(0.114, 0.306, 0.847); // #1d4ed8, the default theme's primary
export const BRAND_SOFT = rgb(0.93, 0.95, 1);

const STATUS_TONE: Record<string, [number, number, number]> = {
  completed: [0.02, 0.47, 0.34],
  arrived: [0.02, 0.47, 0.34],
  cancelled: [0.42, 0.43, 0.47],
  aborted: [0.75, 0.11, 0.16],
  on_hold: [0.7, 0.42, 0.02],
};

export interface Meta {
  org: string;
  period: string;
  timezone: string;
  generatedAt: Date;
}

export interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

function dateLabel(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

/** The standard PDF fonts cover Latin-1 only: map the few symbols the app uses, drop anything else. */
export function plain(s: string, font: PDFFont): string {
  const ok = new Set(font.getCharacterSet());
  return [...s.replace(/→/g, "->").replace(/₹/g, "Rs ").replace(/[\r\n\t]+/g, " ")].map((c) => (ok.has(c.codePointAt(0)!) ? c : "?")).join("");
}

export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    // a single word wider than the line is broken by characters
    let w = word;
    while (font.widthOfTextAtSize(w, size) > width) {
      let n = w.length - 1;
      while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
      lines.push(w.slice(0, n));
      w = w.slice(n);
    }
    line = w;
  }
  if (line) lines.push(line);
  return lines;
}

interface Cell {
  label: string;
  lines: string[];
}

/** A trip laid out before drawing, so its height is known: the title block, the facts grid and any notes. */
export interface Laid {
  trip: TripDetail;
  title: string;
  lr: string | null;
  date: string;
  status: string;
  route: string[];
  rows: Cell[][];
  notes: string[];
}

const SIZE = { title: 10.5, body: 8.5, label: 6.5, route: 9.5, notes: 8 };
const LH = { body: 10.5, route: 12, notes: 10 };

export function layTrip(t: TripDetail, f: Fonts, meta: Meta, width: number): Laid {
  const when = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("en-IN", { timeZone: meta.timezone, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : null;
  const onDay = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { timeZone: meta.timezone, day: "2-digit", month: "short", year: "numeric" });
  const inner = width - PAD * 2 - 4;
  const colW = (inner - (COLS - 1) * 12) / COLS;
  const cell = (label: string, value: string | null, fallback?: string): Cell | null => {
    const v = value?.trim() || fallback;
    return v ? { label, lines: wrap(plain(v, f.regular), f.regular, SIZE.body, colW).slice(0, 3) } : null;
  };
  const km = (s: string | null) => (s && Number(s) > 0 ? `${Number(s).toLocaleString("en-IN", { maximumFractionDigits: 1 })} km` : null);
  const distance = km(t.actualDistanceKm) ?? (km(t.estimatedDistanceKm) ? `${km(t.estimatedDistanceKm)} (planned)` : null);
  const phone = t.driver?.phone?.replace(/^\+91(\d{5})(\d{5})$/, "+91 $1 $2") ?? null;
  const driver = t.driver ? [t.driver.name, phone].filter(Boolean).join(" · ") : null;
  const cargo = [t.cargoDescription, t.cargoWeightTonnes && Number(t.cargoWeightTonnes) > 0 ? `${Number(t.cargoWeightTonnes)} t` : null, t.packages ? `${t.packages} pkgs` : null]
    .filter(Boolean)
    .join(" · ");
  const cells = [
    cell("Vehicle", t.vehicle?.registrationNumber ?? null, "Not recorded"),
    cell("Driver", driver, "Not recorded"),
    cell("Distance", distance, "Not recorded"),
    cell("Departure", when(t.startedAt) ?? (t.plannedDepartureAt ? `${when(t.plannedDepartureAt)} (planned)` : null)),
    cell("Arrival", when(t.arrivedAt ?? t.completedAt)),
    cell("Load / cargo", cargo || null),
  ].filter((c): c is Cell => !!c);
  const rows: Cell[][] = [];
  for (let i = 0; i < cells.length; i += COLS) rows.push(cells.slice(i, i + COLS));
  const notes = [t.notes?.trim(), t.closeReason?.trim() && `Reason: ${t.closeReason.trim()}`].filter(Boolean).join(" · ");
  const via = t.stops.filter((s) => s.kind !== "pickup" && s.kind !== "drop").length;
  const route = `${t.origin.name}  ->  ${t.destination.name}${via ? `  (${via} stop${via === 1 ? "" : "s"} on the way)` : ""}`;
  return {
    trip: t,
    title: plain(t.code, f.bold),
    lr: t.lrNumber ? plain(`LR ${t.lrNumber}`, f.regular) : null,
    date: onDay(t.completedAt ?? t.startedAt ?? t.plannedDepartureAt ?? t.createdAt),
    status: TRIP_STATUS_LABELS[t.status] ?? t.status,
    route: wrap(plain(route, f.bold), f.bold, SIZE.route, inner).slice(0, 2),
    rows,
    notes: notes ? wrap(plain(`Notes: ${notes}`, f.regular), f.regular, SIZE.notes, inner) : [],
  };
}

const rowH = (r: Cell[]) => 9 + Math.max(...r.map((c) => c.lines.length)) * LH.body;
/** Height of the fixed part of a trip (everything but the notes). */
export const headH = (l: Laid) => PAD + 14 + l.route.length * LH.route + 4 + l.rows.reduce((s, r) => s + rowH(r) + 3, 0);
export const notesH = (n: number) => (n ? 3 + n * LH.notes : 0);

export async function renderTripHistory(trips: TripDetail[], meta: Meta): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  doc.setTitle("Trip History Report");
  doc.setAuthor(meta.org);
  doc.setCreator("SMS Logistics Fleet Management System");
  doc.setProducer("SMS Logistics Fleet Management System");
  doc.setCreationDate(meta.generatedAt);

  const generated = meta.generatedAt.toLocaleString("en-IN", { timeZone: meta.timezone, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const width = A4[0] - M * 2;
  const top = A4[1] - M - HEADER_H;
  const bottom = M + FOOTER_H;

  let page: PDFPage | null = null;
  let y = 0;
  let onPage = 0;
  const newPage = (): PDFPage => {
    const p = doc.addPage(A4);
    drawHeader(p, f, meta, generated, trips.length);
    y = top;
    onPage = 0;
    return p;
  };

  for (const t of trips) {
    const l = layTrip(t, f, meta, width);
    let notes = l.notes;
    const need = headH(l) + notesH(notes.length) + PAD;
    // a trip is never split while it fits on a page; five to a page
    if (!page || onPage >= PER_PAGE || y - need < bottom) page = newPage();
    let first = true;
    for (;;) {
      // notes that do not fit even on an empty page continue in a "(continued)" block on the next one
      const fixed = first ? headH(l) : PAD + 14;
      const room = Math.max(0, Math.floor((y - bottom - fixed - PAD - 3) / LH.notes));
      const now = notes.slice(0, room);
      const h = fixed + notesH(now.length) + PAD;
      drawTrip(page, f, l, y, width, h, first, now);
      y -= h + GAP;
      onPage++;
      notes = notes.slice(now.length);
      if (!notes.length) break;
      page = newPage();
      first = false;
    }
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => drawFooter(p, f, meta, generated, i + 1, pages.length));
  return doc.save();
}

export function drawHeader(p: PDFPage, f: Fonts, meta: Meta, generated: string, count: number, opts: { title?: string; facts?: [string, string][] } = {}) {
  const yTop = A4[1] - M;
  // brand: the route mark in a square, then the name
  p.drawRectangle({ x: M, y: yTop - 26, width: 26, height: 26, color: BRAND });
  // the app's 24-unit icon at 0.75 scale, 4 pt in from the corner (SVG y runs down from the origin)
  p.drawCircle({ x: M + 8.5, y: yTop - 17.5, size: 1.65, borderColor: rgb(1, 1, 1), borderWidth: 1.5 });
  p.drawCircle({ x: M + 17.5, y: yTop - 8.5, size: 1.65, borderColor: rgb(1, 1, 1), borderWidth: 1.5 });
  p.drawSvgPath("M8 18h5.5a3.5 3.5 0 0 0 0-7h-3a3.5 3.5 0 0 1 0-7H16", { x: M + 4, y: yTop - 4, scale: 0.75, borderColor: rgb(1, 1, 1), borderWidth: 1.5 });
  p.drawText("SMS Logistics", { x: M + 34, y: yTop - 12, size: 13, font: f.bold, color: INK });
  p.drawText("FLEET MANAGEMENT SYSTEM", { x: M + 34, y: yTop - 22.5, size: 6.5, font: f.regular, color: MUTED });

  const right = A4[0] - M;
  const title = opts.title ?? "Trip History Report";
  p.drawText(title, { x: right - f.bold.widthOfTextAtSize(title, 15), y: yTop - 13, size: 15, font: f.bold, color: INK });
  const org = plain(meta.org, f.regular);
  p.drawText(org, { x: right - f.regular.widthOfTextAtSize(org, 8.5), y: yTop - 24, size: 8.5, font: f.regular, color: MUTED });
  p.drawLine({ start: { x: M, y: yTop - 33 }, end: { x: right, y: yTop - 33 }, thickness: 1.5, color: BRAND });

  // the facts that make a printed copy self-explanatory
  const facts: [string, string][] = opts.facts ?? [
    ["Organization", meta.org],
    ["Period", meta.period],
    ["Trips", String(count)],
    ["Generated", generated],
  ];
  const w = (right - M) / facts.length;
  p.drawRectangle({ x: M, y: yTop - 64, width: right - M, height: 24, color: BRAND_SOFT });
  facts.forEach(([k, v], i) => {
    const x = M + 8 + i * w;
    p.drawText(k.toUpperCase(), { x, y: yTop - 49, size: 6, font: f.regular, color: MUTED });
    let val = plain(v, f.bold);
    while (val.length > 3 && f.bold.widthOfTextAtSize(val, 8.5) > w - 12) val = `${val.slice(0, -2)}…`.replace(/……$/, "…");
    p.drawText(val, { x, y: yTop - 59, size: 8.5, font: f.bold, color: INK });
  });
}

export function drawTrip(p: PDFPage, f: Fonts, l: Laid, yTop: number, width: number, h: number, first: boolean, notes: string[]) {
  const tone = STATUS_TONE[l.trip.status] ?? [0.114, 0.306, 0.847];
  const toneRgb = rgb(...tone);
  p.drawRectangle({ x: M, y: yTop - h, width, height: h, borderColor: LINE, borderWidth: 0.75 });
  p.drawRectangle({ x: M, y: yTop - h, width: 3, height: h, color: toneRgb });
  const x = M + PAD + 4;
  const right = M + width - PAD;
  let y = yTop - PAD - 9;

  // title: trip number, LR; on the right the date and the status
  const title = first ? l.title : `${l.title} (continued)`;
  p.drawText(title, { x, y, size: SIZE.title, font: f.bold, color: INK });
  if (first && l.lr) p.drawText(l.lr, { x: x + f.bold.widthOfTextAtSize(title, SIZE.title) + 8, y, size: SIZE.body, font: f.regular, color: MUTED });
  if (first) {
    const status = l.status.toUpperCase();
    const sw = f.bold.widthOfTextAtSize(status, 7) + 10;
    p.drawRectangle({ x: right - sw, y: y - 3, width: sw, height: 12, color: rgb(tone[0] * 0.12 + 0.88, tone[1] * 0.12 + 0.88, tone[2] * 0.12 + 0.88) });
    p.drawText(status, { x: right - sw + 5, y: y + 0.5, size: 7, font: f.bold, color: toneRgb });
    p.drawText(l.date, { x: right - sw - 8 - f.regular.widthOfTextAtSize(l.date, SIZE.body), y, size: SIZE.body, font: f.regular, color: MUTED });
  }
  y -= 5;

  if (first) {
    for (const line of l.route) {
      y -= LH.route;
      p.drawText(line, { x, y: y + 2, size: SIZE.route, font: f.bold, color: INK });
    }
    y -= 4;
    const inner = right - x;
    const colW = (inner - (COLS - 1) * 12) / COLS;
    for (const r of l.rows) {
      const top = y;
      r.forEach((c, i) => {
        const cx = x + i * (colW + 12);
        p.drawText(c.label.toUpperCase(), { x: cx, y: top - 7, size: SIZE.label, font: f.regular, color: MUTED });
        c.lines.forEach((ln, j) => p.drawText(ln, { x: cx, y: top - 9 - (j + 1) * LH.body + 2.5, size: SIZE.body, font: f.regular, color: c.lines[0] === "Not recorded" ? MUTED : INK }));
      });
      y -= rowH(r) + 3;
    }
  }
  if (notes.length) {
    y -= 3;
    for (const ln of notes) {
      y -= LH.notes;
      p.drawText(ln, { x, y: y + 2, size: SIZE.notes, font: f.regular, color: rgb(0.25, 0.26, 0.3) });
    }
  }
}

export function drawFooter(p: PDFPage, f: Fonts, meta: Meta, generated: string, n: number, total: number, title = "Trip History Report") {
  const y = M + 8;
  const right = A4[0] - M;
  p.drawLine({ start: { x: M, y: M + FOOTER_H - 8 }, end: { x: right, y: M + FOOTER_H - 8 }, thickness: 0.5, color: LINE });
  const left = plain(`${meta.org} · ${title} · Generated ${generated}`, f.regular);
  p.drawText(left, { x: M, y, size: 7, font: f.regular, color: MUTED });
  const pn = `Page ${n} of ${total}`;
  p.drawText(pn, { x: right - f.bold.widthOfTextAtSize(pn, 7.5), y, size: 7.5, font: f.bold, color: INK });
}
