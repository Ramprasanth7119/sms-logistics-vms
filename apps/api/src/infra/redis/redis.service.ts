import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { ENV, type Env } from "../../config/env";

export const REDIS_PREFIX = "vms:";

/** Shared Redis connection for caches, counters and rate limits (keys are prefixed with "vms:"). */
@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.client = new Redis(env.REDIS_URL, { keyPrefix: REDIS_PREFIX, maxRetriesPerRequest: 3, lazyConnect: false });
  }

  /** A new connection for BullMQ, which manages its own key prefix and blocking commands. */
  createQueueConnection(): Redis {
    return new Redis(this.env.REDIS_URL, { maxRetriesPerRequest: null });
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.client.set(key, JSON.stringify(value), "EX", ttlSeconds);
  }

  /** Increment a counter, starting its expiry window on first use. Returns the new count. */
  async hit(key: string, windowSeconds: number): Promise<number> {
    const results = await this.client.multi().incr(key).expire(key, windowSeconds, "NX").exec();
    return Number(results?.[0]?.[1] ?? 0);
  }

  async ping(): Promise<void> {
    await this.client.ping();
  }

  async onModuleDestroy(): Promise<void> {
    this.client.disconnect();
  }
}
