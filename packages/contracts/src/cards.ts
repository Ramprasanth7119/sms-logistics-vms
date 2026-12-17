import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { optionalText, versioned } from "./fleet";
import { decimalString, isoDate } from "./master-data";

/** A fuel card (one per bunk or company) or a FASTag / toll card. */
export const CARD_TYPES = ["fuel", "toll"] as const;
export type CardType = (typeof CARD_TYPES)[number];
export const CARD_TYPE_LABELS: Record<CardType, string> = { fuel: "Fuel card", toll: "FASTag / toll card" };

/** Why a statement line is not tied to a vehicle: the card is not in the list, or nobody held it that day. */
export const CARD_FLAGS = ["unknown_card", "no_holder"] as const;
export type CardFlag = (typeof CARD_FLAGS)[number];
export const CARD_FLAG_LABELS: Record<CardFlag, string> = { unknown_card: "Card not in the list", no_holder: "No vehicle held this card that day" };

const cardNumber = z
  .string()
  .trim()
  .min(4)
  .max(30)
  .regex(/^[A-Za-z0-9 -]+$/, "Use letters, digits, spaces and dashes only");

export const cardInput = z
  .object({
    type: z.enum(CARD_TYPES),
    /** Stored without spaces and dashes, upper case. */
    number: cardNumber,
    /** The bunk or company that issued a fuel card, or the FASTag bank. */
    provider: optionalText(80),
    /** Fit the card to this vehicle from `from` (today when omitted). */
    vehicleId: uuid.nullable().optional(),
    from: isoDate.optional(),
    notes: optionalText(300),
  })
  .strict();
export type CardInput = z.infer<typeof cardInput>;

export const cardUpdate = z.object({ provider: optionalText(80), notes: optionalText(300), active: z.boolean().optional(), ...versioned }).strict();
export type CardUpdate = z.infer<typeof cardUpdate>;

/** Move a card to another vehicle (or take it off every vehicle with null) from a day; the old holding ends that day. */
export const cardAssignRequest = z.object({ vehicleId: uuid.nullable(), from: isoDate, ...versioned }).strict();
export type CardAssignRequest = z.infer<typeof cardAssignRequest>;

export const cardListQuery = cursorPageQuery.extend({
  type: z.enum(CARD_TYPES).optional(),
  vehicleId: uuid.optional(),
  active: z.enum(["true", "false"]).optional(),
  search: z.string().trim().max(40).optional(),
});

const vehicleRef = z.object({ id: uuid, registrationNumber: z.string() });

export const cardItem = z.object({
  id: uuid,
  type: z.enum(CARD_TYPES),
  number: z.string(),
  provider: z.string().nullable(),
  notes: z.string().nullable(),
  active: z.boolean(),
  /** The vehicle holding it now (null when none, or when it belongs to a fleet the caller cannot see). */
  vehicle: vehicleRef.nullable(),
  heldSince: isoDate.nullable(),
  /** Every holding, newest first. `to` is the day it was handed over (exclusive); null = still held. */
  history: z.array(z.object({ vehicleId: uuid, registrationNumber: z.string().nullable(), from: isoDate, to: isoDate.nullable() })),
  version: z.number().int(),
  createdAt: isoDateTime,
  /** After a link or move: earlier statement lines of this card that now found their vehicle. */
  rematched: z.number().int().optional(),
});
export type CardItem = z.infer<typeof cardItem>;

// ── statement lines (manual entry) ──

const lineCard = z.string().trim().min(4).max(30);

export const fuelStatementLine = z
  .object({
    kind: z.literal("fuel"),
    date: isoDate,
    cardNumber: lineCard,
    bunk: z.string().trim().min(1).max(120),
    litres: decimalString(2),
    amount: decimalString(2),
    billNumber: optionalText(40),
    /** Local time `HH:mm` when the statement shows it (the day starts at 00:00 otherwise). */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    /** Save even though the same truck has a fill of the same litres within 3 hours. */
    allowDuplicate: z.boolean().optional(),
  })
  .strict();

export const tollStatementLine = z
  .object({
    kind: z.literal("toll"),
    date: isoDate,
    cardNumber: lineCard,
    plaza: z.string().trim().min(1).max(120),
    amount: decimalString(2),
    reference: optionalText(60),
    /** Save a line identical to one already entered (a genuine second crossing). */
    allowDuplicate: z.boolean().optional(),
  })
  .strict();

export const statementLine = z.discriminatedUnion("kind", [fuelStatementLine, tollStatementLine]);
export type StatementLine = z.infer<typeof statementLine>;

export const statementRequest = z.object({ lines: z.array(statementLine).min(1).max(200) }).strict();
export type StatementRequest = z.infer<typeof statementRequest>;

export const STATEMENT_OUTCOMES = ["saved", "duplicate", "failed"] as const;
export const statementResult = z.object({
  results: z.array(
    z.object({
      index: z.number().int(),
      outcome: z.enum(STATEMENT_OUTCOMES),
      /** Set when the line was saved without a vehicle. */
      flag: z.enum(CARD_FLAGS).nullable(),
      lineId: uuid.nullable(),
      vehicle: vehicleRef.nullable(),
      message: z.string().nullable(),
    }),
  ),
  saved: z.number().int(),
  flagged: z.number().int(),
  failed: z.number().int(),
});
export type StatementResult = z.infer<typeof statementResult>;

export const statementLineQuery = cursorPageQuery.extend({
  kind: z.enum(CARD_TYPES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  /** Only lines not tied to a vehicle. */
  unmatched: z.enum(["true", "false"]).optional(),
  cardNumber: z.string().trim().max(30).optional(),
});

export const statementLineItem = z.object({
  id: uuid,
  kind: z.enum(CARD_TYPES),
  date: isoDate,
  cardNumber: z.string(),
  station: z.string(),
  litres: z.string().nullable(),
  amount: z.string(),
  reference: z.string().nullable(),
  vehicle: vehicleRef.nullable(),
  flag: z.enum(CARD_FLAGS).nullable(),
  createdAt: isoDateTime,
});
export type StatementLineItem = z.infer<typeof statementLineItem>;
