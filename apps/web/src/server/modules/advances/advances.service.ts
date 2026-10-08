import "server-only";
import {
  ADVANCE_TYPE_LABELS,
  ADVANCE_TYPES,
  type AdvanceInput,
  type AdvanceItem,
  type AdvanceLimits,
  type AdvanceListQuery,
  type AdvanceSummary,
  type AdvanceType,
  type DriverAdvanceStatement,
  type DriverBankAccount,
  type DriverBankInput,
  type Page,
  type PayAdvanceRequest,
  type RejectAdvanceRequest,
} from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { decryptSecret, encryptSecret } from "../../core/crypto";
import { env } from "../../core/env";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { type Doc, col, sys, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, found, likeRegex } from "../../core/query";
import { postAutomatic } from "../finance/postings";
import type { AdvanceRow, AdvanceSettingsRow } from "./collections";

/**
 * Driver advances: operations request → accounts pay (with the UTR) or reject → operations see the
 * outcome. Limits per type stop over- and under-payments at request time (the "upper and lower"
 * control asked for on the client call). A paid advance is a driver expense in finance.
 */

/** Defaults until the organization sets its own (Settings → Advance limits). */
export const DEFAULT_LIMITS: AdvanceLimits = {
  trip: { min: 500, max: 5000 },
  food: { min: 100, max: 1000 },
  loading: { min: 100, max: 3000 },
  unloading: { min: 100, max: 5000 },
  salary: { min: 500, max: 30000 },
  maintenance: { min: 100, max: 25000 },
  other: { min: 1, max: 10000 },
};

interface BankStored {
  accountName: string;
  accountNumberEnc: string;
  last4: string;
  ifsc: string;
  bankName: string | null;
}

const todayIST = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
/** ₹ amounts are stored as decimal strings with two places. */
const money = (n: number) => n.toFixed(2);
const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

async function nextTenantCounter(tenantId: string, key: string): Promise<number> {
  const c = await sys("tenant_counters").findOneAndUpdate({ _id: `${tenantId}:${key}` }, { $inc: { value: 1 }, $setOnInsert: { tenantId, key } }, { upsert: true, returnDocument: "after" });
  return Number(c!.value);
}

export class AdvancesService {
  // ── limits ──

  async limits(): Promise<AdvanceLimits> {
    const row = await col<AdvanceSettingsRow>("advance_settings").findOne({});
    return { ...DEFAULT_LIMITS, ...((row?.limits ?? {}) as Partial<AdvanceLimits>) };
  }

  async setLimits(actor: AuthContext, limits: Partial<AdvanceLimits>): Promise<AdvanceLimits> {
    await tx(async () => {
      const before = await this.limits();
      const merged = { ...before, ...limits };
      const existing = await col("advance_settings").findOne({});
      if (existing) await col("advance_settings").updateOne({ _id: existing._id }, { $set: { limits: merged, updatedBy: actor.userId }, $inc: bumpVersion });
      else await col("advance_settings").insertOne({ _id: actor.tenantId!, id: actor.tenantId!, tenantId: actor.tenantId!, limits: merged, updatedBy: actor.userId });
      await auditService.record({ action: "advance.limits_changed", entityType: "tenant", entityId: actor.tenantId!, before, after: merged });
    });
    return this.limits();
  }

  // ── list / read ──

  async list(actor: AuthContext, query: AdvanceListQuery): Promise<Page<AdvanceItem>> {
    const filter: Filter<Doc> = { deletedAt: null };
    for (const k of ["status", "type", "driverId", "vehicleId", "vendorId"] as const) if (query[k]) filter[k] = query[k];
    if (query.from || query.to) filter.requestDate = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lte: query.to } : {}) };
    if (query.search) {
      const re = likeRegex(query.search);
      const [drivers, vehicles] = await Promise.all([
        col("drivers").find({ $or: [{ name: re }, { phone: re }, { code: re }] }, { projection: { _id: 1 }, limit: 200 }).toArray(),
        col("vehicles").find({ registrationNumber: likeRegex(query.search.replace(/\s+/g, "").toUpperCase()) }, { projection: { _id: 1 }, limit: 200 }).toArray(),
      ]);
      filter.$or = [{ code: re }, { payeeName: re }, { paymentReference: re }, { narration: re }, { driverId: { $in: drivers.map((d) => d._id) } }, { vehicleId: { $in: vehicles.map((v) => v._id) } }];
    }
    if (query.cursor) filter._id = { $lt: query.cursor };
    const rows = await col<AdvanceRow>("driver_advances").find(filter, { sort: { _id: -1 }, limit: query.limit + 1 }).toArray();
    const page = rows.slice(0, query.limit);
    return { items: await this.toItems(actor, page), nextCursor: rows.length > query.limit ? page[page.length - 1]!._id : null };
  }

  async get(actor: AuthContext, id: string): Promise<AdvanceItem> {
    const row = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, deletedAt: null }), "Advance");
    return (await this.toItems(actor, [row]))[0]!;
  }

  async summary(): Promise<AdvanceSummary> {
    const today = todayIST();
    const month = `${today.slice(0, 8)}01`;
    const [row] = await col("driver_advances")
      .aggregate<{ requested: { n: number; a: number }[]; paidToday: { n: number; a: number }[]; paidMonth: { n: number; a: number }[]; rejected: { n: number }[] }>([
        { $match: { deletedAt: null, $or: [{ status: "requested" }, { requestDate: { $gte: month } }, { paidOn: { $gte: month } }] } },
        {
          $facet: {
            requested: [{ $match: { status: "requested" } }, { $group: { _id: null, n: { $sum: 1 }, a: { $sum: { $toDouble: "$amount" } } } }],
            paidToday: [{ $match: { status: "paid", paidOn: today } }, { $group: { _id: null, n: { $sum: 1 }, a: { $sum: { $toDouble: "$amount" } } } }],
            paidMonth: [{ $match: { status: "paid", paidOn: { $gte: month } } }, { $group: { _id: null, n: { $sum: 1 }, a: { $sum: { $toDouble: "$amount" } } } }],
            rejected: [{ $match: { status: "rejected", requestDate: { $gte: month } } }, { $count: "n" }],
          },
        },
      ]);
    const pick = (x: { n: number; a: number }[] | undefined) => ({ count: x?.[0]?.n ?? 0, amount: money(x?.[0]?.a ?? 0) });
    return { requested: pick(row?.requested), paidToday: pick(row?.paidToday), paidThisMonth: pick(row?.paidMonth), rejectedThisMonth: row?.rejected?.[0]?.n ?? 0 };
  }

  /** A driver's advances in one month (YYYY-MM), with totals per type and the last six months. */
  async statement(actor: AuthContext, driverId: string, month: string): Promise<DriverAdvanceStatement> {
    const driver = found(await col("drivers").findOne({ _id: driverId, deletedAt: null }, { projection: { name: 1, phone: 1 } }), "Driver");
    const rows = await col<AdvanceRow>("driver_advances")
      .find({ driverId, deletedAt: null, status: "paid", requestDate: { $gte: `${month}-01`, $lte: `${month}-31` } }, { sort: { requestDate: -1, _id: -1 } })
      .toArray();
    const totalsByType: Partial<Record<AdvanceType, string>> = {};
    let total = 0;
    for (const r of rows) {
      totalsByType[r.type as AdvanceType] = money(Number(totalsByType[r.type as AdvanceType] ?? 0) + Number(r.amount));
      total += Number(r.amount);
    }
    const sixMonthsAgo = new Date(`${month}-01T00:00:00Z`);
    sixMonthsAgo.setUTCMonth(sixMonthsAgo.getUTCMonth() - 5);
    const months = await col("driver_advances")
      .aggregate<{ _id: string; total: number; count: number }>([
        { $match: { driverId, deletedAt: null, status: "paid", requestDate: { $gte: sixMonthsAgo.toISOString().slice(0, 10) } } },
        { $group: { _id: { $substrBytes: ["$requestDate", 0, 7] }, total: { $sum: { $toDouble: "$amount" } }, count: { $sum: 1 } } },
        { $sort: { _id: -1 } },
      ]);
    return {
      driver: { id: driver._id, name: driver.name as string, phone: driver.phone as string },
      month,
      items: await this.toItems(actor, rows),
      totalsByType,
      total: money(total),
      months: months.map((m) => ({ month: m._id, total: money(m.total), count: m.count })),
    };
  }

  // ── request / decide ──

  async create(actor: AuthContext, input: AdvanceInput): Promise<AdvanceItem> {
    const id = uuidv7();
    await tx(async () => {
      const limits = await this.limits();
      const limit = limits[input.type];
      if (input.amount < limit.min || input.amount > limit.max) {
        throw Errors.validation([
          { path: "amount", message: `${ADVANCE_TYPE_LABELS[input.type]} advance must be between ${rupees(limit.min)} and ${rupees(limit.max)}. Ask an admin to change the limit if this is right.` },
        ]);
      }
      const driver = input.driverId ? found(await col("drivers").findOne({ _id: input.driverId, deletedAt: null }, { projection: { vendorId: 1, name: 1 } }), "Driver") : null;
      let vehicleId = input.vehicleId ?? null;
      if (!vehicleId && driver) vehicleId = ((await col("vehicle_driver_assignments").findOne({ driverId: driver._id, endsAt: null }, { projection: { vehicleId: 1 } }))?.vehicleId as string | undefined) ?? null;
      const vehicle = vehicleId ? found(await col("vehicles").findOne({ _id: vehicleId, deletedAt: null }, { projection: { vendorId: 1 } }), "Vehicle") : null;
      let tripId = input.tripId ?? null;
      if (tripId) found(await col("trips").findOne({ _id: tripId, deletedAt: null }, { projection: { _id: 1 } }), "Trip");
      else if (vehicle) tripId = ((await col("trips").findOne({ vehicleId: vehicle._id, deletedAt: null, status: { $in: ["assigned", "dispatched", "running", "arrived"] } }, { projection: { _id: 1 } }))?._id as string | undefined) ?? null;
      const vendorId = (driver?.vendorId as string | undefined) ?? (vehicle?.vendorId as string | undefined) ?? null;
      if (!vendorId && actor.scope !== "tenant") throw Errors.forbidden();
      const requestDate = input.requestDate ?? todayIST();

      // The same request twice (double tap, or asked again by phone) is refused while the first is open.
      const duplicate = await col("driver_advances").findOne({
        deletedAt: null,
        status: "requested",
        type: input.type,
        amount: money(input.amount),
        requestDate,
        ...(driver ? { driverId: driver._id } : { payeeName: input.payeeName }),
      });
      if (duplicate) throw Errors.conflict(`The same advance is already waiting for payment (${duplicate.code as string}).`);

      const n = await nextTenantCounter(actor.tenantId!, `advance:${requestDate.slice(0, 4)}`);
      const code = `ADV-${requestDate.slice(0, 4)}-${String(n).padStart(6, "0")}`;
      await col("driver_advances").insertOne({
        _id: id,
        id,
        tenantId: actor.tenantId!,
        vendorId,
        code,
        status: "requested",
        type: input.type,
        amount: money(input.amount),
        requestDate,
        driverId: driver?._id ?? null,
        payeeName: driver ? null : (input.payeeName ?? null),
        vehicleId,
        tripId,
        narration: input.narration ?? null,
        requestedBy: actor.userId,
        requestedAt: new Date(),
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await auditService.record({ action: "advance.requested", entityType: "advance", entityId: id, after: { code, type: input.type, amount: input.amount, driverId: driver?._id ?? null } });
      await eventsService.emit({ type: "advance.requested", aggregateType: "advance", aggregateId: id, vendorId, payload: { advanceId: id, code, amount: money(input.amount) } });
    });
    return this.get(actor, id);
  }

  async pay(actor: AuthContext, id: string, input: PayAdvanceRequest & { version: number }): Promise<AdvanceItem> {
    await tx(async () => {
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, deletedAt: null }), "Advance");
      assertVersion(a, input.version);
      if (a.status !== "requested") throw Errors.conflict(`This advance is already ${a.status}.`);
      const reused = await col("driver_advances").findOne({ _id: { $ne: id }, paymentReference: input.paymentReference, importKey: null, deletedAt: null }, { projection: { code: 1 } });
      if (reused) throw Errors.validation([{ path: "paymentReference", message: `This UTR is already recorded on ${reused.code as string}.` }]);
      const paidOn = input.paidOn ?? todayIST();
      let financeEntryId: string | null = null;
      if (a.vendorId) {
        await postAutomatic({
          tenantId: a.tenantId,
          vendorId: a.vendorId,
          kind: "expense",
          categoryCode: "driver",
          source: "advance",
          sourceId: a._id,
          at: new Date(`${paidOn}T12:00:00+05:30`),
          amount: a.amount,
          total: a.amount,
          vehicleId: a.vehicleId,
          tripId: a.tripId,
          driverId: a.driverId,
          reference: input.paymentReference,
          description: `${ADVANCE_TYPE_LABELS[a.type as AdvanceType] ?? a.type} advance ${a.code}`,
        });
        financeEntryId = ((await sys("finance_entries").findOne({ tenantId: a.tenantId, source: "advance", sourceId: a._id }, { projection: { _id: 1 } }))?._id as string | undefined) ?? null;
      }
      await col("driver_advances").updateOne(
        { _id: id },
        {
          $set: { status: "paid", paymentReference: input.paymentReference, paymentMode: input.paymentMode, paidOn, decidedBy: actor.userId, decidedAt: new Date(), financeEntryId, updatedBy: actor.userId },
          $inc: bumpVersion,
        },
      );
      await auditService.record({ action: "advance.paid", entityType: "advance", entityId: id, before: { status: a.status }, after: { status: "paid", paymentReference: input.paymentReference, paidOn } });
      await eventsService.emit({ type: "advance.paid", aggregateType: "advance", aggregateId: id, vendorId: a.vendorId, payload: { advanceId: id, code: a.code, amount: a.amount } });
    });
    return this.get(actor, id);
  }

  async reject(actor: AuthContext, id: string, input: RejectAdvanceRequest & { version: number }): Promise<AdvanceItem> {
    return this.close(actor, id, input.version, "rejected", input.reason);
  }

  async cancel(actor: AuthContext, id: string, version: number): Promise<AdvanceItem> {
    return this.close(actor, id, version, "cancelled", null);
  }

  private async close(actor: AuthContext, id: string, version: number, status: "rejected" | "cancelled", reason: string | null): Promise<AdvanceItem> {
    await tx(async () => {
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, deletedAt: null }), "Advance");
      assertVersion(a, version);
      if (a.status !== "requested") throw Errors.conflict(`This advance is already ${a.status}.`);
      await col("driver_advances").updateOne({ _id: id }, { $set: { status, rejectReason: reason, decidedBy: actor.userId, decidedAt: new Date(), updatedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({ action: `advance.${status}`, entityType: "advance", entityId: id, before: { status: a.status }, after: { status, reason } });
    });
    return this.get(actor, id);
  }

  // ── driver bank account ──

  async getBank(actor: AuthContext, driverId: string): Promise<DriverBankAccount | null> {
    const d = found(await col("drivers").findOne({ _id: driverId, deletedAt: null }, { projection: { bankAccount: 1 } }), "Driver");
    return this.bank(actor, d.bankAccount as BankStored | undefined);
  }

  async setBank(actor: AuthContext, driverId: string, input: DriverBankInput): Promise<DriverBankAccount> {
    if (!["driver.update", "advance.request", "advance.pay"].some((p) => actor.permissions.has(p as never))) throw Errors.forbidden();
    const stored: BankStored = {
      accountName: input.accountName,
      accountNumberEnc: encryptSecret(input.accountNumber, env().DATA_ENCRYPTION_KEY),
      last4: input.accountNumber.slice(-4),
      ifsc: input.ifsc,
      bankName: input.bankName ?? null,
    };
    await tx(async () => {
      const d = found(await col("drivers").findOne({ _id: driverId, deletedAt: null }, { projection: { bankAccount: 1 } }), "Driver");
      await col("drivers").updateOne({ _id: driverId }, { $set: { bankAccount: stored, updatedBy: actor.userId }, $inc: bumpVersion });
      const prev = d.bankAccount as BankStored | undefined;
      await auditService.record({
        action: "driver.bank_account_changed",
        entityType: "driver",
        entityId: driverId,
        before: prev ? { accountName: prev.accountName, account: `••••${prev.last4}`, ifsc: prev.ifsc } : null,
        after: { accountName: stored.accountName, account: `••••${stored.last4}`, ifsc: stored.ifsc },
      });
    });
    return this.bank(actor, stored)!;
  }

  /** Accounts (advance.pay) see the full number to pay it; everyone else sees the last four digits. */
  private bank(actor: AuthContext, b: BankStored | undefined | null): DriverBankAccount | null {
    if (!b) return null;
    let accountNumber = `••••••${b.last4}`;
    if (actor.permissions.has("advance.pay" as never)) {
      try {
        accountNumber = decryptSecret(b.accountNumberEnc, env().DATA_ENCRYPTION_KEY);
      } catch {
        // key rotated: keep the masked form
      }
    }
    return { accountName: b.accountName, accountNumber, ifsc: b.ifsc, bankName: b.bankName };
  }

  private async toItems(actor: AuthContext, rows: AdvanceRow[]): Promise<AdvanceItem[]> {
    if (!rows.length) return [];
    const ids = (k: "driverId" | "vehicleId" | "tripId") => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
    const month = `${todayIST().slice(0, 8)}01`;
    const [drivers, vehicles, trips, monthTotals] = await Promise.all([
      col("drivers").find({ _id: { $in: ids("driverId") } }, { projection: { name: 1, phone: 1, bankAccount: 1 } }).toArray(),
      col("vehicles").find({ _id: { $in: ids("vehicleId") } }, { projection: { registrationNumber: 1 } }).toArray(),
      col("trips").find({ _id: { $in: ids("tripId") } }, { projection: { code: 1 } }).toArray(),
      col("driver_advances")
        .aggregate<{ _id: string; total: number }>([
          { $match: { driverId: { $in: ids("driverId") }, status: "paid", requestDate: { $gte: month }, deletedAt: null } },
          { $group: { _id: "$driverId", total: { $sum: { $toDouble: "$amount" } } } },
        ]),
    ]);
    const driver = new Map(drivers.map((d) => [d._id, d]));
    const vehicle = new Map(vehicles.map((v) => [v._id, v]));
    const trip = new Map(trips.map((t) => [t._id, t]));
    const monthTotal = new Map(monthTotals.map((m) => [m._id, m.total]));
    return rows.map((r) => {
      const d = r.driverId ? driver.get(r.driverId) : undefined;
      const v = r.vehicleId ? vehicle.get(r.vehicleId) : undefined;
      const t = r.tripId ? trip.get(r.tripId) : undefined;
      const own = r.status === "paid" && r.requestDate >= month ? Number(r.amount) : 0;
      return {
        id: r._id,
        code: r.code,
        status: r.status,
        type: (ADVANCE_TYPES as readonly string[]).includes(r.type) ? (r.type as AdvanceType) : "other",
        amount: r.amount,
        requestDate: r.requestDate,
        narration: r.narration,
        driver: d ? { id: d._id, name: d.name as string, phone: d.phone as string } : null,
        payeeName: r.payeeName,
        vehicle: v ? { id: v._id, registrationNumber: v.registrationNumber as string } : null,
        trip: t ? { id: t._id, code: t.code as string } : null,
        vendorId: r.vendorId,
        requestedBy: r.requestedBy,
        requestedAt: r.requestedAt.toISOString(),
        decidedBy: r.decidedBy,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        paymentReference: r.paymentReference,
        paymentMode: r.paymentMode as AdvanceItem["paymentMode"],
        paidOn: r.paidOn,
        rejectReason: r.rejectReason,
        bank: this.bank(actor, d?.bankAccount as BankStored | undefined),
        payeeMonthTotal: money(Math.max(0, (r.driverId ? (monthTotal.get(r.driverId) ?? 0) : 0) - own)),
        version: r.version,
      };
    });
  }
}

export const advancesService = new AdvancesService();
