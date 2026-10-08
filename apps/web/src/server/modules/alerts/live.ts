import "server-only";
import { EventEmitter } from "node:events";
import type { LiveStreamMessage } from "@vms/contracts";
import * as liveBusModule from "../tracking/live-bus.service";

/**
 * Adapter over the tracking module's LiveBus (the old Redis pub/sub bus, now an in-process
 * EventEmitter). Alerts publish "alert" and "notification" messages through it so the GPS stream
 * keeps receiving them, and /notifications/stream subscribes to it.
 *
 * The LiveBus port belongs to another module; this adapter accepts the likely shapes of its API
 * (`subscribe(fn)`, `updates()` returning an rxjs-like subject or an EventEmitter). When none fits,
 * a local emitter carries this module's own messages so the notification stream still works.
 */

/** A live update for one tenant; vendorId lets the stream show it only to users who may see it. */
export interface LiveEnvelope {
  tenantId: string;
  vendorId: string | null;
  /** Set for messages meant for one user only (in-app notifications). */
  userId?: string | null;
  message: LiveStreamMessage;
}

type Listener = (e: LiveEnvelope) => void;
type Unsubscribe = () => void;

interface BusLike {
  publish?: (e: LiveEnvelope) => unknown;
  subscribe?: (fn: Listener) => unknown;
  updates?: () => unknown;
  on?: (event: string, fn: Listener) => unknown;
  off?: (event: string, fn: Listener) => unknown;
}

const g = globalThis as unknown as { _vmsAlertsLocalBus?: EventEmitter };
const local = (g._vmsAlertsLocalBus ??= new EventEmitter().setMaxListeners(0));

function bus(): BusLike | null {
  const m = liveBusModule as unknown as Record<string, unknown>;
  const candidate = (m.liveBus ?? m.liveBusService ?? m.default) as BusLike | undefined;
  return candidate && typeof candidate === "object" ? candidate : null;
}

function toUnsubscribe(handle: unknown, fallback?: Unsubscribe): Unsubscribe | null {
  if (typeof handle === "function") return handle as Unsubscribe;
  if (handle && typeof (handle as { unsubscribe?: unknown }).unsubscribe === "function") return () => (handle as { unsubscribe: () => void }).unsubscribe();
  return fallback ?? null;
}

const EVENT_NAMES = ["update", "message"];

/** Subscribe to the shared bus; null when its API is not one this adapter knows. */
function subscribeShared(fn: Listener): Unsubscribe | null {
  const b = bus();
  if (!b) return null;
  try {
    if (typeof b.subscribe === "function") {
      const u = toUnsubscribe(b.subscribe(fn));
      if (u) return u;
    }
    if (typeof b.updates === "function") {
      const source = b.updates() as BusLike & { subscribe?: (fn: Listener) => unknown };
      if (source && typeof source.subscribe === "function") {
        const u = toUnsubscribe(source.subscribe(fn));
        if (u) return u;
      }
      if (source && typeof source.on === "function") {
        for (const name of EVENT_NAMES) source.on(name, fn);
        return () => {
          for (const name of EVENT_NAMES) source.off?.(name, fn);
        };
      }
    }
    if (typeof b.on === "function") {
      for (const name of EVENT_NAMES) b.on(name, fn);
      return () => {
        for (const name of EVENT_NAMES) b.off?.(name, fn);
      };
    }
  } catch (err) {
    console.warn("Live bus subscription failed; using the alerts module's own channel", err);
  }
  return null;
}

let sharedWorks: boolean | null = null;

/** Fire-and-forget, like the old LiveBus.publish: a missed message is corrected by the next refresh. */
export async function publishLive(envelope: LiveEnvelope): Promise<void> {
  local.emit("update", envelope);
  const b = bus();
  if (!b || typeof b.publish !== "function") return;
  try {
    await b.publish(envelope);
  } catch (err) {
    console.warn("Live update not published", err);
  }
}

/** Every tenant's updates; the caller filters by tenant, vendor and user. */
export function subscribeLive(fn: Listener): Unsubscribe {
  if (sharedWorks !== false) {
    const shared = subscribeShared(fn);
    if (shared) {
      sharedWorks = true;
      // Messages of this module reach the shared bus too: skip the local copy to avoid duplicates.
      return shared;
    }
    sharedWorks = false;
  }
  local.on("update", fn);
  return () => local.off("update", fn);
}
