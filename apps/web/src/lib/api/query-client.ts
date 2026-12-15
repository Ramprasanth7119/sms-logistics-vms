import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./client";
import { OfflineUnavailableError } from "@/lib/offline/local-api";

/** Reports, analytics and dashboards: costly to build and fine for 5 minutes, so not refetched on focus. */
export const SLOW_QUERY = { staleTime: 5 * 60_000, refetchOnWindowFocus: false } as const;

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        // Requests still run without a connection: the API client answers them from the device.
        networkMode: "always",
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && !(err instanceof OfflineUnavailableError) && count < 2,
      },
      mutations: { networkMode: "always" },
    },
  });
}

let browserClient: QueryClient | undefined;

/**
 * One cache per browser tab, reachable outside React so the session can empty it on sign-out or a
 * change of user. Server rendering gets a fresh one per call: a shared one would mix users.
 */
export function getQueryClient(): QueryClient {
  if (typeof window === "undefined") return makeQueryClient();
  return (browserClient ??= makeQueryClient());
}
