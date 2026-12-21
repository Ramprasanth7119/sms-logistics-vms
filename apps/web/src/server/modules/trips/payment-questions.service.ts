import "server-only";
import type { Page, PaymentQuestion, PaymentQuestionInput, PaymentQuestionsQuery, TripPaymentQuestion } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import { type AuthContext, requestContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col, type Doc, isUniqueViolation, sys, tx } from "@/server/core/mongo";
import { found } from "@/server/core/query";
import { tenantSettings } from "@/server/core/tenant-settings";
import { alertEngine } from "@/server/modules/alerts/alert-engine";
import { notificationsService } from "@/server/modules/alerts/notifications.service";
import { billingView, type StoredBilling } from "./trip-billing";

/** One question about one or more trips, answered once. At most one open question per trip (unique index). */
interface QuestionDoc extends Doc {
  _id: string;
  tenantId: string;
  tripIds: string[];
  message: string;
  status: "open" | "answered";
  askedBy: string;
  askedAt: Date;
  reply: string | null;
  repliedBy: string | null;
  repliedAt: Date | null;
}

const link = (id: string) => `/trips?view=payments&question=${id}`;
const questions = () => col<QuestionDoc>("payment_questions");

/** Questions are between the office and finance: not for truck owners, drivers or client logins. */
export const seesPaymentQuestions = (actor: AuthContext) => actor.scope === "tenant" && actor.permissions.has("finance.read");
function assertOffice(actor: AuthContext) {
  if (!seesPaymentQuestions(actor)) throw Errors.forbidden();
}

class PaymentQuestionsService {
  async ask(actor: AuthContext, input: PaymentQuestionInput): Promise<PaymentQuestion> {
    assertOffice(actor);
    const tripIds = [...new Set(input.tripIds)];
    const id = uuidv7();
    try {
      await tx(async () => {
        const trips = await col("trips").find({ _id: { $in: tripIds }, deletedAt: null }, { projection: { code: 1, status: 1, billing: 1 } }).toArray();
        if (trips.length !== tripIds.length) throw Errors.notFound("Trip");
        const closed = trips.filter((t) => t.status !== "completed" || (t.billing as StoredBilling | null)?.status === "paid");
        if (closed.length) throw Errors.conflict(`Only completed trips that are not paid yet can be asked about: ${closed.map((t) => t.code).join(", ")}.`);
        const open = new Set((await questions().find({ status: "open", tripIds: { $in: tripIds } }, { projection: { tripIds: 1 } }).toArray()).flatMap((q) => q.tripIds));
        const waiting = trips.filter((t) => open.has(t._id as string));
        if (waiting.length) throw Errors.conflict(`Finance has not replied yet about ${waiting.map((t) => t.code).join(", ")}.`);
        const to = (await alertEngine.recipientUsers(actor.tenantId!, null, ["finance_manager"], [])).map((u) => u.id).filter((u) => u !== actor.userId);
        if (!to.length) throw Errors.conflict("There is no finance login to ask yet. Add one under Users & access.");
        await questions().insertOne({ _id: id, id, tenantId: actor.tenantId!, tripIds, message: input.message, status: "open", askedBy: actor.userId, askedAt: new Date(), reply: null, repliedBy: null, repliedAt: null });
        await notificationsService.sendInApp(actor.tenantId!, to, {
          kind: "payment_question",
          title: `${actor.userName} asks about ${trips.length === 1 ? trips[0]!.code : `${trips.length} trips`}`,
          body: input.message,
          link: link(id),
        });
        await auditService.record({ action: "payment_question.asked", entityType: "payment_question", entityId: id, after: { tripIds, message: input.message } });
      });
    } catch (err) {
      // Two people asked about the same trip at the same moment.
      if (isUniqueViolation(err)) throw Errors.conflict("Finance has not replied yet about one of these trips.");
      throw err;
    }
    return this.get(actor, id);
  }

  async reply(actor: AuthContext, id: string, reply: string): Promise<PaymentQuestion> {
    assertOffice(actor);
    await tx(async () => {
      const q = found(await questions().findOne({ _id: id }), "Question");
      if (q.status !== "open") throw Errors.conflict("This question already has a reply.");
      if (q.askedBy === actor.userId) throw Errors.conflict("You asked this question: someone else in finance replies.");
      await this.close(actor, q, reply);
    });
    return this.get(actor, id);
  }

  /** Trips became Paid (inside the caller's transaction): questions with nothing left to pay close. */
  async tripsPaid(tripIds: string[]): Promise<void> {
    const actor = requestContext.get()?.auth;
    if (!tripIds.length || !actor) return;
    for (const q of await questions().find({ status: "open", tripIds: { $in: tripIds } }).toArray()) {
      const left = await col("trips").countDocuments({ _id: { $in: q.tripIds }, deletedAt: null, "billing.status": { $ne: "paid" } });
      if (!left) await this.close(actor, q, "Marked as paid");
    }
  }

  private async close(actor: AuthContext, q: QuestionDoc, reply: string): Promise<void> {
    await questions().updateOne({ _id: q._id }, { $set: { status: "answered", reply, repliedBy: actor.userId, repliedAt: new Date() } });
    if (q.askedBy !== actor.userId) {
      await notificationsService.sendInApp(q.tenantId, [q.askedBy], { kind: "payment_question", title: `${actor.userName} replied`, body: reply, link: link(q._id) });
    }
    await auditService.record({ action: "payment_question.answered", entityType: "payment_question", entityId: q._id, before: { status: "open" }, after: { status: "answered", reply } });
  }

  async get(actor: AuthContext, id: string): Promise<PaymentQuestion> {
    assertOffice(actor);
    return (await this.views([found(await questions().findOne({ _id: id }), "Question")]))[0]!;
  }

  /** Newest first (ids sort by time). */
  async list(actor: AuthContext, query: PaymentQuestionsQuery): Promise<Page<PaymentQuestion>> {
    assertOffice(actor);
    const filter: Filter<QuestionDoc> = { ...(query.status ? { status: query.status } : {}), ...(query.tripId ? { tripIds: query.tripId } : {}), ...(query.cursor ? { _id: { $lt: query.cursor } } : {}) };
    const rows = await questions().find(filter, { sort: { _id: -1 }, limit: query.limit + 1 }).toArray();
    const page = rows.slice(0, query.limit);
    return { items: await this.views(page), nextCursor: rows.length > query.limit ? page.at(-1)!._id : null };
  }

  /** The latest question of each trip, for the payment lists. */
  async latestFor(tripIds: string[]): Promise<Map<string, TripPaymentQuestion>> {
    const out = new Map<string, TripPaymentQuestion>();
    if (!tripIds.length) return out;
    const rows = await questions()
      .aggregate<{ _id: string; q: QuestionDoc }>([{ $match: { tripIds: { $in: tripIds } } }, { $sort: { _id: -1 } }, { $unwind: "$tripIds" }, { $match: { tripIds: { $in: tripIds } } }, { $group: { _id: "$tripIds", q: { $first: "$$ROOT" } } }]);
    for (const { _id, q } of rows) out.set(_id, { id: q._id, status: q.status, reply: q.reply });
    return out;
  }

  private async views(rows: QuestionDoc[]): Promise<PaymentQuestion[]> {
    if (!rows.length) return [];
    const { today } = await tenantSettings();
    const trips = await col("trips").find({ _id: { $in: [...new Set(rows.flatMap((q) => q.tripIds))] } }, { projection: { code: 1, customerId: 1, incomeAmount: 1, billing: 1 } }).toArray();
    const customers = await col("customers").find({ _id: { $in: [...new Set(trips.flatMap((t) => (t.customerId as string | null) ?? []))] } }, { projection: { name: 1 } }).toArray();
    const users = await sys("users").find({ _id: { $in: [...new Set(rows.flatMap((q) => [q.askedBy, ...(q.repliedBy ? [q.repliedBy] : [])]))] } }, { projection: { name: 1 } }).toArray();
    const tripOf = new Map(trips.map((t) => [t._id as string, t]));
    const customerName = new Map(customers.map((c) => [c._id as string, c.name as string]));
    const person = (id: string) => ({ id, name: (users.find((u) => u._id === id)?.name as string | undefined) ?? "Former user" });
    return rows.map((q) => ({
      id: q._id,
      status: q.status,
      message: q.message,
      askedBy: person(q.askedBy),
      askedAt: q.askedAt.toISOString(),
      reply: q.reply,
      repliedBy: q.repliedBy ? person(q.repliedBy) : null,
      repliedAt: q.repliedAt?.toISOString() ?? null,
      trips: q.tripIds.flatMap((id) => {
        const t = tripOf.get(id);
        return t
          ? [{ id, code: t.code as string, customer: customerName.get(t.customerId as string) ?? null, incomeAmount: (t.incomeAmount as string | null) ?? null, billing: billingView(t.billing as StoredBilling | null, today) }]
          : [];
      }),
    }));
  }
}

export const paymentQuestionsService = new PaymentQuestionsService();
