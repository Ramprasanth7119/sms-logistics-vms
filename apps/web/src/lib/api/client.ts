import { type AuthTokensResponse, CSRF_HEADER, CSRF_HEADER_VALUE, type ProblemDetails } from "@vms/contracts";

export const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1").replace(/\/$/, "");

/** An API error in RFC 9457 problem form, with the stable `code` for branching in the UI. */
export class ApiError extends Error {
  constructor(readonly problem: ProblemDetails) {
    super(problem.detail ?? problem.title);
  }
  get status() {
    return this.problem.status;
  }
  get code() {
    return this.problem.code;
  }
  /** Field errors keyed by path, for forms. */
  fieldErrors(): Record<string, string> {
    return Object.fromEntries((this.problem.errors ?? []).map((e) => [e.path, e.message]));
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof TypeError) return "Cannot reach the server. Check your connection and try again.";
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong. Please try again.";
}

type TokenListener = (tokens: AuthTokensResponse | null) => void;

let accessToken: string | null = null;
let refreshInFlight: Promise<AuthTokensResponse | null> | null = null;
const tokenListeners = new Set<TokenListener>();

/** The access token lives in memory only; the refresh token is an httpOnly cookie the script cannot read. */
export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function onTokens(listener: TokenListener): () => void {
  tokenListeners.add(listener);
  return () => tokenListeners.delete(listener);
}

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ProblemDetails;
    if (body && typeof body.code === "string") return new ApiError(body);
  } catch {
    // fall through
  }
  return new ApiError({ type: "about:blank", title: res.statusText || "Request failed", status: res.status, code: "internal_error" });
}

/**
 * Exchange the refresh cookie for a new access token. Only one refresh runs at a time — across
 * tabs too (Web Locks), because the server revokes the session if a refresh token is used twice.
 */
export function refreshSession(): Promise<AuthTokensResponse | null> {
  refreshInFlight ??= (async () => {
    const run = async () => {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", [CSRF_HEADER]: CSRF_HEADER_VALUE },
        body: "{}",
      });
      if (!res.ok) return null;
      return (await res.json()) as AuthTokensResponse;
    };
    try {
      const tokens =
        typeof navigator !== "undefined" && "locks" in navigator
          ? await navigator.locks.request("vms-refresh", run)
          : await run();
      accessToken = tokens?.accessToken ?? null;
      tokenListeners.forEach((l) => l(tokens));
      return tokens;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | undefined | null>;
  idempotencyKey?: string;
  /** Skip the automatic refresh-and-retry on 401 (used by the auth endpoints themselves). */
  noRetry?: boolean;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const url = new URL(`${API_BASE}${path}`);
  for (const [k, v] of Object.entries(options.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const send = () =>
    fetch(url, {
      method: options.method ?? "GET",
      credentials: "include",
      headers: {
        ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...(options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {}),
        [CSRF_HEADER]: CSRF_HEADER_VALUE,
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

  let res = await send();
  if (res.status === 401 && !options.noRetry) {
    const refreshed = await refreshSession();
    if (refreshed) res = await send();
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
