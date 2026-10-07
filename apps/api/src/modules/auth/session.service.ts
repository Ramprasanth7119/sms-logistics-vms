import { Injectable } from "@nestjs/common";
import type { SessionItem } from "@vms/contracts";
import { refreshTokens, sessions, type Transaction } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { randomToken, sha256Hex } from "../../common/crypto";
import { DatabaseService } from "../../infra/database/database.service";
import { RedisService } from "../../infra/redis/redis.service";

export const REFRESH_TOKEN_TTL_SECONDS = 14 * 24 * 3600;
export const SESSION_ABSOLUTE_TTL_SECONDS = 30 * 24 * 3600;
/** How long a just-consumed refresh token may be retried (lost response) before reuse counts as theft. */
export const REFRESH_REUSE_GRACE_SECONDS = 30;
const SESSION_CACHE_TTL_SECONDS = 60;
const TOUCH_INTERVAL_SECONDS = 5 * 60;

export interface SessionState {
  id: string;
  userId: string;
  tenantId: string | null;
  membershipId: string | null;
  mfaVerified: boolean;
  clientType: "web" | "mobile";
  expiresAt: string;
  revoked: boolean;
}

export interface CreateSessionInput {
  userId: string;
  tenantId: string | null;
  membershipId: string | null;
  clientType: "web" | "mobile";
  mfaVerified: boolean;
  userAgent: string | null;
  ip: string | null;
}

export type RotateResult =
  | { status: "ok"; session: SessionState; refreshToken: string }
  | { status: "invalid" }
  | { status: "reused"; sessionId: string; userId: string };

/**
 * Device sessions with rotating refresh tokens.
 * - Each refresh consumes the presented token and issues a new one in the same family.
 * - Presenting an already-used token means it was stolen or replayed: the whole session is revoked —
 *   except a quick retry (within the grace period, successor never used), which is a lost response.
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  async create(tx: Transaction, input: CreateSessionInput): Promise<{ session: SessionState; refreshToken: string }> {
    const id = uuidv7();
    const expiresAt = new Date(Date.now() + SESSION_ABSOLUTE_TTL_SECONDS * 1000);
    await tx.insert(sessions).values({
      id,
      userId: input.userId,
      tenantId: input.tenantId,
      membershipId: input.membershipId,
      clientType: input.clientType,
      mfaVerified: input.mfaVerified,
      userAgent: input.userAgent,
      deviceLabel: deviceLabelFrom(input.userAgent, input.clientType),
      ip: input.ip,
      expiresAt,
    });
    const refreshToken = await this.issueRefreshToken(tx, id, null, expiresAt);
    return {
      session: {
        id,
        userId: input.userId,
        tenantId: input.tenantId,
        membershipId: input.membershipId,
        mfaVerified: input.mfaVerified,
        clientType: input.clientType,
        expiresAt: expiresAt.toISOString(),
        revoked: false,
      },
      refreshToken,
    };
  }

  /** Consume a refresh token and issue its successor. */
  async rotate(rawToken: string): Promise<RotateResult> {
    const tokenHash = sha256Hex(rawToken);
    return this.db.global(async (tx) => {
      const rows = await tx
        .select({ token: refreshTokens, session: sessions })
        .from(refreshTokens)
        .innerJoin(sessions, eq(sessions.id, refreshTokens.sessionId))
        .where(eq(refreshTokens.tokenHash, tokenHash))
        .for("update");
      const row = rows[0];
      if (!row) return { status: "invalid" } as const;
      const { token, session } = row;
      const now = new Date();

      if (session.revokedAt || session.expiresAt <= now || token.expiresAt <= now) {
        return { status: "invalid" } as const;
      }
      if (token.revokedAt) {
        return { status: "reused", sessionId: session.id, userId: session.userId } as const;
      }
      if (token.usedAt) {
        // A client that lost the response (page navigated away, connection dropped) retries with the
        // token it still holds. Tolerate that briefly — but only while the successor is unused;
        // otherwise someone else is holding a copy of the token, which is treated as theft.
        const successor = (
          await tx.select().from(refreshTokens).where(eq(refreshTokens.parentId, token.id)).for("update")
        )[0];
        const withinGrace = now.getTime() - token.usedAt.getTime() <= REFRESH_REUSE_GRACE_SECONDS * 1000;
        if (!withinGrace || !successor || successor.usedAt || successor.revokedAt) {
          return { status: "reused", sessionId: session.id, userId: session.userId } as const;
        }
        await tx.update(refreshTokens).set({ revokedAt: now }).where(eq(refreshTokens.id, successor.id));
        const refreshToken = await this.issueRefreshToken(tx, session.id, token.id, session.expiresAt);
        await tx.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, session.id));
        return { status: "ok", session: toState(session), refreshToken } as const;
      }

      await tx.update(refreshTokens).set({ usedAt: now }).where(eq(refreshTokens.id, token.id));
      const refreshToken = await this.issueRefreshToken(tx, session.id, token.id, session.expiresAt);
      await tx.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, session.id));
      return { status: "ok", session: toState(session), refreshToken } as const;
    });
  }

  async getState(sessionId: string): Promise<SessionState | null> {
    const key = `session:${sessionId}`;
    const cached = await this.redis.getJson<SessionState>(key);
    if (cached) return cached;
    const row = await this.db.global(async (tx) => (await tx.select().from(sessions).where(eq(sessions.id, sessionId)))[0]);
    if (!row) return null;
    const state = toState(row);
    await this.redis.setJson(key, state, SESSION_CACHE_TTL_SECONDS);
    return state;
  }

  async revoke(sessionId: string, reason: string, tx?: Transaction): Promise<void> {
    const run = async (t: Transaction) => {
      await t
        .update(sessions)
        .set({ revokedAt: new Date(), revokedReason: reason })
        .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
      await t
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.sessionId, sessionId), isNull(refreshTokens.revokedAt)));
    };
    if (tx) await run(tx);
    else await this.db.global(run);
    await this.redis.client.del(`session:${sessionId}`);
  }

  /** Revoke every session of a user, optionally keeping one (e.g. after a password change). */
  async revokeAllForUser(userId: string, reason: string, exceptSessionId?: string): Promise<number> {
    const ids = await this.db.global(async (tx) => {
      const active = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, userId),
            isNull(sessions.revokedAt),
            exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined,
          ),
        );
      for (const s of active) await this.revoke(s.id, reason, tx);
      return active.map((s) => s.id);
    });
    if (ids.length) await this.redis.client.del(...ids.map((id) => `session:${id}`));
    return ids.length;
  }

  async switchTenant(sessionId: string, tenantId: string | null, membershipId: string | null): Promise<void> {
    await this.db.global((tx) => tx.update(sessions).set({ tenantId, membershipId }).where(eq(sessions.id, sessionId)));
    await this.redis.client.del(`session:${sessionId}`);
  }

  async markMfaVerified(sessionId: string): Promise<void> {
    await this.db.global((tx) => tx.update(sessions).set({ mfaVerified: true }).where(eq(sessions.id, sessionId)));
    await this.redis.client.del(`session:${sessionId}`);
  }

  /** Update last-seen at most every few minutes per session. */
  async touch(sessionId: string): Promise<void> {
    const fresh = await this.redis.client.set(`session-touch:${sessionId}`, "1", "EX", TOUCH_INTERVAL_SECONDS, "NX");
    if (fresh !== "OK") return;
    await this.db.global((tx) => tx.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, sessionId)));
  }

  async listActive(userId: string, currentSessionId: string): Promise<SessionItem[]> {
    const rows = await this.db.global((tx) =>
      tx
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`)))
        .orderBy(desc(sessions.lastSeenAt)),
    );
    return rows.map((s) => ({
      id: s.id,
      current: s.id === currentSessionId,
      deviceLabel: s.deviceLabel,
      userAgent: s.userAgent,
      ip: s.ip,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
    }));
  }

  async findOwned(userId: string, sessionId: string): Promise<{ id: string } | null> {
    const rows = await this.db.global((tx) =>
      tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt))),
    );
    return rows[0] ?? null;
  }

  private async issueRefreshToken(tx: Transaction, sessionId: string, parentId: string | null, sessionExpiresAt: Date) {
    const raw = randomToken(32);
    const expiresAt = new Date(Math.min(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000, sessionExpiresAt.getTime()));
    await tx.insert(refreshTokens).values({ id: uuidv7(), sessionId, tokenHash: sha256Hex(raw), parentId, expiresAt });
    return raw;
  }
}

function toState(s: typeof sessions.$inferSelect): SessionState {
  return {
    id: s.id,
    userId: s.userId,
    tenantId: s.tenantId,
    membershipId: s.membershipId,
    mfaVerified: s.mfaVerified,
    clientType: s.clientType === "mobile" ? "mobile" : "web",
    expiresAt: s.expiresAt.toISOString(),
    revoked: s.revokedAt !== null,
  };
}

/** A short human label for the sessions list, e.g. "Chrome on Windows". */
export function deviceLabelFrom(userAgent: string | null, clientType: "web" | "mobile"): string {
  if (!userAgent) return clientType === "mobile" ? "Mobile app" : "Web browser";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Chrome\//.test(userAgent)
      ? "Chrome"
      : /Firefox\//.test(userAgent)
        ? "Firefox"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : clientType === "mobile"
            ? "VMS app"
            : "Browser";
  const os = /Windows/.test(userAgent)
    ? "Windows"
    : /Android/.test(userAgent)
      ? "Android"
      : /iPhone|iPad|iOS/.test(userAgent)
        ? "iOS"
        : /Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : "unknown OS";
  return `${browser} on ${os}`;
}
