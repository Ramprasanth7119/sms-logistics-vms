"use client";

import type { AuthTokensResponse, LoginResponse, MeResponse } from "@vms/contracts";
import type { Permission } from "@vms/permissions";
import { create } from "zustand";
import { api, onTokens, refreshSession, refreshWasUnreachable, setAccessToken } from "@/lib/api/client";
import { deleteAllOfflineData } from "@/lib/offline/db";
import { stopSync } from "@/lib/offline/engine";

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
    const tokens = await refreshSession();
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
    setAccessToken(tokens.accessToken);
    store(SESSION_HINT, "1");
    store(OFFLINE_PROFILE, JSON.stringify({ me: tokens.me, at: Date.now() }));
    set({ status: "authenticated", me: tokens.me, offline: false });
  },
  signOut: async () => {
    try {
      await api("/auth/logout", { method: "POST", noRetry: true, online: true });
    } catch {
      // Already signed out server-side, or offline; clear locally regardless.
    }
    setAccessToken(null);
    store(SESSION_HINT, null);
    store(OFFLINE_PROFILE, null);
    // Shared devices: nothing of this user's data stays behind.
    stopSync();
    await deleteAllOfflineData().catch(() => undefined);
    set({ status: "anonymous", me: null, offline: false });
  },
  reloadMe: async () => {
    const me = await api<MeResponse>("/auth/me", { online: true });
    set({ me });
  },
}));

// Keep the store in sync with background refreshes: a new token ends offline mode; a rejected
// refresh (session revoked elsewhere) signs out.
if (typeof window !== "undefined") {
  onTokens((tokens) => {
    const state = useSession.getState();
    if (tokens) {
      store(OFFLINE_PROFILE, JSON.stringify({ me: tokens.me, at: Date.now() }));
      if (state.status === "authenticated") useSession.setState({ me: tokens.me, offline: false });
    } else if (state.status === "authenticated") {
      setAccessToken(null);
      stopSync();
      useSession.setState({ status: "anonymous", me: null, offline: false });
    }
  });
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
