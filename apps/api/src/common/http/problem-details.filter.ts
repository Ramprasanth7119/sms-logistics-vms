import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import type { ErrorCode, ProblemDetails } from "@vms/contracts";
import type { Response } from "express";
import { ZodValidationException } from "nestjs-zod";
import { ZodError } from "zod";
import { requestContext } from "../context/request-context";
import { AppError } from "../errors";

const STATUS_CODES: Record<number, ErrorCode> = {
  400: "validation_failed",
  401: "unauthenticated",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
  422: "validation_failed",
  429: "rate_limited",
};

/** Renders every error as RFC 9457 problem+json with a stable `code` and the correlation id. */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger("Errors");

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const correlationId = requestContext.get()?.correlationId;
    const problem = this.toProblem(exception);
    if (correlationId) problem.correlationId = correlationId;

    if (problem.status >= 500) {
      this.logger.error({ err: exception, correlationId }, "Unhandled error");
    }
    if (exception instanceof AppError && exception.headers) {
      for (const [k, v] of Object.entries(exception.headers)) res.setHeader(k, v);
    }
    if (res.headersSent) return;
    res.status(problem.status).type("application/problem+json").json(problem);
  }

  private toProblem(exception: unknown): ProblemDetails {
    if (exception instanceof AppError) {
      return {
        type: `https://docs.vms.app/errors/${exception.code}`,
        title: exception.title,
        status: exception.status,
        code: exception.code,
        ...(exception.detail ? { detail: exception.detail } : {}),
        ...(exception.errors ? { errors: exception.errors } : {}),
      };
    }
    if (exception instanceof ZodValidationException || exception instanceof ZodError) {
      const zodError = exception instanceof ZodError ? exception : (exception.getZodError() as ZodError);
      return {
        type: "https://docs.vms.app/errors/validation_failed",
        title: "Validation failed",
        status: 422,
        code: "validation_failed",
        detail: "The request is invalid.",
        errors: zodError.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      };
    }
    if (exception instanceof ThrottlerException) {
      return {
        type: "https://docs.vms.app/errors/rate_limited",
        title: "Too many requests",
        status: 429,
        code: "rate_limited",
        detail: "Slow down and try again shortly.",
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = STATUS_CODES[status] ?? (status >= 500 ? "internal_error" : "validation_failed");
      // Body-parser errors (malformed JSON, oversized body) arrive as 400/413.
      return {
        type: `https://docs.vms.app/errors/${code}`,
        title: exception.message,
        status,
        code,
      };
    }
    // express body-parser throws plain errors with a `status` (e.g. malformed JSON).
    if (typeof exception === "object" && exception !== null && "status" in exception && "type" in exception) {
      const status = Number((exception as { status: number }).status);
      if (status === 400 || status === 413) {
        const code: ErrorCode = status === 413 ? "payload_too_large" : "validation_failed";
        return {
          type: `https://docs.vms.app/errors/${code}`,
          title: status === 413 ? "Payload too large" : "Malformed request body",
          status,
          code,
        };
      }
    }
    return {
      type: "https://docs.vms.app/errors/internal_error",
      title: "Internal server error",
      status: 500,
      code: "internal_error",
      detail: "Something went wrong. Quote the correlation id when contacting support.",
    };
  }
}
