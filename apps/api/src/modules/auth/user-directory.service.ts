import { Injectable } from "@nestjs/common";
import { users } from "@vms/db";
import { eq, sql } from "drizzle-orm";
import { DatabaseService } from "../../infra/database/database.service";
import { RedisService } from "../../infra/redis/redis.service";

export interface UserSummary {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: string;
  isPlatformAdmin: boolean;
  mfaEnabled: boolean;
}

const USER_CACHE_TTL_SECONDS = 60;

/** Read access to global user identities, with a short Redis cache for the per-request auth check. */
@Injectable()
export class UserDirectoryService {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  async getSummary(userId: string): Promise<UserSummary | null> {
    const key = `user:${userId}`;
    const cached = await this.redis.getJson<UserSummary>(key);
    if (cached) return cached;
    const row = await this.db.global(async (tx) => (await tx.select().from(users).where(eq(users.id, userId)))[0]);
    if (!row) return null;
    const summary: UserSummary = {
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      status: row.status,
      isPlatformAdmin: row.isPlatformAdmin,
      mfaEnabled: row.mfaEnabled,
    };
    await this.redis.setJson(key, summary, USER_CACHE_TTL_SECONDS);
    return summary;
  }

  async invalidate(userId: string): Promise<void> {
    await this.redis.client.del(`user:${userId}`);
  }

  findByEmail(email: string) {
    return this.db.global(
      async (tx) => (await tx.select().from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`))[0] ?? null,
    );
  }

  findByPhone(phone: string) {
    return this.db.global(async (tx) => (await tx.select().from(users).where(eq(users.phone, phone)))[0] ?? null);
  }
}
