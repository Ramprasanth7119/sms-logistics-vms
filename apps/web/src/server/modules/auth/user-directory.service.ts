import "server-only";
import { sys } from "@/server/core/mongo";
import { TtlCache } from "./cache";

// Port of apps/api/src/modules/auth/user-directory.service.ts (Redis cache → per-process TTL cache).

export interface UserSummary {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: string;
  isPlatformAdmin: boolean;
  mfaEnabled: boolean;
}

/** Full user document (the Drizzle `users` row). */
export interface UserRow {
  _id: string;
  id: string;
  email: string | null;
  phone: string | null;
  name: string;
  passwordHash: string | null;
  status: string;
  isPlatformAdmin: boolean;
  mfaEnabled: boolean;
  failedLoginCount: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  passwordChangedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

/** Case-insensitive comparison for e-mail addresses (the old `lower(email)` unique index). */
export const EMAIL_COLLATION = { locale: "en", strength: 2 } as const;

const USER_CACHE_TTL_SECONDS = 60;
const cache = new TtlCache<UserSummary>("user", USER_CACHE_TTL_SECONDS * 1000);

/** Read access to global user identities, with a short cache for the per-request auth check. */
export class UserDirectoryService {
  async getSummary(userId: string): Promise<UserSummary | null> {
    const cached = cache.get(userId);
    if (cached) return cached;
    const row = await this.findById(userId);
    if (!row) return null;
    const summary: UserSummary = {
      id: row._id,
      name: row.name,
      email: row.email ?? null,
      phone: row.phone ?? null,
      status: row.status,
      isPlatformAdmin: !!row.isPlatformAdmin,
      mfaEnabled: !!row.mfaEnabled,
    };
    cache.set(userId, summary);
    return summary;
  }

  async invalidate(userId: string): Promise<void> {
    cache.delete(userId);
  }

  async findById(userId: string): Promise<UserRow | null> {
    return (await sys("users").findOne({ _id: userId })) as UserRow | null;
  }

  async findByEmail(email: string): Promise<UserRow | null> {
    return (await sys("users").findOne({ email }, { collation: EMAIL_COLLATION })) as UserRow | null;
  }

  async findByPhone(phone: string): Promise<UserRow | null> {
    return (await sys("users").findOne({ phone })) as UserRow | null;
  }
}

export const userDirectoryService = new UserDirectoryService();
