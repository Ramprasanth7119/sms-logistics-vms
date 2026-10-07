"use client";

import type { AuthTokensResponse, LoginResponse, MeResponse } from "@vms/contracts";
import type { Permission } from "@vms/permissions";
import { create } from "zustand";
import { api, onTokens, refreshSession, setAccessToken } from "@/lib/api/client";

type Status = "loading" | "anonymous" | "authenticated";

/**
 * Non-secret hint that this browser had a session, so signed-out visitors do not trigger a
 * refresh request that is bound to fail. The session itself lives in the httpOnly cookie.
 */
const SESSION_HINT = "vms.hasSession";
function setHint(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(SESSION_HINT, "1");
    else window.localStorage.removeItem(SESSION_HINT);
  } catch {
    // storage unavailable — fall back to always trying to refresh
  }
}
function hasHint(): boolean {
  try {
    return window.localStorage.getItem(SESSION_HINT) !== null;
  } catch {
    return true;
  }
}

interface SessionState {
  status: Status;
  me: MeResponse | null;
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
  bootstrap: async () => {
    if (!hasHint()) {
      set({ status: "anonymous", me: null });
      return;
    }
    const tokens = await refreshSession();
    if (tokens) get().accept(tokens);
    else {
      setHint(false);
      set({ status: "anonymous", me: null });
    }
  },
  accept: (tokens) => {
    setAccessToken(tokens.accessToken);
    setHint(true);
    set({ status: "authenticated", me: tokens.me });
  },
  signOut: async () => {
    try {
      await api("/auth/logout", { method: "POST", noRetry: true });
    } catch {
      // Already signed out server-side; clear locally regardless.
    }
    setAccessToken(null);
    setHint(false);
    set({ status: "anonymous", me: null });
  },
  reloadMe: async () => {
    const me = await api<MeResponse>("/auth/me");
    set({ me });
  },
}));

// Keep the store in sync when a background refresh fails (session revoked elsewhere).
if (typeof window !== "undefined") {
  onTokens((tokens) => {
    const state = useSession.getState();
    if (tokens) {
      if (state.status === "authenticated") useSession.setState({ me: tokens.me });
    } else if (state.status === "authenticated") {
      setAccessToken(null);
      useSession.setState({ status: "anonymous", me: null });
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
