import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import type { LiveStreamMessage } from "@vms/contracts";
import type Redis from "ioredis";
import { Subject } from "rxjs";
import { RedisService } from "../../infra/redis/redis.service";

const CHANNEL_PREFIX = "vms:live:";

/** A live update for one tenant; vendorId lets the stream show it only to users who may see it. */
export interface LiveEnvelope {
  tenantId: string;
  vendorId: string | null;
  /** Set for messages meant for one user only (in-app notifications). */
  userId?: string | null;
  message: LiveStreamMessage;
}

/**
 * Live updates from the worker (positions, connectivity, geofence and trip events) to the API's
 * server-sent event streams, over Redis pub/sub. Fire-and-forget: a missed message is corrected by
 * the next one or by the client's periodic refresh.
 */
@Injectable()
export class LiveBus implements OnModuleDestroy {
  private readonly logger = new Logger(LiveBus.name);
  private subscriber: Redis | null = null;
  private readonly subject = new Subject<LiveEnvelope>();

  constructor(private readonly redis: RedisService) {}

  async publish(envelope: LiveEnvelope): Promise<void> {
    try {
      await this.redis.client.publish(`${CHANNEL_PREFIX}${envelope.tenantId}`, JSON.stringify(envelope));
    } catch (err) {
      this.logger.warn({ err }, "Live update not published");
    }
  }

  /** All tenants' updates (the stream endpoint filters by tenant and vendor). Subscribes lazily. */
  updates(): Subject<LiveEnvelope> {
    if (!this.subscriber) {
      this.subscriber = this.redis.client.duplicate();
      this.subscriber.on("pmessage", (_pattern, _channel, raw: string) => {
        try {
          this.subject.next(JSON.parse(raw) as LiveEnvelope);
        } catch {
          // ignore malformed messages
        }
      });
      void this.subscriber.psubscribe(`${CHANNEL_PREFIX}*`);
    }
    return this.subject;
  }

  async onModuleDestroy(): Promise<void> {
    this.subject.complete();
    await this.subscriber?.quit().catch(() => undefined);
  }
}
