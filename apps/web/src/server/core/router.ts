import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { ErrorCode, ProblemDetails } from "@vms/contracts";
import type { Permission } from "@vms/permissions";
import { type ZodType, ZodError } from "zod";
import { type AuthContext, type DataMode, requestContext } from "./context";
import { env } from "./env";
import { AppError, Errors } from "./errors";
import { sys } from "./mongo";

/* ═══════════════════════════════════════════════════════════════════════════════════════════
 * Replaces NestJS: routing, guards, ZodValidationPipe, throttling, IdempotencyInterceptor and
 * ProblemDetailsFilter. Every API route lives under /api/v1 and is declared with route():
 *
 *   route({ method: "GET", path: "/vendors/:id", access: { permissions: ["vendor.read"] },
 *           uuidParams: ["id"], handler: ({ params }) => vendorsService.get(params.id) })
 *
 * Mapping from the old decorators:
 *   @Public()                → access: "public"
 *   @Authenticated()         → access: "authenticated"
 *   @PlatformOnly()          → access: "platform"
 *   @RequirePermissions(a,b) → access: { permissions: [a, b] }
 *   @AllowWithoutMfa()       → allowWithoutMfa: true
 *   @AllowWithoutTenant()    → allowWithoutTenant: true
 *   @HttpCode(204)           → status: 204   (Nest default: POST → 201, others → 200)
 *   @Throttle({limit, ttl})  → throttle: { limit, ttlMs }     @SkipThrottle() → skipThrottle: true
 *   @Body() createZodDto(s)  → body: s      @Query() → query: s      ParseUUIDPipe → uuidParams
 *   @Res() / streaming       → return a Response from the handler
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type Access = "public" | "authenticated" | "platform" | { permissions: Permission[] };

export interface CookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "strict" | "lax" | "none";
  path?: string;
  maxAge?: number; // seconds
  expires?: Date;
}

export interface RouteRequest<B = unknown, Q = unknown> {
  params: Record<string, string>;
  query: Q;
  body: B;
  /** The authenticated caller (null on public routes). */
  auth: AuthContext | null;
  /** The raw Web request (headers, body stream for uploads). */
  request: Request;
  ip: string | null;
  cookies: Record<string, string>;
  header(name: string): string | null;
  setCookie(name: string, value: string, options?: CookieOptions): void;
  clearCookie(name: string, options?: CookieOptions): void;
  setHeader(name: string, value: string): void;
  /** Override the response status (e.g. 202). */
  status(code: number): void;
}

export interface RouteDef<B = unknown, Q = unknown> {
  method: Method;
  /** Path under /api/v1, with :params, e.g. "/vehicles/:id/assign-driver". */
  path: string;
  access: Access;
  allowWithoutMfa?: boolean;
  allowWithoutTenant?: boolean;
  uuidParams?: string[];
  body?: ZodType<B>;
  query?: ZodType<Q>;
  status?: number;
  throttle?: { limit: number; ttlMs: number };
  /** Exempt from the global per-user/IP rate limit (old @SkipThrottle: health checks, provider webhooks). */
  skipThrottle?: boolean;
  /** Max request body in bytes (default 1 MB, like the old body parser). */
  bodyLimit?: number;
  /** Do not parse the body (file uploads, provider webhooks that verify a signature over raw bytes). */
  rawBody?: boolean;
  handler: (req: RouteRequest<B, Q>) => unknown | Promise<unknown>;
}

interface Compiled {
  def: RouteDef<never, never>;
  segments: string[];
  specificity: number;
}

const routes: Compiled[] = [];

/** Declare routes. Call at module load from each module's routes.ts. */
export function route<B = unknown, Q = unknown>(def: RouteDef<B, Q>): void {
  const segments = def.path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  const compiled: Compiled = { def: def as unknown as RouteDef<never, never>, segments, specificity: segments.filter((s) => !s.startsWith(":")).length };
  // Re-registration happens when a module is hot-reloaded in development: the newest handler wins,
  // otherwise edits to a service would never reach the running server.
  const existing = routes.findIndex((r) => r.def.method === def.method && r.segments.join("/") === segments.join("/"));
  if (existing >= 0) {
    routes[existing] = compiled;
    return;
  }
  routes.push(compiled);
  routes.sort((a, b) => b.specificity - a.specificity || b.segments.length - a.segments.length);
}

function match(method: string, parts: string[]): { route: Compiled; params: Record<string, string> } | { methodMismatch: true } | null {
  let methodMismatch = false;
  for (const r of routes) {
    if (r.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const s = r.segments[i]!;
      if (s.startsWith(":")) params[s.slice(1)] = decodeURIComponent(parts[i]!);
      else if (s !== parts[i]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (r.def.method !== method) {
      methodMismatch = true;
      continue;
    }
    return { route: r, params };
  }
  return methodMismatch ? { methodMismatch: true } : null;
}

// ── Authentication hook (implemented by the auth module: port of AuthGuard) ──────────────────

export type AuthGuard = (bearer: string | null, route: RouteDef<never, never>) => Promise<AuthContext>;
let authGuard: AuthGuard | null = null;

/** The auth module registers the AuthGuard port here. */
export function setAuthGuard(guard: AuthGuard): void {
  authGuard = guard;
}

// ── Rate limiting (port of the Redis throttler; per process) ─────────────────────────────────

const buckets = new Map<string, { count: number; resetAt: number }>();

function throttle(key: string, limit: number, ttlMs: number): number | null {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + ttlMs });
    if (buckets.size > 50_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    return null;
  }
  b.count++;
  return b.count > limit ? Math.ceil((b.resetAt - now) / 1000) : null;
}

// ── Problem details (port of ProblemDetailsFilter) ───────────────────────────────────────────

const STATUS_CODES: Record<number, ErrorCode> = {
  400: "validation_failed",
  401: "unauthenticated",
  403: "forbidden",
  404: "not_found",
  405: "not_found" as ErrorCode,
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
  422: "validation_failed",
  429: "rate_limited",
};

export function toProblem(exception: unknown): ProblemDetails {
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
  if (exception instanceof ZodError) {
    return {
      type: "https://docs.vms.app/errors/validation_failed",
      title: "Validation failed",
      status: 422,
      code: "validation_failed",
      detail: "The request is invalid.",
      errors: exception.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    };
  }
  if (exception instanceof HttpStatusError) {
    const code = STATUS_CODES[exception.status] ?? "validation_failed";
    return { type: `https://docs.vms.app/errors/${code}`, title: exception.message, status: exception.status, code };
  }
  return {
    type: "https://docs.vms.app/errors/internal_error",
    title: "Internal server error",
    status: 500,
    code: "internal_error",
    detail: "Something went wrong. Quote the correlation id when contacting support.",
  };
}

/** Plain HTTP error without a domain code (the old Nest HttpException: 400 bad uuid, 404 no route…). */
export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORRELATION_HEADER = "x-correlation-id";
const VALID_CORRELATION_ID = /^[A-Za-z0-9._-]{8,64}$/;
const IDEMPOTENCY_HEADER = "idempotency-key";
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,100}$/;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function serializeCookie(name: string, value: string, o: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${o.path ?? "/"}`];
  if (o.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(o.maxAge)}`);
  if (o.expires) parts.push(`Expires=${o.expires.toUTCString()}`);
  if (o.httpOnly) parts.push("HttpOnly");
  if (o.secure) parts.push("Secure");
  if (o.sameSite) parts.push(`SameSite=${o.sameSite[0]!.toUpperCase()}${o.sameSite.slice(1)}`);
  return parts.join("; ");
}

/** Query string → object like Express's parser for flat keys: repeated keys become arrays. */
function parseQuery(sp: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(sp.keys())) {
    const all = sp.getAll(key);
    const k = key.endsWith("[]") ? key.slice(0, -2) : key;
    out[k] = all.length > 1 || key.endsWith("[]") ? all : all[0]!;
  }
  return out;
}

function clientIp(req: Request): string | null {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;
}

function json(status: number, body: unknown, headers: Headers): Response {
  if (status === 204 || body === undefined) return new Response(null, { status: status === 200 && body === undefined ? 200 : status, headers });
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

// ── Dispatcher ───────────────────────────────────────────────────────────────────────────────

/** Entry point used by app/api/v1/[...path]/route.ts. */
export async function dispatch(req: Request, pathParts: string[]): Promise<Response> {
  const incoming = req.headers.get(CORRELATION_HEADER);
  const correlationId = incoming && VALID_CORRELATION_ID.test(incoming) ? incoming : randomUUID();
  const cookies = parseCookies(req.headers.get("cookie"));
  const dataMode: DataMode = "live";
  const headers = new Headers({ [CORRELATION_HEADER]: correlationId, "cache-control": "no-store" });
  const ip = clientIp(req);

  return requestContext.run({ correlationId, ip, userAgent: req.headers.get("user-agent")?.slice(0, 400) ?? null, auth: null, dataMode }, async () => {
    let status = 200;
    try {
      const found = match(req.method, pathParts);
      if (!found) throw new HttpStatusError(404, `Cannot ${req.method} /api/v1/${pathParts.join("/")}`);
      if ("methodMismatch" in found) throw new HttpStatusError(404, `Cannot ${req.method} /api/v1/${pathParts.join("/")}`);
      const { route: r, params } = found;
      const def = r.def as unknown as RouteDef<unknown, unknown>;
      status = def.status ?? (req.method === "POST" ? 201 : 200);

      // AuthGuard + PermissionsGuard (fail closed)
      let auth: AuthContext | null = null;
      if (def.access !== "public") {
        if (!authGuard) throw new Error("Auth guard not registered");
        const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
        auth = await authGuard(bearer, r.def);
        requestContext.setAuth(auth);
        if (def.access === "platform" && !auth.isPlatformAdmin) throw Errors.forbidden();
        if (typeof def.access === "object") {
          const missing = def.access.permissions.filter((p) => !auth!.permissions.has(p));
          if (missing.length) throw Errors.forbidden();
        }
      }

      // Throttling: per user when signed in, per IP otherwise; routes may add a stricter limit.
      const tracker = auth ? `user:${auth.userId}` : `ip:${ip ?? "unknown"}`;
      const e = env();
      if (e.NODE_ENV !== "test" && !def.skipThrottle) {
        const retry =
          (def.throttle ? throttle(`${def.method} ${def.path}|${ip ?? "unknown"}`, def.throttle.limit, def.throttle.ttlMs) : null) ??
          throttle(`global|${tracker}`, e.API_RATE_LIMIT_PER_MINUTE, 60_000);
        if (retry !== null) {
          headers.set("retry-after", String(retry));
          throw Errors.rateLimited(retry);
        }
      }

      // Params
      for (const p of def.uuidParams ?? []) {
        if (!UUID.test(params[p] ?? "")) throw new HttpStatusError(400, "Validation failed (uuid is expected)");
      }

      // Query + body (ZodValidationPipe → 422 problem)
      const url = new URL(req.url);
      const query = def.query ? def.query.parse(parseQuery(url.searchParams)) : parseQuery(url.searchParams);
      let rawBody: unknown = undefined;
      let bodyText = "";
      if (!def.rawBody && MUTATING.has(req.method)) {
        bodyText = await req.text();
        if (bodyText.length > (def.bodyLimit ?? 1_048_576)) throw new HttpStatusError(413, "Payload too large");
        if (bodyText) {
          try {
            rawBody = JSON.parse(bodyText);
          } catch {
            throw new HttpStatusError(400, "Malformed request body");
          }
        }
      }
      const body = def.body ? def.body.parse(rawBody ?? {}) : rawBody;

      const request: RouteRequest = {
        params,
        query,
        body,
        auth,
        request: req,
        ip,
        cookies,
        header: (n) => req.headers.get(n),
        setCookie: (n, v, o) => headers.append("set-cookie", serializeCookie(n, v, o)),
        clearCookie: (n, o) => headers.append("set-cookie", serializeCookie(n, "", { ...o, maxAge: 0, expires: new Date(0) })),
        setHeader: (n, v) => headers.set(n, v),
        status: (c) => {
          status = c;
        },
      };

      // Idempotency-Key (port of IdempotencyInterceptor)
      const idemKey = req.headers.get(IDEMPOTENCY_HEADER);
      if (idemKey && MUTATING.has(req.method) && auth) {
        if (!IDEMPOTENCY_KEY.test(idemKey)) {
          throw Errors.validation([{ path: "Idempotency-Key", message: "Use 8–100 letters, digits, '.', '_', ':' or '-'" }]);
        }
        return await withIdempotency(idemKey, auth, req.method, `/api/v1/${pathParts.join("/")}`, bodyText, headers, async () => {
          const result = await def.handler(request);
          return { status, result };
        });
      }

      const result = await def.handler(request);
      if (result instanceof Response) {
        headers.forEach((v, k) => {
          if (k === "set-cookie") result.headers.append(k, v);
          else if (!result.headers.has(k)) result.headers.set(k, v);
        });
        return result;
      }
      return json(status, result, headers);
    } catch (err) {
      const problem = toProblem(err);
      problem.correlationId = correlationId;
      if (problem.status >= 500) console.error(`[${correlationId}] Unhandled error`, err);
      if (err instanceof AppError && err.headers) for (const [k, v] of Object.entries(err.headers)) headers.set(k, v);
      headers.set("content-type", "application/problem+json");
      return new Response(JSON.stringify(problem), { status: problem.status, headers });
    }
  });
}

async function withIdempotency(
  key: string,
  auth: AuthContext,
  method: string,
  path: string,
  bodyText: string,
  headers: Headers,
  run: () => Promise<{ status: number; result: unknown }>,
): Promise<Response> {
  let parsed: unknown = null;
  try {
    parsed = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    parsed = bodyText;
  }
  const requestHash = createHash("sha256").update(`${method} ${path}\n${JSON.stringify(parsed)}`).digest("hex");
  const keys = sys("idempotency_keys");
  const id = `${auth.userId}:${key}`;
  await keys.deleteOne({ _id: id, expiresAt: { $lt: new Date() } });
  const inserted = await keys.insertIgnore({
    _id: id,
    userId: auth.userId,
    key,
    tenantId: auth.tenantId,
    method,
    path,
    requestHash,
    status: "processing",
    responseStatus: null,
    responseBody: null,
    expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
    createdAt: new Date(),
  });
  if (!inserted) {
    const claimed = await keys.findOne({ _id: id });
    if (claimed?.requestHash !== requestHash) throw Errors.idempotencyConflict("This Idempotency-Key was already used for a different request.");
    if (claimed.status !== "completed") throw Errors.idempotencyConflict("A request with this Idempotency-Key is still being processed.");
    headers.set("idempotent-replayed", "true");
    return json(claimed.responseStatus ?? 200, claimed.responseBody ?? undefined, headers);
  }
  try {
    const { status, result } = await run();
    if (result instanceof Response) {
      await keys.deleteOne({ _id: id });
      return result;
    }
    await keys.updateOne({ _id: id }, { $set: { status: "completed", responseStatus: status, responseBody: result ?? null } });
    return json(status, result, headers);
  } catch (err) {
    await keys.deleteOne({ _id: id });
    throw err;
  }
}
