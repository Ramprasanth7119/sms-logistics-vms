import "server-only";
import { EventEmitter } from "node:events";
import type { LiveStreamMessage } from "@vms/contracts";
import { type DataMode, requestContext } from "@/server/core/context";

// Port of apps/api/src/modules/tracking/live-bus.service.ts. Redis pub/sub between the worker and
// the API processes is replaced by an in-process EventEmitter: telemetry, jobs and the SSE streams
// all run in the Next.js server process. Channels are keyed by data mode (live/demo) and tenant.

/** A live update for one tenant; vendorId lets the stream show it only to users who may see it. */
export interface LiveEnvelope {
  tenantId: string;
  vendorId: string | null;
  /** Set for messages meant for one user only (in-app notifications). */
  userId?: string | null;
  message: LiveStreamMessage;
}

/** Minimal stand-in for the RxJS Subject the old updates() returned. */
export interface LiveSubscription {
  unsubscribe(): void;
}

// One emitter per process, shared by every bundle that imports this file (route handlers and the
// instrumentation hook can load separate module instances).
const g = globalThis as unknown as { _vmsLiveBus?: EventEmitter };
function emitter(): EventEmitter {
  if (!g._vmsLiveBus) {
    g._vmsLiveBus = new EventEmitter();
    g._vmsLiveBus.setMaxListeners(0);
  }
  return g._vmsLiveBus;
}

const channel = (mode: DataMode, tenantId?: string) => (tenantId ? `live:${mode}:${tenantId}` : `live:${mode}`);
const currentMode = (): DataMode => requestContext.get()?.dataMode ?? "live";

const HEARTBEAT_MS = 25_000;

/**
 * Live updates (positions, connectivity, geofence and trip events, alerts, notifications) to the
 * server-sent event streams. Fire-and-forget: a missed message is corrected by the next one or by
 * the client's periodic refresh.
 */
export class LiveBus {
  /** Publish to the subscribers of the envelope's tenant, in the current (or given) data mode. */
  async publish(envelope: LiveEnvelope, mode: DataMode = currentMode()): Promise<void> {
    try {
      const e = emitter();
      e.emit(channel(mode, envelope.tenantId), envelope);
      e.emit(channel(mode), envelope);
    } catch (err) {
      console.warn("Live update not published", err);
    }
  }

  /**
   * Updates of one tenant, or of every tenant when called with only a handler (the alerts module's
   * adapter does that and filters itself). Returns the unsubscribe function.
   */
  subscribe(handler: (envelope: LiveEnvelope) => void): () => void;
  subscribe(tenantId: string, handler: (envelope: LiveEnvelope) => void, mode?: DataMode): () => void;
  subscribe(a: string | ((envelope: LiveEnvelope) => void), b?: (envelope: LiveEnvelope) => void, mode: DataMode = currentMode()): () => void {
    const handler = typeof a === "function" ? a : b!;
    const name = typeof a === "function" ? channel(mode) : channel(mode, a);
    const safe = (envelope: LiveEnvelope) => {
      try {
        handler(envelope);
      } catch {
        // a broken subscriber must not affect the publisher
      }
    };
    emitter().on(name, safe);
    return () => emitter().off(name, safe);
  }

  /** All tenants' updates of a data mode (the old Subject; the stream endpoints filter by tenant and vendor). */
  updates(mode: DataMode = currentMode()): { subscribe(handler: (envelope: LiveEnvelope) => void): LiveSubscription } {
    return {
      subscribe: (handler) => {
        const name = channel(mode);
        emitter().on(name, handler);
        return { unsubscribe: () => emitter().off(name, handler) };
      },
    };
  }

  /**
   * A server-sent event stream of one tenant's updates that pass `filter`, with a "ping" every 25 s,
   * in the format NestJS @Sse() wrote (`event: <type>`, `id: <n>`, `data: <json>`). Ends when the
   * client disconnects (`signal`). Shared by GET /gps/stream and GET /notifications/stream.
   */
  sse(opts: { tenantId: string; signal: AbortSignal; filter: (envelope: LiveEnvelope) => boolean; mode?: DataMode }): Response {
    const mode = opts.mode ?? currentMode();
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let id = 0;
        let closed = false;
        const send = (type: string, data: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`event: ${type}\nid: ${++id}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            cleanup();
          }
        };
        const unsubscribe = this.subscribe(
          opts.tenantId,
          (e) => {
            if (opts.filter(e)) send(e.message.type, e.message);
          },
          mode,
        );
        const heartbeat = setInterval(() => send("ping", { at: new Date().toISOString() }), HEARTBEAT_MS);
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          opts.signal.removeEventListener("abort", cleanup);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        if (opts.signal.aborted) cleanup();
        else opts.signal.addEventListener("abort", cleanup);
        // Flush the headers through proxies; comment lines are ignored by the client.
        controller.enqueue(encoder.encode(":\n\n"));
      },
      cancel: () => cleanup(),
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  }
}

export const liveBus = new LiveBus();
