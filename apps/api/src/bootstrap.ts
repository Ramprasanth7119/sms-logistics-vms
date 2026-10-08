import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { CLIENT_TYPE_HEADER, CSRF_HEADER } from "@vms/contracts";
import cookieParser from "cookie-parser";
import type { Express } from "express";
import helmet from "helmet";
import { cleanupOpenApiDoc } from "nestjs-zod";
import { CORRELATION_HEADER, requestContextMiddleware } from "./common/context/request-context.middleware";
import { IDEMPOTENCY_HEADER } from "./common/http/idempotency.interceptor";
import { ENV, type Env } from "./config/env";

export const API_PREFIX = "api/v1";

/** Shared HTTP configuration for the server and the integration tests. */
export function configureApp(app: INestApplication): void {
  const env = app.get<Env>(ENV);
  const express = app.getHttpAdapter().getInstance() as Express;
  express.disable("x-powered-by");
  if (env.TRUST_PROXY) express.set("trust proxy", 1);

  app.use(requestContextMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: "same-site" },
      hsts: env.NODE_ENV === "production" ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );
  app.use(cookieParser());
  // GPS provider webhooks send batches of up to 500 positions.
  (app as INestApplication & { useBodyParser?: (type: string, options: { limit: string }) => void }).useBodyParser?.("json", { limit: "1mb" });
  app.enableCors({
    origin: env.WEB_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["authorization", "content-type", CSRF_HEADER, CLIENT_TYPE_HEADER, IDEMPOTENCY_HEADER, CORRELATION_HEADER],
    exposedHeaders: [CORRELATION_HEADER, "retry-after", "idempotent-replayed", "content-disposition"],
    maxAge: 600,
  });
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
}

export function buildOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle("VMS API")
    .setDescription(
      "Fleet Management System API. Errors use RFC 9457 problem+json with a stable `code`. " +
        "Mutating requests accept an `Idempotency-Key` header.",
    )
    .setVersion("1.0")
    .addBearerAuth()
    .build();
  return cleanupOpenApiDoc(SwaggerModule.createDocument(app, config));
}

export function mountApiDocs(app: INestApplication): void {
  const env = app.get<Env>(ENV);
  const enabled = env.ENABLE_API_DOCS ?? env.NODE_ENV !== "production";
  if (!enabled) return;
  SwaggerModule.setup(`${API_PREFIX}/docs`, app, buildOpenApiDocument(app), { jsonDocumentUrl: `${API_PREFIX}/openapi.json` });
}
