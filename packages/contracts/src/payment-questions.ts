import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { tripBilling } from "./trip-billing";

// Admin asks finance why one or more trips are not paid yet; finance answers once.

export const PAYMENT_QUESTION_MAX_TRIPS = 50;
export const PAYMENT_QUESTION_STATUSES = ["open", "answered"] as const;

const text = z.string().trim().min(1, "Write a message").max(500);
export const paymentQuestionInput = z.object({ tripIds: z.array(uuid).min(1).max(PAYMENT_QUESTION_MAX_TRIPS), message: text });
export type PaymentQuestionInput = z.infer<typeof paymentQuestionInput>;
export const paymentQuestionReply = z.object({ reply: text });
export type PaymentQuestionReply = z.infer<typeof paymentQuestionReply>;
export const paymentQuestionsQuery = cursorPageQuery.extend({ status: z.enum(PAYMENT_QUESTION_STATUSES).optional(), tripId: uuid.optional() });
export type PaymentQuestionsQuery = z.infer<typeof paymentQuestionsQuery>;

const person = z.object({ id: uuid, name: z.string() });
export const paymentQuestion = z.object({
  id: uuid,
  status: z.enum(PAYMENT_QUESTION_STATUSES),
  message: z.string(),
  askedBy: person,
  askedAt: isoDateTime,
  reply: z.string().nullable(),
  repliedBy: person.nullable(),
  repliedAt: isoDateTime.nullable(),
  trips: z.array(z.object({ id: uuid, code: z.string(), customer: z.string().nullable(), incomeAmount: z.string().nullable(), billing: tripBilling })),
});
export type PaymentQuestion = z.infer<typeof paymentQuestion>;

/** The latest question about a trip, on the payment lists. */
export const tripPaymentQuestion = z.object({ id: uuid, status: z.enum(PAYMENT_QUESTION_STATUSES), reply: z.string().nullable() });
export type TripPaymentQuestion = z.infer<typeof tripPaymentQuestion>;
