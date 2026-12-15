"use client";

import type { AuthTokensResponse, LoginResponse, MeResponse } from "@vms/contracts";
import type { Permission } from "@vms/permissions";
import { useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import { api, onTokens, refreshSession, refreshWasUnreachable, setAccessToken } from "@/lib/api/client";
import { getQueryClient } from "@/lib/api/query-client";
import { dbName, deleteAllOfflineData, deleteOfflineData } from "@/lib/offline/db";
import { getSyncEngine, stopSync } from "@/lib/offline/engine";

type Status = "loading" | "anonymous" | "authenticated";

/**
 * Non-secret hint that this browser had a session, so signed-out visitors do not trigger a
 * refresh request that is bound to fail. The session itself lives in the httpOnly cookie.
 */
const SESSION_HINT = "vms.hasSession";
/** The last profile, to keep working offline. Holds no credentials. */
const OFFLINE_PROFILE = "vms.offlineProfile";
/** How long the app keeps working without reaching the server (specification: 72 hours). */
export const OFFLINE_GRACE_MS = 72 * 3600_000;
/** Changes still queued when a session expired: kept on the device until that user signs in again. */
const UNSYNCED = "vms.unsyncedOnExpiry";

export interface UnsyncedNotice {
  db: string;
  userId: string;
  name: string;
  count: number;
}

function parseUnsynced(raw: string | null): UnsyncedNotice | null {
  try {
    const n = JSON.parse(raw ?? "null") as UnsyncedNotice | null;
    return n && typeof n.db === "string" && typeof n.count === "number" && n.count > 0 ? n : null;
  } catch {
    return null;
  }
}

/** The changes a previous session left unsent, if any. */
export function unsyncedNotice(): UnsyncedNotice | null {
  return parseUnsynced(read(UNSYNCED));
}

const onStorage = (notify: () => void) => {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
};

/** The same, for the sign-in screen: read in the browser only, and updated when another tab changes it. */
export function useUnsyncedNotice(): UnsyncedNotice | null {
  const raw = useSyncExternalStore(onStorage, () => read(UNSYNCED), () => null);
  return useMemo(() => parseUnsynced(raw), [raw]);
}

/** Tabs of this browser share one session: a sign-out or a different user in one is followed by the others. */
type SessionMessage = { type: "signed-out" } | { type: "signed-in"; userId: string; tenantId: string | null };
const channel = typeof window !== "undefined" && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("vms-session") : null;
const announce = (m: SessionMessage) => channel?.postMessage(m);

/** Forget the signed-in user in this tab (token, sync, cached screens) without asking the server. */
function endLocally(): void {
  setAccessToken(null);
  stopSync();
  getQueryClient().clear();
}

const sameUser = (a: MeResponse | null, b: MeResponse | null) => !!a && !!b && a.user.id === b.user.id && (a.tenant?.id ?? null) === (b.tenant?.id ?? null);

function store(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // storage unavailable
  }
}
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function hasHint(): boolean {
  try {
    return window.localStorage.getItem(SESSION_HINT) !== null;
  } catch {
    return true;
  }
}

/** The profile saved at the last successful sign-in or refresh, if recent enough to work offline. */
function offlineProfile(now = Date.now()): MeResponse | null {
  try {
    const saved = JSON.parse(read(OFFLINE_PROFILE) ?? "null") as { me: MeResponse; at: number } | null;
    return saved && now - saved.at < OFFLINE_GRACE_MS ? saved.me : null;
  } catch {
    return null;
  }
}

interface SessionState {
  status: Status;
  me: MeResponse | null;
  /** Signed in from the saved profile because the server could not be reached. */
  offline: boolean;
  /** Restore the session from the refresh cookie (on page load). */
  bootstrap: () => Promise<void>;
  /** Apply a successful sign-in / refresh / tenant switch. */
  accept: (tokens: AuthTokensResponse) => void;
  signOut: () => Promise<void>;
  reloadMe: () => Promise<void>;
}

export const useSession = create<SessionState>((set, get) => ({
  status: "loading",
  me: null,
  offline: false,
  bootstrap: async () => {
    if (!hasHint()) {
      set({ status: "anonymous", me: null });
      return;
    }
    // No retries at page load: when the server cannot be reached the saved profile takes over at once.
    const tokens = await refreshSession({ retry: false });
    if (tokens) {
      get().accept(tokens);
      return;
    }
    // No connection: keep working with the saved profile and the data on this device.
    const saved = refreshWasUnreachable() ? offlineProfile() : null;
    if (saved) {
      set({ status: "authenticated", me: saved, offline: true });
      return;
    }
    store(SESSION_HINT, null);
    set({ status: "anonymous", me: null, offline: false });
  },
  accept: (tokens) => {
    // Another user or organization: nothing cached for the previous one may show.
    const previous = get().me;
    if (previous && !sameUser(previous, tokens.me)) getQueryClient().clear();
    setAccessToken(tokens.accessToken);
    store(SESSION_HINT, "1");
    store(OFFLINE_PROFILE, JSON.stringify({ me: tokens.me, at: Date.now() }));
    // The user whose session expired is back: the sync engine sends their kept changes.
    if (unsyncedNotice()?.userId === tokens.me.user.id) store(UNSYNCED, null);
    set({ status: "authenticated", me: tokens.me, offline: false });
    if (!sameUser(previous, tokens.me)) announce({ type: "signed-in", userId: tokens.me.user.id, tenantId: tokens.me.tenant?.id ?? null });
  },
  signOut: async () => {
    try {
      await api("/auth/logout", { method: "POST", noRetry: true, online: true });
    } catch {
      // Already signed out server-side, or offline; clear locally regardless.
    }
    endLocally();
    store(SESSION_HINT, null);
    store(OFFLINE_PROFILE, null);
    // Shared devices: nothing of this user's data stays behind. Another user's unsent changes
    // (their session expired) are kept for them.
    const kept = unsyncedNotice();
    const keep = kept && kept.userId !== get().me?.user.id ? kept.db : null;
    if (!keep) store(UNSYNCED, null);
    await deleteAllOfflineData(keep).catch(() => undefined);
    set({ status: "anonymous", me: null, offline: false });
    announce({ type: "signed-out" });
  },
  reloadMe: async () => {
    const me = await api<MeResponse>("/auth/me", { online: true });
    set({ me });
  },
}));

/**
 * The session ended without a sign-out (refresh refused: expired or revoked elsewhere). Changes
 * still queued on this device are kept, and the sign-in screen asks this user to sign in again to
 * send them; with nothing queued, the user's offline data is removed.
 */
async function expire(me: MeResponse | null): Promise<void> {
  const engine = getSyncEngine();
  const queued = engine ? await engine.db.outbox.count().catch(() => 0) : 0;
  endLocally();
  useSession.setState({ status: "anonymous", me: null, offline: false });
  if (!me?.tenant) return;
  const name = dbName(me.tenant.id, me.user.id);
  if (queued > 0) store(UNSYNCED, JSON.stringify({ db: name, userId: me.user.id, name: me.user.name, count: queued } satisfies UnsyncedNotice));
  else await deleteOfflineData(name).catch(() => undefined);
}

// Keep the store in sync with background refreshes: a new token ends offline mode; a refused
// refresh (session expired or revoked elsewhere) ends the session here too.
if (typeof window !== "undefined") {
  onTokens((tokens) => {
    const state = useSession.getState();
    if (tokens) {
      store(OFFLINE_PROFILE, JSON.stringify({ me: tokens.me, at: Date.now() }));
      if (state.status !== "authenticated") return;
      if (!sameUser(state.me, tokens.me)) getQueryClient().clear();
      useSession.setState({ me: tokens.me, offline: false });
    } else if (state.status === "authenticated") {
      void expire(state.me);
    }
  });

  if (channel) {
    channel.onmessage = (e: MessageEvent<SessionMessage>) => {
      const state = useSession.getState();
      if (state.status !== "authenticated") return;
      if (e.data?.type === "signed-out") {
        endLocally();
        useSession.setState({ status: "anonymous", me: null, offline: false });
      } else if (e.data?.type === "signed-in" && (e.data.userId !== state.me?.user.id || e.data.tenantId !== (state.me?.tenant?.id ?? null))) {
        // The browser's session now belongs to someone else (or another organization): follow it.
        endLocally();
        useSession.setState({ status: "loading", me: null, offline: false });
        void state.bootstrap();
      }
    };
  }
}

export function isTokens(r: LoginResponse): r is AuthTokensResponse {
  return r.status === "ok";
}

/** Permission check for showing UI. The API enforces permissions independently. */
export function useCan(): (p: Permission | Permission[]) => boolean {
  const perms = useSession((s) => s.me?.permissions);
  return (p) => {
    if (!perms) return false;
    const list = Array.isArray(p) ? p : [p];
    return list.every((x) => perms.includes(x));
  };
}
