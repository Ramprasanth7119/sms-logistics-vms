import { createHash } from "node:crypto";
import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from "@nestjs/common";
import { idempotencyKeys } from "@vms/db";
import { and, eq, lt } from "drizzle-orm";
import type { Request, Response } from "express";
import { from, lastValueFrom, type Observable } from "rxjs";
import { DatabaseService } from "../../infra/database/database.service";
import { requestContext } from "../context/request-context";
import { Errors } from "../errors";

export const IDEMPOTENCY_HEADER = "idempotency-key";
const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;
const TTL_SECONDS = 24 * 3600;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Makes mutating requests safe to retry. When a request carries an Idempotency-Key header, the
 * first response is stored; retries with the same key and body get the stored response instead
 * of executing again. A different body with a reused key is rejected.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly db: DatabaseService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = req.header(IDEMPOTENCY_HEADER);
    const auth = requestContext.get()?.auth;
    if (!key || !MUTATING.has(req.method) || !auth) return next.handle();
    if (!KEY_PATTERN.test(key)) {
      throw Errors.validation([{ path: "Idempotency-Key", message: "Use 8–100 letters, digits, '.', '_', ':' or '-'" }]);
    }
    return from(this.handle(ctx, next, key, auth.userId, auth.tenantId));
  }

  private async handle(ctx: ExecutionContext, next: CallHandler, key: string, userId: string, tenantId: string | null): Promise<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const path = req.baseUrl + req.path;
    const requestHash = createHash("sha256")
      .update(`${req.method} ${path}\n${JSON.stringify(req.body ?? null)}`)
      .digest("hex");

    const claimed = await this.db.tx(async (tx) => {
      await tx.delete(idempotencyKeys).where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key), lt(idempotencyKeys.expiresAt, new Date())));
      const inserted = await tx
        .insert(idempotencyKeys)
        .values({ userId, key, tenantId, method: req.method, path, requestHash, expiresAt: new Date(Date.now() + TTL_SECONDS * 1000) })
        .onConflictDoNothing()
        .returning({ key: idempotencyKeys.key });
      if (inserted.length) return null;
      return (await tx.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key))))[0]!;
    });

    if (claimed) {
      if (claimed.requestHash !== requestHash) {
        throw Errors.idempotencyConflict("This Idempotency-Key was already used for a different request.");
      }
      if (claimed.status !== "completed") {
        throw Errors.idempotencyConflict("A request with this Idempotency-Key is still being processed.");
      }
      res.status(claimed.responseStatus ?? 200);
      res.setHeader("Idempotent-Replayed", "true");
      return claimed.responseBody ?? undefined;
    }

    try {
      const body = await lastValueFrom(next.handle(), { defaultValue: undefined });
      await this.db.tx((tx) =>
        tx
          .update(idempotencyKeys)
          .set({ status: "completed", responseStatus: res.statusCode, responseBody: (body ?? null) as never })
          .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key))),
      );
      return body;
    } catch (err) {
      // Failed requests can be retried with the same key.
      await this.db.tx((tx) => tx.delete(idempotencyKeys).where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key))));
      throw err;
    }
  }
}

