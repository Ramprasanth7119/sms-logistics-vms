import "server-only";
import {
  ADVANCE_TYPE_LABELS,
  ADVANCE_TYPES,
  type AdvanceAccount,
  type AdvanceBalance,
  type AdvanceDetail,
  type AdvanceHistoryItem,
  type AdvanceInput,
  type AdvanceItem,
  type AdvanceLimits,
  type AdvanceLimitsInput,
  type AdvanceListQuery,
  type AdvanceSettings,
  type AdvanceSettlementItem,
  type AdvanceSummary,
  type AdvanceType,
  type DriverAdvanceStatement,
  type DriverBankAccount,
  type DriverBankInput,
  type Page,
  type PayAdvanceRequest,
  RECOVERY_MODE_LABELS,
  type RecoverableDriver,
  type RecoverableReport,
  type RecoveryMode,
  type RejectAdvanceRequest,
  SETTLEMENT_CATEGORY_LABELS,
  type SettlementCategory,
  type SettlementInput,
} from "@vms/contracts";
import { addMonths, decOut, fixed, lastDayOfMonth, sumDecimals, summarizeTripAdvances, todayIST, type TripAdvanceSummary, uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { decryptSecret, encryptSecret } from "../../core/crypto";
import { env } from "../../core/env";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { type Doc, col, sys, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, found, likeRegex } from "../../core/query";
import { financeService } from "../finance/finance.service";
import { postAutomatic } from "../finance/postings";
import type { AdvanceRow, AdvanceSettingsRow, SettlementRow } from "./collections";
import { nextTenantCounter } from "@/server/core/counters";

/**
 * Driver advances: operations request → accounts pay (with the UTR) or reject → operations see the
 * outcome. Limits per type stop over- and under-payments at request time (the "upper and lower"
 * control asked for on the client call). A paid advance is a driver expense in finance.
 *
 * After payment, advances of the types that need settlement carry a balance: the payee (from their
 * own account) or the office submits what the money was spent on, accounts approve it, and accounts
 * record money that comes back. Outstanding = amount − approved settlements − recoveries, checked
 * on the server so it never goes below zero. A completed trip settles nothing by itself.
 */

/** Defaults until the organization sets its own (Advances → Limits). */
export const DEFAULT_LIMITS: AdvanceLimits = {
  trip: { min: 500, max: 5000, settle: true },
  food: { min: 100, max: 1000, settle: false },
  loading: { min: 100, max: 3000, settle: true },
  unloading: { min: 100, max: 5000, settle: true },
  salary: { min: 500, max: 30000, settle: false },
  maintenance: { min: 100, max: 25000, settle: true },
  other: { min: 1, max: 10000, settle: true },
};

/**
 * Settlement tracking started with this app. The advances imported from the AppSheet / Excel
 * history before it were never settled there, so they count as settled unless the organization
 * moves the date back.
 */
export const DEFAULT_SETTLE_FROM = "2026-10-09";

interface BankStored {
  accountName: string;
  accountNumberEnc: string;
  last4: string;
  ifsc: string;
  bankName: string | null;
  /** When an existing account was replaced, by whom, and the account it replaced. */
  changedAt?: Date | null;
  changedBy?: string | null;
  previousLast4?: string | null;
}

/** How long a replaced bank account is flagged on the pay screen. */
const BANK_CHANGE_WARNING_MS = 7 * 86_400_000;

function decryptOrNull(enc: string): string | null {
  try {
    return decryptSecret(enc, env().DATA_ENCRYPTION_KEY);
  } catch {
    return null;
  }
}

/** ₹ amounts are stored as decimal strings with two places. */
const money = (n: number) => n.toFixed(2);
const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
/** Balances are added up in paise (integers), never in floating-point rupees. */
const paise = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);
const fromPaise = (p: number) => (p / 100).toFixed(2);
/** Recoveries that bring money back to the company (a salary deduction does not: the lower salary payment already does). */
const POSTING_RECOVERY = new Set(["cash", "bank_transfer", "upi", "advance_deduction"]);

/** What is still with the payee, in paise: amount less settled, returned and written-off money (never below zero). */
export function leftP(a: Pick<AdvanceRow, "amount" | "settledAmount" | "recoveredAmount" | "writtenOffAmount">): number {
  return Math.max(0, paise(a.amount) - paise(a.settledAmount) - paise(a.recoveredAmount) - paise(a.writtenOffAmount));
}

export class AdvancesService {
  // ── limits and settlement settings ──

  async settings(): Promise<AdvanceSettings> {
    const row = await col<AdvanceSettingsRow>("advance_settings").findOne({});
    const limits = Object.fromEntries(
      ADVANCE_TYPES.map((t) => {
        const own = row?.limits?.[t];
        const d = DEFAULT_LIMITS[t];
        return [t, { min: own?.min ?? d.min, max: own?.max ?? d.max, settle: own?.settle ?? d.settle }];
      }),
    ) as AdvanceLimits;
    return { limits, settleFrom: row?.settleFrom ?? DEFAULT_SETTLE_FROM };
  }

  async limits(): Promise<AdvanceLimits> {
    return (await this.settings()).limits;
  }

  async setSettings(actor: AuthContext, input: AdvanceLimitsInput): Promise<AdvanceSettings> {
    await tx(async () => {
      const before = await this.settings();
      const limits = Object.fromEntries(ADVANCE_TYPES.map((t) => [t, { ...before.limits[t], ...(input.limits[t] ?? {}) }])) as AdvanceLimits;
      const settleFrom = input.settleFrom ?? before.settleFrom;
      const existing = await col("advance_settings").findOne({});
      if (existing) await col("advance_settings").updateOne({ _id: existing._id }, { $set: { limits, settleFrom, updatedBy: actor.userId }, $inc: bumpVersion });
      else await col("advance_settings").insertOne({ _id: actor.tenantId!, id: actor.tenantId!, tenantId: actor.tenantId!, limits, settleFrom, updatedBy: actor.userId });
      await auditService.record({ action: "advance.limits_changed", entityType: "tenant", entityId: actor.tenantId!, before, after: { limits, settleFrom } });
    });
    return this.settings();
  }

  private settleTypes(s: AdvanceSettings): AdvanceType[] {
    return ADVANCE_TYPES.filter((t) => s.limits[t].settle);
  }

  /** Paid, of a type that is settled, and paid on or after the start of settlement tracking. */
  private tracked(a: Pick<AdvanceRow, "status" | "type" | "paidOn" | "requestDate">, s: AdvanceSettings): boolean {
    return a.status === "paid" && !!s.limits[a.type as AdvanceType]?.settle && (a.paidOn ?? a.requestDate) >= s.settleFrom;
  }

  private balance(a: AdvanceRow, s: AdvanceSettings): AdvanceBalance | null {
    if (a.status !== "paid") return null;
    const tracked = this.tracked(a, s);
    const settled = paise(a.settledAmount);
    const recovered = paise(a.recoveredAmount);
    const outstanding = tracked ? leftP(a) : 0;
    return {
      tracked,
      state: !tracked ? "untracked" : outstanding === 0 ? "settled" : settled + recovered > 0 ? "partly_settled" : "open",
      settled: fromPaise(settled),
      recovered: fromPaise(recovered),
      writtenOff: fromPaise(paise(a.writtenOffAmount)),
      pending: fromPaise(paise(a.pendingAmount)),
      outstanding: fromPaise(outstanding),
    };
  }

  /** The settlement balance of a paid advance (reports): same rules as the advance list. */
  balanceOf(a: AdvanceRow, s: AdvanceSettings): AdvanceBalance | null {
    return this.balance(a, s);
  }

  /** Filter for paid advances that still have money with the payee. */
  private outstandingFilter(s: AdvanceSettings): Filter<Doc> {
    return { status: "paid", type: { $in: this.settleTypes(s) }, paidOn: { $gte: s.settleFrom }, cleared: { $ne: true } };
  }

  // ── list / read ──

  /**
   * `byPaidDate`: the date range matches a paid advance by the day it was paid, and any other by the
   * day it was requested (the month-end view). Without it the range matches the request date.
   */
  async list(actor: AuthContext, query: AdvanceListQuery, opts: { byPaidDate?: boolean } = {}): Promise<Page<AdvanceItem>> {
    const filter: Filter<Doc> = { deletedAt: null };
    const and: Filter<Doc>[] = [];
    for (const k of ["status", "type", "driverId", "vehicleId", "vendorId", "tripId"] as const) if (query[k]) filter[k] = query[k];
    if (query.from || query.to) {
      const range = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lte: query.to } : {}) };
      if (opts.byPaidDate) and.push({ $or: [{ status: "paid", paidOn: range }, { status: { $ne: "paid" }, requestDate: range }] });
      else filter.requestDate = range;
    }
    if (query.search) {
      const re = likeRegex(query.search);
      const [drivers, vehicles] = await Promise.all([
        col("drivers").find({ $or: [{ name: re }, { phone: re }, { code: re }] }, { projection: { _id: 1 }, limit: 200 }).toArray(),
        col("vehicles").find({ registrationNumber: likeRegex(query.search.replace(/\s+/g, "").toUpperCase()) }, { projection: { _id: 1 }, limit: 200 }).toArray(),
      ]);
      and.push({ $or: [{ code: re }, { payeeName: re }, { paymentReference: re }, { narration: re }, { driverId: { $in: drivers.map((d) => d._id) } }, { vehicleId: { $in: vehicles.map((v) => v._id) } }] });
    }
    if (query.balance) {
      const s = await this.settings();
      if (query.balance === "outstanding") and.push(this.outstandingFilter(s));
      else and.push({ status: "paid" }, { $or: [{ cleared: true }, { type: { $nin: this.settleTypes(s) } }, { paidOn: { $lt: s.settleFrom } }] });
    }
    if (query.review) filter.needsReview = true;
    if (and.length) filter.$and = and;
    const find = (f: Filter<Doc>, cursor: string | undefined, limit: number) =>
      col<AdvanceRow>("driver_advances")
        .find({ ...f, ...(cursor ? { _id: { $lt: cursor } } : {}) }, { sort: { _id: -1 }, limit: limit + 1 })
        .toArray();
    if (filter.status) {
      const rows = await find(filter, query.cursor, query.limit);
      const page = rows.slice(0, query.limit);
      return { items: await this.toItems(actor, page), nextCursor: rows.length > query.limit ? page[page.length - 1]!._id : null };
    }
    // "All": advances waiting for payment come first, then the rest, newest first in each part.
    // The cursor says which part it continues ("p:<id>" waiting, "r:<id>" the rest).
    const inRest = query.cursor?.startsWith("r:") ?? false;
    const after = query.cursor?.replace(/^[pr]:/, "") || undefined;
    let page: AdvanceRow[] = [];
    let nextCursor: string | null = null;
    if (!inRest) {
      const waiting = await find({ ...filter, status: "requested" }, after, query.limit);
      page = waiting.slice(0, query.limit);
      if (waiting.length > query.limit) nextCursor = `p:${page[page.length - 1]!._id}`;
    }
    if (!nextCursor && page.length < query.limit) {
      const room = query.limit - page.length;
      const rest = await find({ ...filter, status: { $ne: "requested" } }, inRest ? after : undefined, room);
      page = [...page, ...rest.slice(0, room)];
      if (rest.length > room) nextCursor = `r:${page[page.length - 1]!._id}`;
    } else if (!nextCursor && (await col("driver_advances").countDocuments({ ...filter, status: { $ne: "requested" } }, { limit: 1 }))) {
      // the waiting part exactly filled this page; the rest starts on the next one
      nextCursor = "r:";
    }
    return { items: await this.toItems(actor, page), nextCursor };
  }

  async get(actor: AuthContext, id: string): Promise<AdvanceItem> {
    const row = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, deletedAt: null }), "Advance");
    return (await this.toItems(actor, [row]))[0]!;
  }

  async summary(): Promise<AdvanceSummary> {
    const today = todayIST();
    const month = `${today.slice(0, 8)}01`;
    const s = await this.settings();
    const [row] = await col("driver_advances")
      .aggregate<{ requested: { n: number; a: unknown }[]; paidToday: { n: number; a: unknown }[]; paidMonth: { n: number; a: unknown }[]; rejected: { n: number }[] }>([
        { $match: { deletedAt: null, $or: [{ status: "requested" }, { requestDate: { $gte: month } }, { paidOn: { $gte: month } }] } },
        {
          $facet: {
            requested: [{ $match: { status: "requested" } }, { $group: { _id: null, n: { $sum: 1 }, a: { $sum: { $toDecimal: "$amount" } } } }],
            paidToday: [{ $match: { status: "paid", paidOn: today } }, { $group: { _id: null, n: { $sum: 1 }, a: { $sum: { $toDecimal: "$amount" } } } }],
            paidMonth: [{ $match: { status: "paid", paidOn: { $gte: month } } }, { $group: { _id: null, n: { $sum: 1 }, a: { $sum: { $toDecimal: "$amount" } } } }],
            rejected: [{ $match: { status: "rejected", requestDate: { $gte: month } } }, { $count: "n" }],
          },
        },
      ]);
    const open = await col<AdvanceRow>("driver_advances")
      .find({ deletedAt: null, ...this.outstandingFilter(s) }, { projection: { amount: 1, settledAmount: 1, recoveredAmount: 1 } })
      .toArray();
    const toReview = await col("driver_advances").countDocuments({ deletedAt: null, needsReview: true });
    const pick = (x: { n: number; a: unknown }[] | undefined) => ({ count: x?.[0]?.n ?? 0, amount: decOut(x?.[0]?.a) });
    return {
      requested: pick(row?.requested),
      paidToday: pick(row?.paidToday),
      paidThisMonth: pick(row?.paidMonth),
      rejectedThisMonth: row?.rejected?.[0]?.n ?? 0,
      outstanding: { count: open.length, amount: fromPaise(open.reduce((t, a) => t + Math.max(0, leftP(a)), 0)) },
      toReview,
    };
  }

  /** A driver's advances paid in one month (YYYY-MM, by the day paid), with totals per type and the last six months. */
  async statement(actor: AuthContext, driverId: string, month: string): Promise<DriverAdvanceStatement> {
    const driver = found(await col("drivers").findOne({ _id: driverId, deletedAt: null }, { projection: { name: 1, phone: 1 } }), "Driver");
    const rows = await col<AdvanceRow>("driver_advances")
      .find({ driverId, deletedAt: null, status: "paid", paidOn: { $gte: `${month}-01`, $lte: lastDayOfMonth(month) } }, { sort: { paidOn: -1, _id: -1 } })
      .toArray();
    const totalsByType: Partial<Record<AdvanceType, string>> = {};
    for (const r of rows) totalsByType[r.type as AdvanceType] = fixed(sumDecimals([totalsByType[r.type as AdvanceType], r.amount]), 2);
    const total = fixed(sumDecimals(rows.map((r) => r.amount)), 2);
    const months = await col("driver_advances")
      .aggregate<{ _id: string; total: unknown; count: number }>([
        { $match: { driverId, deletedAt: null, status: "paid", paidOn: { $gte: `${addMonths(month, -5)}-01` } } },
        { $group: { _id: { $substrBytes: ["$paidOn", 0, 7] }, total: { $sum: { $toDecimal: "$amount" } }, count: { $sum: 1 } } },
        { $sort: { _id: -1 } },
      ]);
    return {
      driver: { id: driver._id, name: driver.name as string, phone: driver.phone as string },
      month,
      items: await this.toItems(actor, rows),
      totalsByType,
      total,
      months: months.map((m) => ({ month: m._id, total: decOut(m.total), count: m.count })),
    };
  }

  /** One advance with its settlements and who did what (from the audit log). */
  async detail(actor: AuthContext, id: string, self?: { driverId: string }): Promise<AdvanceDetail> {
    const row = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, deletedAt: null, ...(self ? { driverId: self.driverId } : {}) }), "Advance");
    const settlements = await col<SettlementRow>("advance_settlements").find({ advanceId: id }, { sort: { submittedAt: 1 } }).toArray();
    const audits = await col("audit_logs")
      .find({ entityId: { $in: [id, ...settlements.map((x) => x._id)] } }, { sort: { occurredAt: 1 }, projection: { action: 1, occurredAt: 1, actorId: 1, actorName: 1, after: 1 } })
      .toArray();
    const who = (actorId: unknown, name: unknown) => (self ? (actorId === actor.userId ? "You" : "Office") : ((name as string | null) ?? null));
    const history: AdvanceHistoryItem[] = [];
    const seen = new Set(audits.map((a) => a.action as string));
    // Imported advances have no audit rows for these steps: show them from the record itself.
    if (!seen.has("advance.requested")) history.push({ at: row.requestedAt.toISOString(), label: "Advance recorded", detail: row.importKey ? "Imported from the Excel sheet" : null, actor: null });
    if (row.status === "paid" && !seen.has("advance.paid") && row.decidedAt)
      history.push({ at: row.decidedAt.toISOString(), label: "Payment recorded", detail: [row.paymentReference, row.paidOn].filter(Boolean).join(" · ") || null, actor: null });
    for (const a of audits) {
      const after = (a.after ?? {}) as Record<string, unknown>;
      const amt = after.amount != null ? rupees(Number(after.amount)) : null;
      const label = AUDIT_LABELS[a.action as string];
      if (!label) continue;
      const detail =
        a.action === "advance.requested"
          ? [amt, ADVANCE_TYPE_LABELS[after.type as AdvanceType]].filter(Boolean).join(" · ")
          : a.action === "advance.paid"
            ? [after.paymentReference, after.paidOn].filter(Boolean).join(" · ")
            : a.action === "advance.rejected"
              ? ((after.reason as string | null) ?? null)
              : a.action === "advance.query_raised"
                ? ((after.text as string) ?? null)
                : a.action === "advance.query_resolved"
                  ? ((after.reply as string) ?? null)
                  : String(a.action).startsWith("advance.settlement") || a.action === "advance.recovery_recorded" || a.action === "advance.written_off"
                    ? [amt, after.label, after.reason].filter(Boolean).join(" · ")
                    : null;
      history.push({ at: (a.occurredAt as Date).toISOString(), label, detail: detail || null, actor: who(a.actorId, a.actorName) });
    }
    history.sort((x, y) => x.at.localeCompare(y.at));
    const names = await this.userNames(settlements.flatMap((x) => [x.submittedBy, x.decidedBy]));
    return {
      advance: (await this.toItems(actor, [row]))[0]!,
      settlements: settlements.map((x) => this.settlementItem(x, self ? (uid) => (uid === actor.userId ? "You" : uid ? "Office" : null) : (uid) => (uid ? (names.get(uid) ?? null) : null))),
      history,
    };
  }

  // ── request / decide ──

  async create(actor: AuthContext, input: AdvanceInput): Promise<AdvanceItem> {
    if (input.payment && !actor.permissions.has("advance.pay" as never)) throw Errors.forbidden("Only accounts can record the payment.");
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
      if (input.payment) {
        if ((input.payment.paidOn ?? todayIST()) < requestDate) throw Errors.validation([{ path: "payment.paidOn", message: "The payment date cannot be before the advance date." }]);
        await this.markPaid(actor, found(await col<AdvanceRow>("driver_advances").findOne({ _id: id }), "Advance"), input.payment);
      }
    });
    return this.get(actor, id);
  }

  async pay(actor: AuthContext, id: string, input: PayAdvanceRequest & { version: number }): Promise<AdvanceItem> {
    await tx(async () => {
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, deletedAt: null }), "Advance");
      assertVersion(a, input.version);
      await this.markPaid(actor, a, input);
    });
    return this.get(actor, id);
  }

  /** Record the money sent (inside the caller's transaction): posts the driver expense once. */
  private async markPaid(actor: AuthContext, a: AdvanceRow, input: PayAdvanceRequest): Promise<void> {
    if (a.status !== "requested") throw Errors.conflict(`This advance is already ${a.status}.`);
    const reused = await col("driver_advances").findOne({ _id: { $ne: a._id }, paymentReference: input.paymentReference, importKey: null, deletedAt: null }, { projection: { code: 1 } });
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
      financeEntryId = ((await sys("finance_entries").findOne({ tenantId: a.tenantId, source: "advance", sourceId: a._id, reversesId: null }, { projection: { _id: 1 } }))?._id as string | undefined) ?? null;
    }
    await col("driver_advances").updateOne(
      { _id: a._id },
      {
        $set: { status: "paid", paymentReference: input.paymentReference, paymentMode: input.paymentMode, paidOn, decidedBy: actor.userId, decidedAt: new Date(), financeEntryId, updatedBy: actor.userId },
        $inc: bumpVersion,
      },
    );
    await auditService.record({ action: "advance.paid", entityType: "advance", entityId: a._id, before: { status: a.status }, after: { status: "paid", paymentReference: input.paymentReference, paymentMode: input.paymentMode, paidOn } });
    await this.replaceSheetCharge(actor, a);
    if (input.deduct && input.deduct > 0) await this.deductFromPayment(actor, a, input.deduct, paidOn, input.paymentReference);
    await eventsService.emit({ type: "advance.paid", aggregateType: "advance", aggregateId: a._id, vendorId: a.vendorId, payload: { advanceId: a._id, code: a.code, amount: a.amount } });
    await this.notify(a.driverId, `Advance paid · ${rupees(Number(a.amount))}`, `${a.code}: ${ADVANCE_TYPE_LABELS[a.type as AdvanceType] ?? a.type} advance sent on ${paidOn} (ref ${input.paymentReference}).`);
  }

  /**
   * Recover the driver's unsettled advances from this payment, oldest first. The driver is paid
   * the amount less the deduction; each deduction is an approved recovery on the older advance and
   * lowers its driver expense, so nothing is counted twice. Inside the payment's transaction.
   */
  private async deductFromPayment(actor: AuthContext, a: AdvanceRow, deduct: number, paidOn: string, reference: string): Promise<void> {
    if (!actor.permissions.has("advance.pay" as never)) throw Errors.forbidden();
    if (!a.driverId) throw Errors.validation([{ path: "deduct", message: "Only a driver's advance can recover an earlier balance." }]);
    if (paise(deduct) > paise(a.amount)) throw Errors.validation([{ path: "deduct", message: "The deduction cannot be more than the advance." }]);
    const s = await this.settings();
    const open = (await col<AdvanceRow>("driver_advances").find({ driverId: a.driverId, _id: { $ne: a._id }, deletedAt: null, status: "paid", cleared: { $ne: true } }, { sort: { paidOn: 1, _id: 1 } }).toArray()).filter(
      (r) => this.tracked(r, s) && leftP(r) - paise(r.pendingAmount) > 0,
    );
    let todo = paise(deduct);
    const available = open.reduce((t, r) => t + (leftP(r) - paise(r.pendingAmount)), 0);
    if (todo > available) throw Errors.validation([{ path: "deduct", message: `Only ${rupees(available / 100)} is recoverable from this driver.` }]);
    for (const old of open) {
      if (todo <= 0) break;
      const take = Math.min(todo, leftP(old) - paise(old.pendingAmount));
      todo -= take;
      const id = uuidv7();
      await col("advance_settlements").insertOne({
        _id: id, id, tenantId: old.tenantId, vendorId: old.vendorId, advanceId: old._id, driverId: old.driverId, kind: "recovery", status: "approved", amount: fromPaise(take),
        category: null, mode: "advance_deduction", reference: `${a.code}/${old.code}`, date: paidOn < (old.paidOn ?? old.requestDate) ? (old.paidOn ?? old.requestDate) : paidOn,
        note: `Deducted from advance ${a.code} (UTR ${reference})`, byRecipient: false, submittedBy: actor.userId, submittedAt: new Date(), decidedBy: actor.userId, decidedAt: new Date(),
        rejectReason: null, financeEntryId: null, version: 1,
      } as never);
      const row = found(await col<SettlementRow>("advance_settlements").findOne({ _id: id }), "Settlement");
      await col("driver_advances").updateOne({ _id: old._id }, { $inc: bumpVersion });
      await this.postRecovery(old, row);
      await auditService.record({ action: "advance.recovery_recorded", entityType: "advance_settlement", entityId: id, after: { advanceId: old._id, code: old.code, amount: fromPaise(take), label: `Deducted from ${a.code}`, status: "approved", deductedFrom: a._id } });
      await this.recalc(old._id);
    }
    await col("driver_advances").updateOne({ _id: a._id }, { $set: { deductedAmount: money(deduct) } });
    await auditService.record({ action: "advance.deducted", entityType: "advance", entityId: a._id, after: { deduct: money(deduct), netPaid: money(Number(a.amount) - deduct) } });
  }

  /**
   * Every driver with money still to recover from settled or running trips: the "Recoverable from
   * drivers" list, oldest first, plus what admins wrote off (the loss line).
   */
  async recoverable(): Promise<RecoverableReport> {
    const s = await this.settings();
    const rows = await col<AdvanceRow>("driver_advances").find({ deletedAt: null, driverId: { $ne: null }, ...this.outstandingFilter(s) }).toArray();
    const by = new Map<string, { paise: number; trips: Set<string>; advances: number; oldest: string }>();
    for (const r of rows) {
      const left = leftP(r);
      if (left <= 0) continue;
      const g = by.get(r.driverId!) ?? { paise: 0, trips: new Set<string>(), advances: 0, oldest: "9999-12-31" };
      g.paise += left;
      g.advances++;
      if (r.tripId) g.trips.add(r.tripId);
      const paid = r.paidOn ?? r.requestDate;
      if (paid < g.oldest) g.oldest = paid;
      by.set(r.driverId!, g);
    }
    const drivers = await col("drivers").find({ _id: { $in: [...by.keys()] } }, { projection: { name: 1, phone: 1, status: 1, active: 1 } }).toArray();
    const info = new Map(drivers.map((d) => [d._id as string, d]));
    const today = Date.parse(`${todayIST()}T00:00:00Z`);
    const items: RecoverableDriver[] = [...by.entries()]
      .map(([driverId, g]) => {
        const d = info.get(driverId);
        return {
          driverId,
          name: (d?.name as string | undefined) ?? "—",
          phone: (d?.phone as string | undefined) ?? null,
          active: d?.status ? d.status !== "inactive" : d?.active !== false,
          trips: g.trips.size,
          advances: g.advances,
          amount: fromPaise(g.paise),
          ageDays: Math.max(0, Math.round((today - Date.parse(`${g.oldest}T00:00:00Z`)) / 86_400_000)),
        };
      })
      .sort((x, y) => y.ageDays - x.ageDays || Number(y.amount) - Number(x.amount));
    const written = await col<AdvanceRow>("driver_advances").find({ deletedAt: null, status: "paid", writtenOffAmount: { $gt: "0.00" } }, { projection: { writtenOffAmount: 1 } }).toArray();
    return {
      items,
      total: fromPaise(items.reduce((t, i) => t + paise(i.amount), 0)),
      writtenOff: { count: written.length, amount: fromPaise(written.reduce((t, r) => t + paise(r.writtenOffAmount), 0)) },
    };
  }

  /**
   * Loading and unloading are lane costs: the booking sheet may already carry them for the trip
   * (imported as an expense). When the same charge is paid as an advance, the payment is the real
   * cost: the sheet's line is reversed so the trip is not charged twice.
   */
  private async replaceSheetCharge(actor: AuthContext, a: AdvanceRow): Promise<void> {
    if (!a.tripId || (a.type !== "loading" && a.type !== "unloading")) return;
    const description = a.type === "loading" ? "Loading charges" : "Unloading charges";
    const lines = await col("finance_entries")
      .find({ tripId: a.tripId, kind: "expense", source: "manual", description, status: "posted", reversesId: null, reversedById: null }, { projection: { version: 1, total: 1 } })
      .toArray();
    for (const e of lines) {
      await financeService.reverse(actor, e._id as string, { reason: `Paid as advance ${a.code}`, version: Number(e.version ?? 1) });
      await auditService.record({ action: "advance.replaced_sheet_charge", entityType: "advance", entityId: a._id, after: { entryId: e._id, total: e.total, description } });
    }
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

  // ── settlements and recoveries ──

  /**
   * Account for part of a paid advance. Accounts (advance.pay) record approved settlements and
   * recoveries directly; the payee and operations submit settlements for accounts to approve.
   * Submitted and approved amounts together can never exceed the advance.
   */
  async addSettlement(actor: AuthContext, advanceId: string, input: SettlementInput, self?: { driverId: string }): Promise<AdvanceDetail> {
    const accounts = !self && actor.permissions.has("advance.pay" as never);
    if (!self && !accounts && !actor.permissions.has("advance.request" as never)) throw Errors.forbidden();
    if (input.kind === "recovery" && !accounts) throw Errors.forbidden("Only accounts record money coming back.");
    // Writing off is a company loss: only an admin (who can change organization settings), always with a reason.
    if (input.kind === "recovery" && input.mode === "write_off") {
      if (!actor.permissions.has("tenant.settings.update" as never)) throw Errors.forbidden("Only an admin can write off an advance balance.");
      if ((input.note?.trim().length ?? 0) < 5) throw Errors.validation([{ path: "note", message: "Give the reason for the write-off" }]);
    }
    if (input.kind === "recovery" && input.mode === "advance_deduction") throw Errors.validation([{ path: "mode", message: "A deduction is made when the next advance is paid." }]);
    const id = uuidv7();
    await tx(async () => {
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: advanceId, deletedAt: null, ...(self ? { driverId: self.driverId } : {}) }), "Advance");
      if (a.status !== "paid") throw Errors.conflict("Only a paid advance can be settled.");
      const s = await this.settings();
      if (!this.tracked(a, s)) throw Errors.conflict("This advance needs no settlement: its type is not settled, or it was paid before settlement tracking started.");
      const date = input.date ?? todayIST();
      if (date > todayIST()) throw Errors.validation([{ path: "date", message: "The date cannot be in the future." }]);
      if (date < (a.paidOn ?? a.requestDate)) throw Errors.validation([{ path: "date", message: `The advance was paid on ${a.paidOn}; use that day or later.` }]);
      // Taking the advance's version first makes concurrent settlements on it run one after another.
      await col("driver_advances").updateOne({ _id: a._id }, { $inc: bumpVersion });
      const rows = await col<SettlementRow>("advance_settlements").find({ advanceId: a._id, status: { $in: ["submitted", "approved"] } }).toArray();
      const used = rows.reduce((t, r) => t + paise(r.amount), 0);
      const left = paise(a.amount) - used;
      if (paise(input.amount) > left) {
        throw Errors.validation([{ path: "amount", message: left > 0 ? `Only ${rupees(left / 100)} of this advance is left to settle.` : "Nothing is left to settle on this advance." }]);
      }
      const amount = money(input.amount);
      const recent = Date.now() - 10 * 60_000;
      const twin = rows.find(
        (r) => r.kind === input.kind && r.amount === amount && r.date === date && (r.category ?? null) === (input.category ?? null) && (r.mode ?? null) === (input.mode ?? null) && r.submittedAt.getTime() > recent,
      );
      if (twin) throw Errors.conflict("This settlement was just recorded. Check the list before adding it again.");
      if (input.kind === "recovery" && input.reference) {
        const reused = await col("advance_settlements").findOne({ kind: "recovery", reference: input.reference, status: { $ne: "rejected" } }, { projection: { _id: 1 } });
        if (reused) throw Errors.validation([{ path: "reference", message: "This reference is already recorded on another recovery." }]);
      }
      const now = new Date();
      const approved = accounts;
      const row: Omit<SettlementRow, "createdAt" | "updatedAt"> = {
        _id: id,
        id,
        tenantId: a.tenantId,
        vendorId: a.vendorId,
        advanceId: a._id,
        driverId: a.driverId,
        kind: input.kind,
        status: approved ? "approved" : "submitted",
        amount,
        category: input.kind === "expense" ? (input.category ?? "other") : null,
        mode: input.kind === "recovery" ? (input.mode ?? null) : null,
        reference: input.reference || null,
        date,
        note: input.note || null,
        byRecipient: !!self,
        submittedBy: actor.userId,
        submittedAt: now,
        decidedBy: approved ? actor.userId : null,
        decidedAt: approved ? now : null,
        rejectReason: null,
        financeEntryId: null,
        version: 1,
      };
      await col("advance_settlements").insertOne(row);
      if (approved && input.kind === "recovery") await this.postRecovery(a, row as SettlementRow);
      const label = settlementLabel(row as SettlementRow);
      await auditService.record({
        action: input.mode === "write_off" ? "advance.written_off" : input.kind === "recovery" ? "advance.recovery_recorded" : approved ? "advance.settlement_approved" : "advance.settlement_submitted",
        entityType: "advance_settlement",
        entityId: id,
        after: { advanceId: a._id, code: a.code, amount, label, status: row.status, byRecipient: !!self },
      });
      await this.recalc(a._id);
      if (approved && !self) await this.notify(a.driverId, `${input.kind === "recovery" ? "Recovery" : "Settlement"} recorded · ${rupees(input.amount)}`, `${a.code}: ${label}.`);
    });
    return this.detail(actor, advanceId, self);
  }

  /** Accounts approve or reject a submitted settlement. */
  async decideSettlement(actor: AuthContext, settlementId: string, approve: boolean, input: { version: number; reason?: string }): Promise<AdvanceDetail> {
    if (!approve && (input.reason?.trim().length ?? 0) < 3) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
    let advanceId = "";
    await tx(async () => {
      const x = found(await col<SettlementRow>("advance_settlements").findOne({ _id: settlementId }), "Settlement");
      assertVersion(x, input.version);
      if (x.status !== "submitted") throw Errors.conflict(`This settlement is already ${x.status}.`);
      advanceId = x.advanceId;
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: x.advanceId, deletedAt: null }), "Advance");
      await col("driver_advances").updateOne({ _id: a._id }, { $inc: bumpVersion });
      const status = approve ? "approved" : "rejected";
      await col("advance_settlements").updateOne(
        { _id: x._id },
        { $set: { status, decidedBy: actor.userId, decidedAt: new Date(), rejectReason: approve ? null : input.reason!.trim() }, $inc: bumpVersion },
      );
      await auditService.record({
        action: approve ? "advance.settlement_approved" : "advance.settlement_rejected",
        entityType: "advance_settlement",
        entityId: x._id,
        before: { status: x.status },
        after: { advanceId: a._id, code: a.code, amount: x.amount, label: settlementLabel(x), status, reason: approve ? null : input.reason!.trim() },
      });
      await this.recalc(a._id);
      await this.notify(
        a.driverId,
        `Settlement ${approve ? "approved" : "not accepted"} · ${rupees(Number(x.amount))}`,
        `${a.code}: ${settlementLabel(x)}${approve ? "" : ` — ${input.reason!.trim()}`}.`,
        approve ? "info" : "warning",
      );
    });
    return this.detail(actor, advanceId);
  }

  /**
   * Finance settles a trip's advances in one step: every settlement still waiting for approval on
   * the trip's paid advances is approved through decideSettlement (same checks, notifications and
   * audit rows as one by one). What is still with the driver afterwards stays open: the balance is
   * reported, never written off or recovered here. Returns the trip's totals after the step.
   */
  async settleTrip(actor: AuthContext, tripId: string): Promise<{ approved: number; summary: TripAdvanceSummary }> {
    if (!actor.permissions.has("advance.pay" as never)) throw Errors.forbidden();
    let approved = 0;
    await tx(async () => {
      found(await col("trips").findOne({ _id: tripId, deletedAt: null }, { projection: { _id: 1 } }), "Trip");
      const advances = await col<AdvanceRow>("driver_advances").find({ tripId, status: "paid", deletedAt: null }, { sort: { requestedAt: 1 } }).toArray();
      const waiting = await col<SettlementRow>("advance_settlements")
        .find({ advanceId: { $in: advances.map((a) => a._id) }, status: "submitted" }, { sort: { submittedAt: 1 } })
        .toArray();
      if (!waiting.length) throw Errors.conflict("Nothing is waiting for approval on this trip.");
      for (const x of waiting) {
        await this.decideSettlement(actor, x._id, true, { version: x.version });
        approved++;
      }
      await auditService.record({
        action: "advance.trip_settled",
        entityType: "trip",
        entityId: tripId,
        after: { approved, advances: advances.map((a) => a.code) },
      });
    });
    const after = await col<AdvanceRow>("driver_advances").find({ tripId, deletedAt: null }).toArray();
    const settings = await this.settings();
    return { approved, summary: summarizeTripAdvances(after.map((a) => ({ status: a.status, amount: a.amount, balance: this.balance(a, settings) }))) };
  }

  /** A cash, bank or UPI return lowers the driver expense the payment posted (same trip and vehicle). */
  private async postRecovery(a: AdvanceRow, x: SettlementRow): Promise<void> {
    if (!a.vendorId || !POSTING_RECOVERY.has(x.mode ?? "")) return;
    const negative = `-${x.amount}`;
    await postAutomatic({
      tenantId: a.tenantId,
      vendorId: a.vendorId,
      kind: "expense",
      categoryCode: "driver",
      source: "advance",
      sourceId: x._id,
      at: new Date(`${x.date}T12:00:00+05:30`),
      amount: negative,
      total: negative,
      vehicleId: a.vehicleId,
      tripId: a.tripId,
      driverId: a.driverId,
      reference: x.reference,
      description: `Recovered from advance ${a.code} (${RECOVERY_MODE_LABELS[x.mode as RecoveryMode] ?? x.mode})`,
    });
    const entry = await sys("finance_entries").findOne({ tenantId: a.tenantId, source: "advance", sourceId: x._id, reversesId: null }, { projection: { _id: 1 } });
    await col("advance_settlements").updateOne({ _id: x._id }, { $set: { financeEntryId: (entry?._id as string | undefined) ?? null } });
  }

  /** Keep the advance's totals in step with its settlement rows (inside the caller's transaction). */
  private async recalc(advanceId: string): Promise<void> {
    const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: advanceId }), "Advance");
    const rows = await col<SettlementRow>("advance_settlements").find({ advanceId }, { projection: { kind: 1, status: 1, amount: 1, mode: 1 } }).toArray();
    const sum = (f: (r: SettlementRow) => boolean) => rows.filter(f).reduce((t, r) => t + paise(r.amount), 0);
    const settled = sum((r) => r.kind === "expense" && r.status === "approved");
    const recovered = sum((r) => r.kind === "recovery" && r.status === "approved" && r.mode !== "write_off");
    const writtenOff = sum((r) => r.kind === "recovery" && r.status === "approved" && r.mode === "write_off");
    const pending = sum((r) => r.status === "submitted");
    if (settled + recovered + writtenOff > paise(a.amount)) throw Errors.conflict("Settlements would exceed the advance.");
    const openQuery = !!a.query && !a.query.resolvedAt;
    await col("driver_advances").updateOne(
      { _id: advanceId },
      { $set: { settledAmount: fromPaise(settled), recoveredAmount: fromPaise(recovered), writtenOffAmount: fromPaise(writtenOff), pendingAmount: fromPaise(pending), cleared: settled + recovered + writtenOff >= paise(a.amount), needsReview: pending > 0 || openQuery } },
    );
  }

  // ── the payee's side: acknowledge, query ──

  async acknowledge(actor: AuthContext, id: string, self: { driverId: string }): Promise<AdvanceDetail> {
    await tx(async () => {
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, driverId: self.driverId, deletedAt: null }), "Advance");
      if (a.status !== "paid") throw Errors.conflict("Only a paid advance can be acknowledged.");
      if (a.acknowledgedAt) return;
      await col("driver_advances").updateOne({ _id: id }, { $set: { acknowledgedAt: new Date(), acknowledgedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({ action: "advance.acknowledged", entityType: "advance", entityId: id, after: { code: a.code, amount: a.amount } });
    });
    return this.detail(actor, id, self);
  }

  /** The payee says something is wrong (amount, not received…). The record itself is not changed. */
  async raiseQuery(actor: AuthContext, id: string, text: string, self: { driverId: string }): Promise<AdvanceDetail> {
    await tx(async () => {
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, driverId: self.driverId, deletedAt: null }), "Advance");
      if (a.query && !a.query.resolvedAt) throw Errors.conflict("You already have an open query on this advance. The office will reply to it.");
      await col("driver_advances").updateOne(
        { _id: id },
        { $set: { query: { text, raisedAt: new Date(), raisedBy: actor.userId, reply: null, resolvedAt: null, resolvedBy: null }, needsReview: true }, $inc: bumpVersion },
      );
      await auditService.record({ action: "advance.query_raised", entityType: "advance", entityId: id, after: { code: a.code, text } });
    });
    return this.detail(actor, id, self);
  }

  async resolveQuery(actor: AuthContext, id: string, input: { reply: string; version: number }): Promise<AdvanceDetail> {
    if (!["advance.request", "advance.pay"].some((p) => actor.permissions.has(p as never))) throw Errors.forbidden();
    await tx(async () => {
      const a = found(await col<AdvanceRow>("driver_advances").findOne({ _id: id, deletedAt: null }), "Advance");
      assertVersion(a, input.version);
      if (!a.query || a.query.resolvedAt) throw Errors.conflict("There is no open query on this advance.");
      await col("driver_advances").updateOne(
        { _id: id },
        { $set: { "query.reply": input.reply, "query.resolvedAt": new Date(), "query.resolvedBy": actor.userId, needsReview: paise(a.pendingAmount) > 0 }, $inc: bumpVersion },
      );
      await auditService.record({ action: "advance.query_resolved", entityType: "advance", entityId: id, after: { code: a.code, reply: input.reply } });
      await this.notify(a.driverId, `Reply on ${a.code}`, input.reply);
    });
    return this.detail(actor, id);
  }

  // ── the payee's account ──

  /** The driver linked to the signed-in user (drivers sign in with their phone). */
  async selfDriver(actor: AuthContext): Promise<{ driverId: string }> {
    const d = await col("drivers").findOne({ userId: actor.userId, deletedAt: null }, { projection: { _id: 1 } });
    if (!d) throw Errors.forbidden("This sign-in is not linked to a driver.");
    return { driverId: d._id };
  }

  async account(actor: AuthContext, driverId: string): Promise<AdvanceAccount> {
    const d = found(await col("drivers").findOne({ _id: driverId, deletedAt: null }, { projection: { name: 1, phone: 1 } }), "Driver");
    const s = await this.settings();
    const [rows, assignment, settlements] = await Promise.all([
      col<AdvanceRow>("driver_advances").find({ driverId, deletedAt: null }, { sort: { _id: -1 }, limit: 1000 }).toArray(),
      col("vehicle_driver_assignments").findOne({ driverId, endsAt: null }, { projection: { vehicleId: 1 } }),
      col<SettlementRow>("advance_settlements").find({ driverId }, { sort: { submittedAt: -1 }, limit: 20 }).toArray(),
    ]);
    const vehicle = assignment ? await col("vehicles").findOne({ _id: assignment.vehicleId as string }, { projection: { registrationNumber: 1 } }) : null;
    const t = { received: 0, receivedCount: 0, settled: 0, recovered: 0, outstanding: 0, untracked: 0, pending: 0, pendingCount: 0 };
    const paid = rows.filter((r) => r.status === "paid");
    for (const r of paid) {
      t.received += paise(r.amount);
      t.receivedCount++;
      if (!this.tracked(r, s)) {
        t.untracked += paise(r.amount);
        continue;
      }
      t.settled += paise(r.settledAmount);
      t.recovered += paise(r.recoveredAmount);
      t.outstanding += Math.max(0, leftP(r));
      t.pending += paise(r.pendingAmount);
    }
    t.pendingCount = await col("advance_settlements").countDocuments({ driverId, status: "submitted" });
    const open = paid.filter((r) => this.tracked(r, s) && !r.cleared && leftP(r) > 0).reverse();
    const codes = new Map(rows.map((r) => [r._id, r.code]));
    const movements: AdvanceAccount["movements"] = [
      ...paid.filter((r) => r.decidedAt).map((r) => ({ at: r.decidedAt!.toISOString(), kind: "paid" as const, amount: r.amount, advanceId: r._id, code: r.code, label: `${ADVANCE_TYPE_LABELS[r.type as AdvanceType] ?? r.type} advance paid` })),
      ...settlements.map((x) => ({
        at: (x.decidedAt ?? x.submittedAt).toISOString(),
        kind: x.status === "submitted" ? ("submitted" as const) : x.status === "rejected" ? ("rejected" as const) : x.kind === "recovery" ? ("recovered" as const) : ("settled" as const),
        amount: x.amount,
        advanceId: x.advanceId,
        code: codes.get(x.advanceId) ?? "",
        label: settlementLabel(x),
      })),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 12);
    const items = await this.toItems(actor, [...open, ...rows.slice(0, 10)]);
    const byId = new Map(items.map((i) => [i.id, i]));
    return {
      driver: { id: d._id, name: d.name as string, phone: d.phone as string, vehicle: (vehicle?.registrationNumber as string | undefined) ?? null },
      totals: {
        received: fromPaise(t.received),
        receivedCount: t.receivedCount,
        settled: fromPaise(t.settled),
        recovered: fromPaise(t.recovered),
        outstanding: fromPaise(t.outstanding),
        untracked: fromPaise(t.untracked),
        pending: fromPaise(t.pending),
        pendingCount: t.pendingCount,
      },
      open: open.map((r) => byId.get(r._id)!),
      recent: rows.slice(0, 10).map((r) => byId.get(r._id)!),
      movements,
      settleFrom: s.settleFrom,
    };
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
      const prev = d.bankAccount as BankStored | undefined;
      // A different account replacing one on file is flagged to whoever pays next.
      if (prev && (prev.last4 !== stored.last4 || prev.ifsc !== stored.ifsc || decryptOrNull(prev.accountNumberEnc) !== input.accountNumber)) {
        Object.assign(stored, { changedAt: new Date(), changedBy: actor.userName ?? null, previousLast4: prev.last4 });
      } else if (prev?.changedAt) {
        Object.assign(stored, { changedAt: prev.changedAt, changedBy: prev.changedBy ?? null, previousLast4: prev.previousLast4 ?? null });
      }
      await col("drivers").updateOne({ _id: driverId }, { $set: { bankAccount: stored, updatedBy: actor.userId }, $inc: bumpVersion });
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
    const changedAt = b.changedAt ? new Date(b.changedAt) : null;
    const recentChange =
      changedAt && Date.now() - changedAt.getTime() < BANK_CHANGE_WARNING_MS ? { at: changedAt.toISOString(), by: b.changedBy ?? null, previousLast4: b.previousLast4 ?? "????" } : null;
    return { accountName: b.accountName, accountNumber, ifsc: b.ifsc, bankName: b.bankName, recentChange };
  }

  /** In-app message to the driver's own sign-in (their bell / account page), when they have one. */
  private async notify(driverId: string | null, title: string, body: string, severity: "info" | "warning" = "info"): Promise<void> {
    if (!driverId) return;
    const d = await col("drivers").findOne({ _id: driverId }, { projection: { userId: 1, tenantId: 1 } });
    if (!d?.userId) return;
    const id = uuidv7();
    const now = new Date();
    await col("notification_deliveries").insertOne({
      _id: id,
      id,
      tenantId: d.tenantId as string,
      alertId: null,
      kind: "advance",
      channel: "in_app",
      userId: d.userId as string,
      targetId: null,
      address: null,
      title,
      body,
      severity,
      status: "delivered",
      attempts: 0,
      nextAttemptAt: now,
      provider: "in_app",
      providerMessageId: null,
      error: null,
      sentAt: now,
      deliveredAt: now,
      readAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  private async userNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const users = await sys("users").find({ _id: { $in: unique } }, { projection: { name: 1 } }).toArray();
    return new Map(users.map((u) => [u._id as string, u.name as string]));
  }

  private settlementItem(x: SettlementRow, name: (userId: string | null) => string | null): AdvanceSettlementItem {
    return {
      id: x._id,
      kind: x.kind,
      status: x.status,
      amount: x.amount,
      category: (x.category as SettlementCategory | null) ?? null,
      mode: (x.mode as RecoveryMode | null) ?? null,
      reference: x.reference,
      date: x.date,
      note: x.note,
      byRecipient: x.byRecipient,
      submittedBy: name(x.submittedBy),
      submittedAt: x.submittedAt.toISOString(),
      decidedBy: name(x.decidedBy),
      decidedAt: x.decidedAt?.toISOString() ?? null,
      rejectReason: x.rejectReason,
      financeEntryId: x.financeEntryId,
      version: x.version,
    };
  }

  private async toItems(actor: AuthContext, rows: AdvanceRow[]): Promise<AdvanceItem[]> {
    if (!rows.length) return [];
    const ids = (k: "driverId" | "vehicleId" | "tripId") => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
    const month = `${todayIST().slice(0, 8)}01`;
    const [drivers, vehicles, trips, monthTotals, settings] = await Promise.all([
      col("drivers").find({ _id: { $in: ids("driverId") } }, { projection: { name: 1, phone: 1, bankAccount: 1 } }).toArray(),
      col("vehicles").find({ _id: { $in: ids("vehicleId") } }, { projection: { registrationNumber: 1 } }).toArray(),
      col("trips").find({ _id: { $in: ids("tripId") } }, { projection: { code: 1 } }).toArray(),
      col("driver_advances")
        .aggregate<{ _id: string; total: unknown }>([
          { $match: { driverId: { $in: ids("driverId") }, status: "paid", paidOn: { $gte: month }, deletedAt: null } },
          { $group: { _id: "$driverId", total: { $sum: { $toDecimal: "$amount" } } } },
        ]),
      this.settings(),
    ]);
    const driver = new Map(drivers.map((d) => [d._id, d]));
    const vehicle = new Map(vehicles.map((v) => [v._id, v]));
    const trip = new Map(trips.map((t) => [t._id, t]));
    const monthTotal = new Map(monthTotals.map((m) => [m._id, paise(decOut(m.total))]));
    return rows.map((r) => {
      const d = r.driverId ? driver.get(r.driverId) : undefined;
      const v = r.vehicleId ? vehicle.get(r.vehicleId) : undefined;
      const t = r.tripId ? trip.get(r.tripId) : undefined;
      // Paid to this payee this month, not counting this advance itself.
      const own = r.status === "paid" && (r.paidOn ?? "") >= month ? paise(r.amount) : 0;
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
        payeeMonthTotal: fromPaise(Math.max(0, (r.driverId ? (monthTotal.get(r.driverId) ?? 0) : 0) - own)),
        balance: this.balance(r, settings),
        acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
        query: r.query
          ? { text: r.query.text, raisedAt: r.query.raisedAt.toISOString(), reply: r.query.reply, resolvedAt: r.query.resolvedAt?.toISOString() ?? null, resolvedBy: r.query.resolvedBy }
          : null,
        version: r.version,
      };
    });
  }
}

const AUDIT_LABELS: Record<string, string> = {
  "advance.requested": "Advance requested",
  "advance.paid": "Payment recorded",
  "advance.written_off": "Written off by admin",
  "advance.deducted": "Earlier balance deducted",
  "advance.rejected": "Request rejected",
  "advance.cancelled": "Request cancelled",
  "advance.acknowledged": "Receipt acknowledged",
  "advance.query_raised": "Query raised",
  "advance.query_resolved": "Query answered",
  "advance.settlement_submitted": "Settlement submitted",
  "advance.settlement_approved": "Settlement approved",
  "advance.settlement_rejected": "Settlement not accepted",
  "advance.recovery_recorded": "Money recovered",
};

function settlementLabel(x: Pick<SettlementRow, "kind" | "category" | "mode" | "note">): string {
  const base = x.kind === "recovery" ? (RECOVERY_MODE_LABELS[x.mode as RecoveryMode] ?? "Recovered") : `Spent on ${(SETTLEMENT_CATEGORY_LABELS[x.category as SettlementCategory] ?? "other").toLowerCase()}`;
  return x.note ? `${base} (${x.note})` : base;
}

export const advancesService = new AdvancesService();
