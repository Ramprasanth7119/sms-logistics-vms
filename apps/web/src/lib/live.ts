"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LiveResponse, LiveStreamMessage } from "@vms/contracts";
import { useEffect, useState } from "react";
import { api, streamEvents } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";

export type StreamState = "connecting" | "live" | "polling";

/**
 * The live fleet: loaded once, then kept current by the server's event stream (positions,
 * connectivity, trip changes). If the stream drops it reconnects with backoff; a full refresh
 * every minute corrects anything missed.
 */
export function useLiveFleet(enabled = true) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const key = ["live", tenant];
  const [stream, setStream] = useState<StreamState>("connecting");
  const query = useQuery({ queryKey: key, queryFn: () => api<LiveResponse>("/gps/live"), refetchInterval: 60_000, enabled });

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let attempt = 0;
    let stopped = false;
    const onEvent = (_type: string, data: unknown) => {
      const message = data as LiveStreamMessage | { type: "ping" };
      // Live only once the server has actually sent something (an event or its keep-alive ping).
      attempt = 0;
      setStream("live");
      if (message.type === "ping") return;
      if (message.type === "position") {
        qc.setQueryData<LiveResponse>(key, (old) => {
          if (!old) return old;
          const items = old.items.some((v) => v.vehicleId === message.vehicle.vehicleId)
            ? old.items.map((v) => (v.vehicleId === message.vehicle.vehicleId ? message.vehicle : v))
            : [...old.items, message.vehicle];
          return { ...old, items };
        });
      } else if (message.type === "connectivity") {
        qc.setQueryData<LiveResponse>(key, (old) =>
          old ? { ...old, items: old.items.map((v) => (v.vehicleId === message.vehicleId ? { ...v, connectivity: message.connectivity } : v)) } : old,
        );
      } else if (message.type === "trip") {
        void qc.invalidateQueries({ queryKey: [tenant, "trips"] });
        void qc.invalidateQueries({ queryKey: [tenant, "trip", message.tripId] });
      }
    };
    const run = async () => {
      while (!stopped) {
        try {
          setStream("connecting");
          await streamEvents("/gps/stream", onEvent, controller.signal);
        } catch {
          if (stopped) return;
          setStream("polling");
        }
        attempt += 1;
        await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** attempt) * (0.5 + Math.random())));
      }
    };
    void run();
    return () => {
      stopped = true;
      controller.abort();
    };
    // The stream follows the tenant; the query key is derived from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant, enabled]);

  return { ...query, stream };
}
