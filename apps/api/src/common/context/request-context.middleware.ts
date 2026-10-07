import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { requestContext } from "./request-context";

export const CORRELATION_HEADER = "x-correlation-id";
const VALID_CORRELATION_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Opens the per-request context and propagates a correlation id (accepted from the caller if well-formed). */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header(CORRELATION_HEADER);
  const correlationId = incoming && VALID_CORRELATION_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader(CORRELATION_HEADER, correlationId);
  requestContext.run(
    {
      correlationId,
      ip: req.ip ?? null,
      userAgent: req.header("user-agent")?.slice(0, 400) ?? null,
      auth: null,
    },
    () => next(),
  );
}
