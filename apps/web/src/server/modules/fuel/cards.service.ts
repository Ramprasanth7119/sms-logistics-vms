import "server-only";
import { createHash } from "node:crypto";
import type { CardAssignRequest, CardFlag, CardInput, CardItem, CardType, CardUpdate, Page, StatementLine, StatementLineItem, StatementResult } from "@vms/contracts";
import { addDays, type CardHolding, compareDecimals, fixed, holderOnDate, matchCard, normalizeCardNumber, uuidv7, zonedMidnight } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { AppError, Errors } from "@/server/core/errors";
import { col, constraintName, type Doc, isUniqueViolation, sys, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, definedOnly, found, likeRegex } from "@/server/core/query";
import { tenantSettings } from "@/server/core/tenant-settings";
import { financeService } from "@/server/modules/finance/finance.service";
import { fuelService, type TxRow } from "./fuel.service";

/**
 * Fuel and FASTag cards, their vehicle history, and manual entry of bunk / toll statement lines.
 * A statement carries only the card number: each line is tied to the vehicle that held the card
 * that day. A card we do not know, or one nobody held that day, is flagged and still saved.
 */

interface CardRow extends Doc {
  id: string;
  type: CardType;
  number: string;
  provider: string | null;
  notes: string | null;
  active: boolean;
  vehicleId: string | null;
  heldSince: string | null;
  version: number;
  createdAt: Date;
}
interface HoldingRow extends Doc {
  cardId: string;
  vehicleId: string;
  from: string;
  to: string | null;
  open: boolean;
}
interface LineRow extends Doc {
  id: string;
  kind: CardType;
  date: string;
  cardId: string | null;
  cardNumber: string;
  vehicleId: string | null;
  vendorId: string | null;
  flag: CardFlag | null;
  station: string;
  litres: string | null;
  amount: string;
  reference: string | null;
  recordId: string | null;
  createdAt: Date;
}

const all = <T extends Document>(conds: Filter<T>[]): Filter<T> => (conds.length ? ({ $and: conds } as Filter<T>) : {});

/** The identity of a statement line: the same card, day, place, litres, amount and bill is the same line. */
export function statementKey(line: { kind: string; cardNumber: string; date: string; station: string; litres?: string | null; amount: string; reference?: string | null }): string {
  const parts = [line.kind, normalizeCardNumber(line.cardNumber), line.date, line.station.trim().toLowerCase(), line.litres ? fixed(line.litres, 2) : "", fixed(line.amount, 2), (line.reference ?? "").trim().toLowerCase()];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

const messageOf = (err: unknown): string => (err instanceof AppError ? (err.errors?.[0]?.message ?? err.detail ?? err.message) : "The line could not be saved.");

const ALREADY_ENTERED = "This line is already entered (same card, day, place and amount).";
/** What a unique index refusing a statement line means (two identical submits at once got past the checks). */
const duplicateMessage = (err: unknown): string => (constraintName(err) === "fuel_tx_bill_uq" ? "This bill number is already recorded for this truck." : ALREADY_ENTERED);

export class CardsService {
  // ── cards ──

  async list(q: { type?: string; vehicleId?: string; active?: string; search?: string; cursor?: string; limit: number }): Promise<Page<CardItem>> {
    const filters: Filter<CardRow>[] = [];
    if (q.type) filters.push({ type: q.type as CardType });
    if (q.vehicleId) filters.push({ vehicleId: q.vehicleId });
    if (q.active) filters.push({ active: q.active === "true" });
    if (q.search) filters.push({ $or: [{ number: likeRegex(normalizeCardNumber(q.search)) }, { provider: likeRegex(q.search) }] });
    if (q.cursor) filters.push({ _id: { $gt: q.cursor } } as Filter<CardRow>);
    const rows = await col<CardRow>("cards")
      .find(all(filters), { sort: { _id: 1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    return { items: await this.enrich(page), nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null };
  }

  async get(id: string): Promise<CardItem> {
    return (await this.enrich([found(await col<CardRow>("cards").findOne({ _id: id }), "Card")]))[0]!;
  }

  async create(actor: AuthContext, input: CardInput): Promise<CardItem> {
    const id = uuidv7();
    const number = normalizeCardNumber(input.number);
    await tx(async () => {
      if (await col<CardRow>("cards").findOne({ type: input.type, number }, { projection: { _id: 1 } })) throw Errors.conflict(`${input.type === "fuel" ? "Fuel" : "FASTag"} card ${number} is already in the list.`);
      const from = input.from ?? (await tenantSettings()).today;
      if (input.vehicleId) found(await col("vehicles").findOne({ _id: input.vehicleId, deletedAt: null }, { projection: { _id: 1 } }), "Vehicle");
      await col<CardRow>("cards").insertOne({
        id,
        tenantId: actor.tenantId!,
        type: input.type,
        number,
        provider: input.provider ?? null,
        notes: input.notes ?? null,
        vehicleId: input.vehicleId ?? null,
        heldSince: input.vehicleId ? from : null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      } as never);
      if (input.vehicleId) await col<HoldingRow>("card_assignments").insertOne({ id: uuidv7(), tenantId: actor.tenantId!, cardId: id, vehicleId: input.vehicleId, from, createdBy: actor.userId } as never);
      await auditService.record({ action: "card.created", entityType: "card", entityId: id, after: { type: input.type, number, vehicleId: input.vehicleId ?? null, from: input.vehicleId ? from : null } });
    });
    const rematched = input.vehicleId ? await this.rematch(actor, id) : 0;
    return { ...(await this.get(id)), rematched };
  }

  async update(actor: AuthContext, id: string, input: CardUpdate): Promise<CardItem> {
    const reactivated = await tx(async () => {
      const current = found(await col<CardRow>("cards").findOne({ _id: id }), "Card");
      assertVersion(current, input.version);
      const { version: _version, ...rest } = input;
      const patch = definedOnly(rest);
      await col<CardRow>("cards").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion } as never);
      await auditService.record({ action: "card.updated", entityType: "card", entityId: id, before: { active: current.active, provider: current.provider }, after: patch });
      return !current.active && input.active === true;
    });
    // Lines entered while the card was inactive were left without a vehicle.
    if (!reactivated) return this.get(id);
    const rematched = await this.rematch(actor, id);
    return { ...(await this.get(id)), rematched };
  }

  /** Move the card to another vehicle (or none) from a day: the open holding ends that day. */
  async assign(actor: AuthContext, id: string, input: CardAssignRequest): Promise<CardItem> {
    await tx(async () => {
      const card = found(await col<CardRow>("cards").findOne({ _id: id }), "Card");
      assertVersion(card, input.version);
      if ((card.vehicleId ?? null) === input.vehicleId) throw Errors.conflict(input.vehicleId ? "The card is already on this vehicle." : "The card is not on any vehicle.");
      if (input.vehicleId) found(await col("vehicles").findOne({ _id: input.vehicleId, deletedAt: null }, { projection: { _id: 1 } }), "Vehicle");
      const open = await col<HoldingRow>("card_assignments").findOne({ cardId: id, open: true });
      if (open && input.from < open.from) throw Errors.validation([{ path: "from", message: `The card has been on its current vehicle since ${open.from}; choose that day or later.` }]);
      // Matched lines keep their vehicle and fuel / expense record, so the move cannot reach back over them.
      // sys(): a fleet-scoped approver must not get past lines of a fleet they cannot see.
      const lastMatched = await sys<LineRow>("card_statement_lines").findOne({ tenantId: actor.tenantId!, kind: card.type, cardNumber: card.number, date: { $gte: input.from }, vehicleId: { $ne: null } }, { sort: { date: -1 }, projection: { date: 1 } });
      if (lastMatched) throw Errors.conflict(`Statement lines up to ${lastMatched.date} are already matched to this card's vehicle. Choose a day after ${lastMatched.date}.`);
      if (open) {
        // Changed on the very day it was fitted: the earlier holding never covered a day, so it is dropped.
        if (open.from === input.from) await col<HoldingRow>("card_assignments").deleteOne({ _id: open._id });
        else await col<HoldingRow>("card_assignments").updateOne({ _id: open._id }, { $set: { to: input.from, open: false } });
      }
      if (input.vehicleId) await col<HoldingRow>("card_assignments").insertOne({ id: uuidv7(), tenantId: actor.tenantId!, cardId: id, vehicleId: input.vehicleId, from: input.from, createdBy: actor.userId } as never);
      await col<CardRow>("cards").updateOne({ _id: id }, { $set: { vehicleId: input.vehicleId, heldSince: input.vehicleId ? input.from : null, updatedBy: actor.userId }, $inc: bumpVersion } as never);
      await auditService.record({ action: "card.assigned", entityType: "card", entityId: id, before: { vehicleId: card.vehicleId }, after: { vehicleId: input.vehicleId, from: input.from } });
    });
    const rematched = input.vehicleId ? await this.rematch(actor, id) : 0;
    return { ...(await this.get(id)), rematched };
  }

  private async holdings(cardId: string): Promise<CardHolding[]> {
    return (await col<HoldingRow>("card_assignments").find({ cardId }, { sort: { from: 1 } }).toArray()).map((h) => ({ vehicleId: h.vehicleId, from: h.from, to: h.to }));
  }

  private async enrich(rows: CardRow[]): Promise<CardItem[]> {
    if (!rows.length) return [];
    const holdings = await col<HoldingRow>("card_assignments")
      .find({ cardId: { $in: rows.map((r) => r.id) } }, { sort: { from: -1 } })
      .toArray();
    const vehicleIds = [...new Set(holdings.map((h) => h.vehicleId))];
    const vehicles = vehicleIds.length ? await col("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { registrationNumber: 1 } }).toArray() : [];
    const reg = (vid: string | null) => (vid ? ((vehicles.find((v) => v._id === vid)?.registrationNumber as string | undefined) ?? null) : null);
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      number: r.number,
      provider: r.provider,
      notes: r.notes,
      active: r.active,
      vehicle: r.vehicleId && reg(r.vehicleId) ? { id: r.vehicleId, registrationNumber: reg(r.vehicleId)! } : null,
      heldSince: r.heldSince,
      history: holdings.filter((h) => h.cardId === r.id).map((h) => ({ vehicleId: h.vehicleId, registrationNumber: reg(h.vehicleId), from: h.from, to: h.to })),
      version: r.version,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  // ── statements ──

  /** Save each line on its own: a bad line is reported, the others are kept. */
  async enterStatement(actor: AuthContext, lines: StatementLine[]): Promise<StatementResult> {
    if (lines.some((l) => l.kind === "toll") && !actor.permissions.has("finance.create")) throw Errors.forbidden("Entering toll lines needs permission to record expenses.");
    const results: StatementResult["results"] = [];
    for (const [index, line] of lines.entries()) {
      try {
        const saved = await tx(() => this.saveLine(actor, line));
        results.push({ index, outcome: "saved", flag: saved.flag, lineId: saved.id, vehicle: saved.vehicle, message: saved.message });
      } catch (err) {
        if (isUniqueViolation(err)) {
          results.push({ index, outcome: "duplicate", flag: null, lineId: null, vehicle: null, message: duplicateMessage(err) });
          continue;
        }
        // A 409 (same line, same truck and litres or amount) or the fuel module's "bill already recorded" check.
        const duplicate = err instanceof AppError && (err.status === 409 || !!err.errors?.some((e) => e.path === "billNumber"));
        if (!(err instanceof AppError)) throw err;
        results.push({ index, outcome: duplicate ? "duplicate" : "failed", flag: null, lineId: null, vehicle: null, message: messageOf(err) });
      }
    }
    return {
      results,
      saved: results.filter((r) => r.outcome === "saved").length,
      flagged: results.filter((r) => r.outcome === "saved" && r.flag).length,
      failed: results.filter((r) => r.outcome !== "saved").length,
    };
  }

  /** One line, inside the caller's transaction: it is saved with its fuel / finance record or not at all. */
  private async saveLine(actor: AuthContext, line: StatementLine): Promise<{ id: string; flag: CardFlag | null; vehicle: { id: string; registrationNumber: string } | null; message: string | null }> {
    const number = normalizeCardNumber(line.cardNumber);
    const fields = {
      kind: line.kind,
      cardNumber: number,
      date: line.date,
      station: line.kind === "fuel" ? line.bunk : line.plaza,
      litres: line.kind === "fuel" ? fixed(line.litres, 2) : null,
      amount: fixed(line.amount, 2),
      reference: (line.kind === "fuel" ? line.billNumber : line.reference) ?? null,
    };
    const id = uuidv7();
    const key = statementKey(fields);
    if (await col<LineRow>("card_statement_lines").findOne({ dedupeKey: key } as never, { projection: { _id: 1 } })) {
      if (!line.allowDuplicate) throw Errors.conflict(ALREADY_ENTERED);
    }
    const card = await col<CardRow>("cards").findOne({ type: line.kind, number });
    // An inactive card is held by no vehicle: its lines wait unmatched until it is made active again.
    const inactive = !!card && !card.active;
    const match = inactive ? { vehicleId: null, flag: "no_holder" as const } : matchCard(card ? { history: await this.holdings(card.id) } : null, line.date);
    const vehicle = match.vehicleId ? await col("vehicles").findOne({ _id: match.vehicleId, deletedAt: null }, { projection: { registrationNumber: 1, vendorId: 1 } }) : null;
    if (match.vehicleId && !vehicle) throw Errors.validation([{ path: "cardNumber", message: "The vehicle that held this card is not in your fleets." }]);
    const recordId = vehicle ? await this.postRecord(actor, line, { cardId: card!.id, number, vehicleId: String(vehicle._id), vendorId: String(vehicle.vendorId) }) : null;
    await col<LineRow>("card_statement_lines").insertOne({
      id,
      tenantId: actor.tenantId!,
      vendorId: vehicle ? String(vehicle.vendorId) : null,
      ...fields,
      cardId: card?.id ?? null,
      vehicleId: vehicle ? String(vehicle._id) : null,
      flag: vehicle ? null : match.flag,
      recordId,
      // `allowDuplicate` keeps an identical second line apart.
      dedupeKey: line.allowDuplicate ? `${key}:${id}` : key,
      createdBy: actor.userId,
    } as never);
    await auditService.record({ action: "card.statement_line_saved", entityType: "card_statement_line", entityId: id, after: { kind: line.kind, cardNumber: number, date: line.date, amount: fields.amount, vehicleId: vehicle ? String(vehicle._id) : null, flag: vehicle ? null : match.flag } });
    return {
      id,
      flag: vehicle ? null : match.flag,
      vehicle: vehicle ? { id: String(vehicle._id), registrationNumber: String(vehicle.registrationNumber) } : null,
      message: inactive ? `Card ${number} is marked inactive, so the line is saved without a vehicle. Make the card active again to match it.` : null,
    };
  }

  /** The fuel transaction or expense entry a matched line stands for. */
  private async postRecord(actor: AuthContext, line: StatementLine, at: { cardId: string; number: string; vehicleId: string; vendorId: string }): Promise<string> {
    if (line.kind === "fuel") {
      const tz = (await tenantSettings()).timezone;
      const [hh, mm] = (line.time ?? "00:00").split(":").map(Number);
      const filledAt = new Date(zonedMidnight(line.date, tz).getTime() + ((hh ?? 0) * 60 + (mm ?? 0)) * 60_000).toISOString();
      if (!line.allowDuplicate) await this.assertNoSameDayFill(at.vehicleId, line, tz);
      const fill = await fuelService.create(
        actor,
        { vehicleId: at.vehicleId, filledAt, litres: line.litres, totalCost: line.amount, stationName: line.bunk, billNumber: line.billNumber ?? null, paymentMode: "fleet_card", source: "manual", allowDuplicate: line.allowDuplicate },
        { card: { id: at.cardId, number: at.number } },
      );
      return fill.id;
    }
    const toll = (await financeService.categories(actor)).find((c) => c.code === "toll" && c.kind === "expense" && c.status === "active");
    if (!toll) throw Errors.validation([{ path: "kind", message: "The toll expense category is missing or inactive." }]);
    const entry = await financeService.create(actor, {
      kind: "expense",
      categoryId: toll.id,
      vendorId: at.vendorId,
      vehicleId: at.vehicleId,
      entryDate: line.date,
      amount: line.amount,
      reference: line.reference ?? undefined,
      description: `Toll at ${line.plaza} (FASTag ${at.number})`,
      submit: true,
    });
    return entry.id;
  }

  /**
   * A statement often has no time, so its fill lands at 00:00 and the fuel module's 3-hour check misses
   * a fill the driver already logged that afternoon without a bill. The same truck, day, and amount or
   * litres is held back for the person entering it to confirm with "Separate fill" (allowDuplicate).
   */
  private async assertNoSameDayFill(vehicleId: string, line: { date: string; litres: string; amount: string }, tz: string): Promise<void> {
    const fills = await col<TxRow>("fuel_transactions")
      .find({ vehicleId, deletedAt: null, status: { $ne: "rejected" }, filledAt: { $gte: zonedMidnight(line.date, tz), $lt: zonedMidnight(addDays(line.date, 1), tz) } } as Filter<TxRow>, { projection: { litres: 1, totalCost: 1, filledAt: 1 } })
      .toArray();
    const twin = fills.find((f) => compareDecimals(f.totalCost, line.amount) === 0 || compareDecimals(f.litres, line.litres) === 0);
    if (!twin) return;
    const when = twin.filledAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: tz });
    throw Errors.conflict(`Looks like the same fill: ${twin.litres} L for ₹${twin.totalCost} at ${when} on ${line.date} is already recorded for this truck. If it really is a separate fill, tick "Separate fill" and save again.`);
  }

  /** After a card is linked or moved: unmatched lines of that card that a holding now covers get their record. */
  async rematch(actor: AuthContext, cardId: string): Promise<number> {
    const card = found(await col<CardRow>("cards").findOne({ _id: cardId }), "Card");
    if (!card.active) return 0;
    const history = await this.holdings(cardId);
    const lines = await col<LineRow>("card_statement_lines")
      .find({ kind: card.type, cardNumber: card.number, vehicleId: null }, { sort: { date: 1 } })
      .toArray();
    let done = 0;
    for (const l of lines) {
      const h = holderOnDate(history, l.date);
      if (!h) continue;
      try {
        await tx(async () => {
          const vehicle = found(await col("vehicles").findOne({ _id: h.vehicleId, deletedAt: null }, { projection: { vendorId: 1 } }), "Vehicle");
          const at = { cardId, number: card.number, vehicleId: h.vehicleId, vendorId: String(vehicle.vendorId) };
          const line: StatementLine =
            l.kind === "fuel"
              ? { kind: "fuel", date: l.date, cardNumber: l.cardNumber, bunk: l.station, litres: l.litres!, amount: l.amount, billNumber: l.reference }
              : { kind: "toll", date: l.date, cardNumber: l.cardNumber, plaza: l.station, amount: l.amount, reference: l.reference };
          if (line.kind === "toll" && !actor.permissions.has("finance.create")) throw Errors.forbidden();
          const recordId = await this.postRecord(actor, line, at);
          await col<LineRow>("card_statement_lines").updateOne({ _id: l.id }, { $set: { cardId, vehicleId: h.vehicleId, vendorId: at.vendorId, flag: null, recordId } } as never);
          await auditService.record({ action: "card.statement_line_matched", entityType: "card_statement_line", entityId: l.id, after: { cardId, vehicleId: h.vehicleId } });
        });
        done++;
      } catch (err) {
        // Left flagged for the next attempt (a closed period, a duplicate fill, a missing permission).
        if (!(err instanceof AppError) && !isUniqueViolation(err)) throw err;
      }
    }
    return done;
  }

  async listLines(actor: AuthContext, q: { kind?: string; from?: string; to?: string; unmatched?: string; cardNumber?: string; cursor?: string; limit: number }): Promise<Page<StatementLineItem>> {
    const canToll = actor.permissions.has("finance.read");
    if (q.kind === "toll" && !canToll) throw Errors.forbidden();
    const filters: Filter<LineRow>[] = [];
    if (q.kind) filters.push({ kind: q.kind as CardType });
    else if (!canToll) filters.push({ kind: "fuel" });
    if (q.from) filters.push({ date: { $gte: q.from } });
    if (q.to) filters.push({ date: { $lte: q.to } });
    if (q.unmatched === "true") filters.push({ vehicleId: null });
    if (q.cardNumber) filters.push({ cardNumber: normalizeCardNumber(q.cardNumber) });
    if (q.cursor) {
      const [d, cid] = q.cursor.split("|");
      filters.push({ $or: [{ date: { $lt: d } }, { date: d, _id: { $lt: cid } }] } as Filter<LineRow>);
    }
    const rows = await col<LineRow>("card_statement_lines")
      .find(all(filters), { sort: { date: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const ids = [...new Set(page.map((r) => r.vehicleId).filter((x): x is string => !!x))];
    const vehicles = ids.length ? await col("vehicles").find({ _id: { $in: ids } }, { projection: { registrationNumber: 1 } }).toArray() : [];
    const last = page[page.length - 1];
    return {
      items: page.map((r) => {
        const v = vehicles.find((x) => x._id === r.vehicleId);
        return {
          id: r.id,
          kind: r.kind,
          date: r.date,
          cardNumber: r.cardNumber,
          station: r.station,
          litres: r.litres,
          amount: r.amount,
          reference: r.reference,
          vehicle: v ? { id: String(v._id), registrationNumber: String(v.registrationNumber) } : null,
          flag: r.flag,
          createdAt: r.createdAt.toISOString(),
        };
      }),
      nextCursor: rows.length > q.limit && last ? `${last.date}|${last.id}` : null,
    };
  }
}

export const cardsService = new CardsService();
