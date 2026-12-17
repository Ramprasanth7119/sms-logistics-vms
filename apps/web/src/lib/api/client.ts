import { type AuthTokensResponse, CSRF_HEADER, CSRF_HEADER_VALUE, type ProblemDetails } from "@vms/contracts";

/** Same-origin API served by this app (src/app/api/v1). Override only to point at another deployment. */
const CONFIGURED_API = (process.env.NEXT_PUBLIC_API_URL ?? "/api/v1").replace(/\/$/, "");
/** Absolute in the browser: request code builds URLs with `new URL()`, which rejects a bare path. */
export const API_BASE = /^https?:\/\//.test(CONFIGURED_API) || typeof window === "undefined" ? CONFIGURED_API : `${window.location.origin}${CONFIGURED_API}`;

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

/** True when the request never reached the server (offline, DNS, connection refused). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError;
}

export function errorMessage(err: unknown): string {
  // The same save key with a different form: the first try may have been saved before the edit.
  if (err instanceof ApiError && err.code === "idempotency_conflict") return "Your earlier save may have gone through. Check the list before saving again.";
  if (err instanceof ApiError) return err.message;
  if (err instanceof TypeError) return "Cannot reach the server. Check your connection and try again.";
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong. Please try again.";
}

type TokenListener = (tokens: AuthTokensResponse | null) => void;

let accessToken: string | null = null;
let refreshInFlight: Promise<AuthTokensResponse | null> | null = null;
let lastRefreshUnreachable = false;

/** The last refresh failed because the server could not be reached (not because the session ended). */
export function refreshWasUnreachable(): boolean {
  return lastRefreshUnreachable;
}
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

/** The server answered, but could not decide (5xx, 429): the session may still be valid. */
class RefreshUnavailable extends Error {}

/** Waits before each new refresh attempt while the server cannot be reached. */
export const REFRESH_RETRY_MS = [1_000, 2_000, 5_000, 10_000] as const;

/**
 * Exchange the refresh cookie for a new access token. Only one refresh runs at a time — across
 * tabs too (Web Locks), because the server revokes the session if a refresh token is used twice.
 *
 * Only a refusal (401, 403 or another 4xx) ends the session: listeners get `null`. A 5xx, a 429
 * or a network error keeps it: the refresh is retried after 1, 2, 5 and 10 seconds (unless
 * `retry` is false), then answers `null` with `refreshWasUnreachable()` true and no listener call.
 */
export function refreshSession(options: { retry?: boolean } = {}): Promise<AuthTokensResponse | null> {
  refreshInFlight ??= (async () => {
    lastRefreshUnreachable = false;
    const run = async () => {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", [CSRF_HEADER]: CSRF_HEADER_VALUE },
        body: "{}",
      });
      if (res.status >= 500 || res.status === 429) throw new RefreshUnavailable(`refresh answered ${res.status}`);
      if (!res.ok) return null;
      return (await res.json()) as AuthTokensResponse;
    };
    const waits = options.retry === false ? [] : REFRESH_RETRY_MS;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const tokens = typeof navigator !== "undefined" && "locks" in navigator ? await navigator.locks.request("vms-refresh", run) : await run();
          accessToken = tokens?.accessToken ?? null;
          tokenListeners.forEach((l) => l(tokens));
          return tokens;
        } catch (err) {
          if (!(err instanceof RefreshUnavailable) && !isNetworkError(err)) throw err;
          const wait = waits[attempt];
          if (wait === undefined) {
            lastRefreshUnreachable = true;
            offline?.networkFailed();
            return null;
          }
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    } catch {
      // An unreadable answer: treated as not refreshed (the caller decides), session left as it is.
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

/**
 * Offline support, registered by the sync engine for the signed-in user. Reads are answered from
 * the device when offline (or while local changes are waiting to sync); offline-capable writes are
 * queued and answered with the optimistic result.
 */
export interface OfflineHandler {
  /** Serve reads from the device rather than the server. */
  preferLocal(): boolean;
  /** The answer from the device for a GET, or undefined when it is not available offline. */
  read(path: string, query: Record<string, string>): Promise<unknown>;
  /** Queue a write when it must be (offline, or behind queued changes); undefined = send it now. */
  write(method: string, path: string, body: unknown, mustQueue: boolean): Promise<unknown>;
  networkFailed(): void;
  networkOk(): void;
}

let offline: OfflineHandler | null = null;

export function setOfflineHandler(handler: OfflineHandler | null): void {
  offline = handler;
}

/**
 * Server-sent events with the access token (EventSource cannot send headers). Calls `onEvent`
 * for each event until `signal` aborts; resolves when the stream ends, rejects on errors.
 */
export async function streamEvents(path: string, onEvent: (type: string, data: unknown) => void, signal: AbortSignal): Promise<void> {
  let res = await fetch(`${API_BASE}${path}`, { headers: { accept: "text/event-stream", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) }, signal, credentials: "include" });
  if (res.status === 401 && (await refreshSession())) {
    res = await fetch(`${API_BASE}${path}`, { headers: { accept: "text/event-stream", authorization: `Bearer ${accessToken}` }, signal, credentials: "include" });
  }
  if (!res.ok || !res.body) throw await parseError(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let type = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) type = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      try {
        onEvent(type, JSON.parse(data));
      } catch {
        // ignore malformed events
      }
    }
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | undefined | null>;
  idempotencyKey?: string;
  /** Skip the automatic refresh-and-retry on 401 (used by the auth endpoints themselves). */
  noRetry?: boolean;
  /** Always go to the server (the sync engine itself). */
  online?: boolean;
  /** Cancels the request (React Query passes one: a superseded search stops downloading). */
  signal?: AbortSignal;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const url = new URL(`${API_BASE}${path}`);
  const query: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") {
      url.searchParams.set(k, String(v));
      query[k] = String(v);
    }
  }
  const method = options.method ?? "GET";
  const local = options.online ? null : offline;
  if (local) {
    if (method === "GET" && local.preferLocal()) {
      const answer = await local.read(path, query);
      if (answer !== undefined) return answer as T;
    }
    if (method !== "GET") {
      const queued = await local.write(method, path, options.body, false);
      if (queued !== undefined) return queued as T;
    }
  }
  const send = () =>
    fetch(url, {
      method,
      credentials: "include",
      headers: {
        ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...(options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {}),
        [CSRF_HEADER]: CSRF_HEADER_VALUE,
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });

  let res: Response;
  try {
    res = await send();
  } catch (err) {
    if (!isNetworkError(err) || !offline) throw err;
    offline.networkFailed();
    if (local) {
      const answer = method === "GET" ? await local.read(path, query) : await local.write(method, path, options.body, true);
      if (answer !== undefined) return answer as T;
    }
    throw err;
  }
  offline?.networkOk();
  if (res.status === 401 && !options.noRetry) {
    const refreshed = await refreshSession();
    if (refreshed) res = await send();
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Download a file the API generates (e.g. a CSV export), with the session's credentials. */
/** Saves a file the API returns; with `body` the request is a POST (e.g. a report built from an upload). */
export async function downloadFile(path: string, query: Record<string, string | undefined> = {}, fallbackName = "export.csv", body?: unknown): Promise<void> {
  const { blob, name } = await fetchFile(path, query, fallbackName, body);
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** A file from the API (with the session), and the name the server gave it. */
export async function fetchFile(path: string, query: Record<string, string | undefined> = {}, fallbackName = "export.csv", body?: unknown): Promise<{ blob: Blob; name: string }> {
  const url = new URL(`${API_BASE}${path}`);
  for (const [k, v] of Object.entries(query)) if (v) url.searchParams.set(k, v);
  const get = () =>
    fetch(url, {
      credentials: "include",
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: { ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), [CSRF_HEADER]: CSRF_HEADER_VALUE },
    });
  let res = await get();
  if (res.status === 401 && (await refreshSession())) res = await get();
  if (!res.ok) throw await parseError(res);
  const raw = res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1];
  const name = raw ? decodeURIComponent(raw) : fallbackName;
  return { blob: await res.blob(), name };
}
