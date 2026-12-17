import "server-only";
import type { FreightCheck, FreightCheckItem, ImportRowResult, LaneRate, LaneRateInput, LaneRateUpdate, Page } from "@vms/contracts";
import { dayOf, monthRange, todayIST, uuidv7 } from "@vms/domain";
import ExcelJS from "exceljs";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { type Doc, col, defineCollection, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, found, likeRegex } from "../../core/query";
import { tenantSettings } from "../../core/tenant-settings";
import { bestRate, placeWords } from "./lane-match";
import { assertSafeWorkbook } from "../../infra/zip-guard";
import { scopeKey, TtlCache } from "../auth/cache";

const freightChecks = new TtlCache<FreightCheck>("freight-check", 60_000, 2_000);

/** The rate list's position: the last row's sort values, opaque to the client. */
const rateCursor = {
  encode: (c: { o: string; d: string; e: string; id: string }) => Buffer.from(JSON.stringify(c)).toString("base64url"),
  decode(cursor: string): { o: string; d: string; e: string; id: string } {
    try {
      const c = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>;
      if ([c.o, c.d, c.e, c.id].every((v) => typeof v === "string")) return c as { o: string; d: string; e: string; id: string };
    } catch {
      // fall through
    }
    throw Errors.validation([{ path: "cursor", message: "Invalid cursor" }]);
  },
};

/**
 * Lane rate card (replaces the "FG Freight" sheet): agreed freight per lane with the loading and
 * unloading charges inside it and the market-truck rate. Used to fill freight when a truck is
 * loaded, and to check every trip's freight against the agreement.
 */

export interface LaneRateRow extends Doc {
  id: string;
  tenantId: string;
  customerId: string | null;
  origin: string;
  destination: string;
  /** Upper-case words of origin / destination, for search and duplicate detection. */
  laneKey: string;
  vehicleType: string | null;
  cluster: string | null;
  effectiveFrom: string;
  freight: string;
  loading: string;
  unloading: string;
  marketFreight: string | null;
  tripAdvance?: string | null;
  transitDays: number | null;
  notes: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

defineCollection("lane_rates", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ customerId: null, vehicleType: null, cluster: null, marketFreight: null, transitDays: null, notes: null, createdBy: null, updatedBy: null, version: 1, deletedAt: null }),
  indexes: [
    { key: { tenantId: 1, updatedAt: -1 }, name: "lane_rates_updated_idx" },
    { key: { tenantId: 1, laneKey: 1, effectiveFrom: -1 }, name: "lane_rates_lane" },
    { key: { tenantId: 1, customerId: 1, laneKey: 1, vehicleType: 1, effectiveFrom: 1 }, name: "lane_rates_unique", unique: true, partialFilterExpression: { deletedAt: { $type: "null" } } },
  ],
});

const money = (n: number | null | undefined) => (n === null || n === undefined ? null : n.toFixed(2));
const laneKey = (origin: string, destination: string) => `${placeWords(origin).join(" ")} > ${placeWords(destination).join(" ")}`;
const clean = (s: string) => s.trim().replace(/\s+/g, " ").toUpperCase();

export class RatesService {
  /** Every live rate of the tenant (rate cards are a few hundred lanes at most). */
  async all(): Promise<LaneRateRow[]> {
    return col<LaneRateRow>("lane_rates").find({ deletedAt: null }, { sort: { laneKey: 1, effectiveFrom: -1 } }).toArray();
  }

  /**
   * The rate card a page at a time, by lane (origin, destination, newest first), with a keyset
   * cursor. With `on`, only the rate in force that day for each lane (customer + lane + vehicle
   * type), picked in the database so paging stays exact.
   */
  async list(query: { search?: string; customerId?: string; on?: string; cursor?: string; limit: number }): Promise<Page<LaneRate>> {
    const filter: Filter<Doc> = { deletedAt: null };
    if (query.customerId) filter.customerId = query.customerId;
    if (query.search) filter.$or = [{ origin: likeRegex(query.search) }, { destination: likeRegex(query.search) }, { cluster: likeRegex(query.search) }];
    if (query.on) filter.effectiveFrom = { $lte: query.on };
    const after = query.cursor ? rateCursor.decode(query.cursor) : null;
    const rows = await col("lane_rates").aggregate<LaneRateRow>(
      [
        { $match: filter },
        ...(query.on
          ? [
              { $sort: { customerId: 1, laneKey: 1, vehicleType: 1, effectiveFrom: -1, _id: 1 } },
              { $group: { _id: { c: "$customerId", l: "$laneKey", v: "$vehicleType" }, row: { $first: "$$ROOT" } } },
              { $replaceRoot: { newRoot: "$row" } },
            ]
          : []),
        ...(after
          ? [
              {
                $match: {
                  $or: [
                    { origin: { $gt: after.o } },
                    { origin: after.o, destination: { $gt: after.d } },
                    { origin: after.o, destination: after.d, effectiveFrom: { $lt: after.e } },
                    { origin: after.o, destination: after.d, effectiveFrom: after.e, _id: { $gt: after.id } },
                  ],
                },
              },
            ]
          : []),
        { $sort: { origin: 1, destination: 1, effectiveFrom: -1, _id: 1 } },
        { $limit: query.limit + 1 },
      ],
      { allowDiskUse: true },
    );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: await this.toItems(page),
      nextCursor: rows.length > query.limit && last ? rateCursor.encode({ o: last.origin, d: last.destination, e: last.effectiveFrom, id: last._id }) : null,
    };
  }

  async lookup(q: { origin: string; destination: string; customerId?: string; on?: string }): Promise<LaneRate | null> {
    const rate = bestRate(await this.all(), { origin: q.origin, destination: q.destination, customerId: q.customerId ?? null, on: q.on ?? todayIST() });
    return rate ? (await this.toItems([rate]))[0]! : null;
  }

  async create(actor: AuthContext, input: LaneRateInput): Promise<LaneRate> {
    assertTenantWide(actor);
    const id = uuidv7();
    await tx(async () => {
      if (input.customerId) found(await col("customers").findOne({ _id: input.customerId, deletedAt: null }, { projection: { _id: 1 } }), "Customer");
      const doc = this.values(input);
      const clash = await col("lane_rates").findOne({ deletedAt: null, customerId: doc.customerId, laneKey: doc.laneKey, vehicleType: doc.vehicleType, effectiveFrom: doc.effectiveFrom });
      if (clash) throw Errors.conflict(`${doc.origin} → ${doc.destination} already has a rate from ${doc.effectiveFrom}. Edit that one instead.`);
      await col("lane_rates").insertOne({ _id: id, id, tenantId: actor.tenantId!, ...doc, createdBy: actor.userId, updatedBy: actor.userId });
      await auditService.record({ action: "rate.created", entityType: "lane_rate", entityId: id, after: doc });
    });
    return (await this.toItems([found(await col<LaneRateRow>("lane_rates").findOne({ _id: id }), "Rate")]))[0]!;
  }

  async update(actor: AuthContext, id: string, input: LaneRateUpdate): Promise<LaneRate> {
    assertTenantWide(actor);
    await tx(async () => {
      const current = found(await col<LaneRateRow>("lane_rates").findOne({ _id: id, deletedAt: null }), "Rate");
      assertVersion(current, input.version);
      const merged = this.values({
        customerId: input.customerId === undefined ? current.customerId : input.customerId,
        origin: input.origin ?? current.origin,
        destination: input.destination ?? current.destination,
        // undefined keeps the stored value; null or "" clears it
        vehicleType: input.vehicleType === undefined ? (current.vehicleType ?? undefined) : (input.vehicleType ?? undefined),
        cluster: input.cluster === undefined ? (current.cluster ?? undefined) : (input.cluster ?? undefined),
        effectiveFrom: input.effectiveFrom ?? current.effectiveFrom,
        freight: input.freight ?? Number(current.freight),
        loading: input.loading ?? Number(current.loading),
        unloading: input.unloading ?? Number(current.unloading),
        marketFreight: input.marketFreight === undefined ? (current.marketFreight === null ? null : Number(current.marketFreight)) : input.marketFreight,
        tripAdvance: input.tripAdvance === undefined ? (current.tripAdvance == null ? null : Number(current.tripAdvance)) : input.tripAdvance,
        transitDays: input.transitDays === undefined ? current.transitDays : input.transitDays,
        notes: input.notes === undefined ? (current.notes ?? undefined) : (input.notes ?? undefined),
      });
      const clash = await col("lane_rates").findOne({ _id: { $ne: id }, deletedAt: null, customerId: merged.customerId, laneKey: merged.laneKey, vehicleType: merged.vehicleType, effectiveFrom: merged.effectiveFrom });
      if (clash) throw Errors.conflict(`${merged.origin} → ${merged.destination} already has a rate from ${merged.effectiveFrom}. Edit that one instead.`);
      await col("lane_rates").updateOne({ _id: id }, { $set: { ...merged, updatedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({ action: "rate.updated", entityType: "lane_rate", entityId: id, before: { freight: current.freight, loading: current.loading, unloading: current.unloading, effectiveFrom: current.effectiveFrom }, after: merged });
    });
    return (await this.toItems([found(await col<LaneRateRow>("lane_rates").findOne({ _id: id }), "Rate")]))[0]!;
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    assertTenantWide(actor);
    await tx(async () => {
      const current = found(await col<LaneRateRow>("lane_rates").findOne({ _id: id, deletedAt: null }), "Rate");
      await col("lane_rates").updateOne({ _id: id }, { $set: { deletedAt: new Date(), updatedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({ action: "rate.deleted", entityType: "lane_rate", entityId: id, before: { origin: current.origin, destination: current.destination, freight: current.freight, effectiveFrom: current.effectiveFrom } });
    });
  }

  /**
   * Freight check for a month: each trip that ran (not cancelled) against the rate in force on its
   * date. Differences under ₹1 are rounding, not a mismatch.
   */
  /**
   * The month's freight check, kept 60 s per scope and month (the dashboard asks on every load). A
   * rate change shows at once: the key holds the time of the latest rate write.
   */
  async check(month: string): Promise<FreightCheck> {
    const latest = await col("lane_rates").findOne({}, { sort: { updatedAt: -1 }, projection: { updatedAt: 1 } });
    const key = `${scopeKey()}|${month}|${(latest?.updatedAt as Date | undefined)?.getTime() ?? 0}`;
    const hit = freightChecks.get(key);
    if (hit) return hit;
    const result = await this.computeCheck(month);
    freightChecks.set(key, result);
    return result;
  }

  private async computeCheck(month: string): Promise<FreightCheck> {
    const { timezone } = await tenantSettings();
    const { start, end } = monthRange(month, timezone);
    const rates = await this.all();
    const trips = await col("trips")
      .find(
        { deletedAt: null, status: { $in: ["dispatched", "running", "arrived", "completed"] }, plannedDepartureAt: { $gte: start, $lt: end } },
        { sort: { plannedDepartureAt: -1 }, projection: { code: 1, lrNumber: 1, plannedDepartureAt: 1, incomeAmount: 1, customerId: 1, vehicleId: 1 } },
      )
      .toArray();
    const ids = trips.map((t) => t._id);
    const [stops, customers, vehicles] = await Promise.all([
      col("trip_stops").find({ tripId: { $in: ids } }, { projection: { tripId: 1, seq: 1, name: 1 }, sort: { seq: 1 } }).toArray(),
      col("customers").find({ _id: { $in: [...new Set(trips.map((t) => t.customerId).filter(Boolean))] } }, { projection: { name: 1 } }).toArray(),
      col("vehicles").find({ _id: { $in: [...new Set(trips.map((t) => t.vehicleId).filter(Boolean))] } }, { projection: { registrationNumber: 1 } }).toArray(),
    ]);
    const lane = new Map<string, { origin: string; destination: string }>();
    for (const s of stops) {
      const l = lane.get(s.tripId as string) ?? { origin: "", destination: "" };
      if (!l.origin) l.origin = s.name as string;
      l.destination = s.name as string;
      lane.set(s.tripId as string, l);
    }
    const customerName = new Map(customers.map((c) => [c._id, c.name as string]));
    const reg = new Map(vehicles.map((v) => [v._id, v.registrationNumber as string]));
    const items: FreightCheckItem[] = [];
    let matched = 0;
    for (const t of trips) {
      const l = lane.get(t._id);
      if (!l) continue;
      const date = dayOf(t.plannedDepartureAt as Date, timezone);
      const rate = bestRate(rates, { origin: l.origin, destination: l.destination, customerId: (t.customerId as string | null) ?? null, on: date });
      const freight = t.incomeAmount === null || t.incomeAmount === undefined ? null : Number(t.incomeAmount);
      const base = { tripId: t._id, code: t.code as string, lrNumber: (t.lrNumber as string | null) ?? null, date, vehicle: t.vehicleId ? (reg.get(t.vehicleId as string) ?? null) : null, customerName: t.customerId ? (customerName.get(t.customerId as string) ?? null) : null, ...l };
      if (!rate) {
        items.push({ ...base, freight: money(freight), rate: null, difference: null, issue: "no_rate" });
        continue;
      }
      const expected = Number(rate.freight);
      if (freight === null || freight === 0) {
        items.push({ ...base, freight: null, rate: money(expected), difference: null, issue: "no_freight" });
        continue;
      }
      const diff = freight - expected;
      if (Math.abs(diff) < 1) {
        matched++;
        continue;
      }
      items.push({ ...base, freight: money(freight), rate: money(expected), difference: money(diff), issue: diff > 0 ? "above_rate" : "below_rate" });
    }
    const order = { below_rate: 0, above_rate: 1, no_freight: 2, no_rate: 3 };
    items.sort((a, b) => order[a.issue] - order[b.issue] || (a.date < b.date ? 1 : -1));
    return { month, checked: trips.length, matched, items };
  }

  /**
   * The "FG Freight" sheet → rate card. Columns are found by their headings (Source / Origin, Destination,
   * Total Freight, Loading, Unloading, Market Freight, Transit Time, Vehicle Type, Cluster). The month
   * comes from a heading such as "Jun'26 Total Freight", else `effectiveFrom`.
   */
  async importSheet(actor: AuthContext, buffer: Buffer, opts: { dryRun: boolean; customerId: string | null; effectiveFrom: string }): Promise<ImportRowResult[]> {
    assertSafeWorkbook(buffer);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const key = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const text = (v: ExcelJS.CellValue): string => {
      if (v === null || v === undefined) return "";
      if (typeof v === "object" && "result" in (v as object)) return text((v as { result: ExcelJS.CellValue }).result);
      if (typeof v === "object" && "richText" in (v as object)) return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join("");
      return String(v).trim();
    };
    const num = (v: ExcelJS.CellValue) => {
      const n = Number(text(v).replace(/[,₹\s]/g, ""));
      return text(v) && Number.isFinite(n) ? n : null;
    };

    let header: string[] | null = null;
    let headerText: string[] = [];
    const rows: { row: number; cells: ExcelJS.CellValue[] }[] = [];
    for (const ws of wb.worksheets) {
      ws.eachRow({ includeEmpty: false }, (row, n) => {
        const cells = (row.values as ExcelJS.CellValue[]).slice(1);
        if (!header) {
          const keys = cells.map(key);
          if (keys.some((k) => k.includes("destination")) && keys.some((k) => /^(source|origin|from|loadingpoint)/.test(k))) {
            header = keys;
            headerText = cells.map((c) => text(c));
          }
          return;
        }
        if (cells.some((c) => text(c))) rows.push({ row: n, cells });
      });
      if (header) break;
    }
    if (!header) throw Errors.validation([{ path: "fileName", message: 'Rate card: no heading row with "Source" (or "Origin") and "Destination". Is this the FG Freight sheet?' }]);
    const h: string[] = header;
    const find = (test: (k: string) => boolean) => h.findIndex(test);
    const col_ = {
      origin: find((k) => /^(source|origin|from|loadingpoint)/.test(k)),
      destination: find((k) => k.includes("destination")),
      freight: (() => {
        const total = find((k) => k.includes("totalfreight"));
        return total >= 0 ? total : find((k) => k.includes("freight") && !k.includes("net") && !k.includes("market"));
      })(),
      loading: find((k) => k.startsWith("loading") && !k.includes("point")),
      unloading: find((k) => k.startsWith("unloading")),
      market: find((k) => k.includes("market")),
      advance: find((k) => k.includes("advance")),
      transit: find((k) => k.includes("transit")),
      vehicleType: find((k) => k.includes("vehicletype") || k === "vehicle"),
      cluster: find((k) => k.includes("cluster")),
    };
    if (col_.freight < 0) throw Errors.validation([{ path: "fileName", message: 'Rate card: no "Total Freight" / "Freight" column found.' }]);

    // "Jun'26 Total Freight" / "June 2026" in the headings → the month the rates apply from.
    const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let effectiveFrom = opts.effectiveFrom;
    for (const t of headerText) {
      const m = t.toLowerCase().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*['’ -]*(\d{2,4})\b/);
      if (m) {
        const year = m[2]!.length === 2 ? `20${m[2]}` : m[2];
        effectiveFrom = `${year}-${String(MONTHS.indexOf(m[1]!) + 1).padStart(2, "0")}-01`;
        break;
      }
    }

    const existing = await this.all();
    const results: ImportRowResult[] = [];
    const writes: { kind: "insert" | "update"; id: string; doc: Record<string, unknown> }[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const origin = clean(text(r.cells[col_.origin] ?? null));
      const destination = clean(text(r.cells[col_.destination] ?? null));
      const freight = num(r.cells[col_.freight] ?? null);
      if (!origin || !destination || freight === null) {
        if (origin || destination) results.push({ sheet: "rates", row: r.row, outcome: "skipped", message: `${origin || "?"} → ${destination || "?"}: needs source, destination and freight` });
        continue;
      }
      const input = this.values({
        customerId: opts.customerId,
        origin,
        destination,
        vehicleType: col_.vehicleType >= 0 ? text(r.cells[col_.vehicleType] ?? null) || undefined : undefined,
        cluster: col_.cluster >= 0 ? text(r.cells[col_.cluster] ?? null) || undefined : undefined,
        effectiveFrom,
        freight,
        loading: (col_.loading >= 0 ? num(r.cells[col_.loading] ?? null) : null) ?? 0,
        unloading: (col_.unloading >= 0 ? num(r.cells[col_.unloading] ?? null) : null) ?? 0,
        marketFreight: col_.market >= 0 ? num(r.cells[col_.market] ?? null) : null,
        tripAdvance: col_.advance >= 0 ? num(r.cells[col_.advance] ?? null) : null,
        transitDays: col_.transit >= 0 ? (num(r.cells[col_.transit] ?? null) === null ? null : Math.round(num(r.cells[col_.transit] ?? null)!)) : null,
      });
      const k = `${input.laneKey}|${input.vehicleType}`;
      if (seen.has(k)) {
        results.push({ sheet: "rates", row: r.row, outcome: "skipped", message: `${origin} → ${destination}: the same lane appears twice in the sheet` });
        continue;
      }
      seen.add(k);
      const same = existing.find((e) => e.customerId === input.customerId && e.laneKey === input.laneKey && e.vehicleType === input.vehicleType && e.effectiveFrom === input.effectiveFrom);
      const label = `${origin} → ${destination} · ₹${freight.toLocaleString("en-IN")} from ${effectiveFrom}`;
      if (!same) {
        writes.push({ kind: "insert", id: uuidv7(), doc: input });
        results.push({ sheet: "rates", row: r.row, outcome: "created", message: label });
      } else if (same.freight !== input.freight || same.loading !== input.loading || same.unloading !== input.unloading || same.marketFreight !== input.marketFreight || (same.tripAdvance ?? null) !== input.tripAdvance) {
        writes.push({ kind: "update", id: same._id, doc: input });
        results.push({ sheet: "rates", row: r.row, outcome: "updated", message: `${label} (was ₹${Number(same.freight).toLocaleString("en-IN")})` });
      } else results.push({ sheet: "rates", row: r.row, outcome: "unchanged", message: label });
    }
    if (!opts.dryRun && writes.length) {
      await tx(async () => {
        const inserts = writes.filter((w) => w.kind === "insert").map((w) => ({ _id: w.id, id: w.id, tenantId: actor.tenantId!, ...w.doc, createdBy: actor.userId, updatedBy: actor.userId }));
        if (inserts.length) await col("lane_rates").insertMany(inserts);
        for (const w of writes.filter((x) => x.kind === "update")) await col("lane_rates").updateOne({ _id: w.id }, { $set: { ...w.doc, updatedBy: actor.userId }, $inc: bumpVersion });
        await auditService.record({ action: "rate.imported", entityType: "lane_rate", entityId: actor.tenantId!, after: { rows: writes.length, effectiveFrom } });
      });
    }
    return results;
  }

  private values(input: LaneRateInput) {
    const origin = clean(input.origin);
    const destination = clean(input.destination);
    return {
      customerId: input.customerId ?? null,
      origin,
      destination,
      laneKey: laneKey(origin, destination),
      vehicleType: input.vehicleType?.trim().toUpperCase() || null,
      cluster: input.cluster?.trim() || null,
      effectiveFrom: input.effectiveFrom,
      freight: money(input.freight)!,
      loading: money(input.loading ?? 0)!,
      unloading: money(input.unloading ?? 0)!,
      marketFreight: money(input.marketFreight ?? null),
      tripAdvance: money(input.tripAdvance ?? null),
      transitDays: input.transitDays ?? null,
      notes: input.notes?.trim() || null,
    };
  }

  private async toItems(rows: LaneRateRow[]): Promise<LaneRate[]> {
    const ids = [...new Set(rows.map((r) => r.customerId).filter((c): c is string => !!c))];
    const customers = ids.length ? await col("customers").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray() : [];
    const name = new Map(customers.map((c) => [c._id, c.name as string]));
    return rows.map((r) => ({
      id: r._id,
      customer: r.customerId ? { id: r.customerId, name: name.get(r.customerId) ?? "—" } : null,
      origin: r.origin,
      destination: r.destination,
      vehicleType: r.vehicleType,
      cluster: r.cluster,
      effectiveFrom: r.effectiveFrom,
      freight: r.freight,
      loading: r.loading,
      unloading: r.unloading,
      netFreight: (Number(r.freight) - Number(r.loading) - Number(r.unloading)).toFixed(2),
      marketFreight: r.marketFreight,
      tripAdvance: r.tripAdvance ?? null,
      transitDays: r.transitDays,
      notes: r.notes,
      version: r.version,
    }));
  }
}

/** The rate card is the whole organization's: only tenant-wide users change it. */
function assertTenantWide(actor: AuthContext): void {
  if (actor.scope !== "tenant") throw Errors.forbidden("Only organization-wide users can change the rate card.");
}

export const ratesService = new RatesService();
