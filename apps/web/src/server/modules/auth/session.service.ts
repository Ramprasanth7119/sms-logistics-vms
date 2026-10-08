import "server-only";
import type { SessionItem } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Document } from "mongodb";
import { randomToken, sha256Hex } from "@/server/core/crypto";
import { sys, tx } from "@/server/core/mongo";
import { TtlCache } from "./cache";

// Port of apps/api/src/modules/auth/session.service.ts.

export const REFRESH_TOKEN_TTL_SECONDS = 14 * 24 * 3600;
export const SESSION_ABSOLUTE_TTL_SECONDS = 30 * 24 * 3600;
/** How long a just-consumed refresh token may be retried (lost response) before reuse counts as theft. */
export const REFRESH_REUSE_GRACE_SECONDS = 30;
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

/** "Touched recently" markers (the old Redis SET NX EX). Losing them only causes an extra write. */
const touched = new TtlCache<true>("session-touch", TOUCH_INTERVAL_SECONDS * 1000);

/**
 * Device sessions with rotating refresh tokens.
 * - Each refresh consumes the presented token and issues a new one in the same family.
 * - Presenting an already-used token means it was stolen or replayed: the whole session is revoked —
 *   except a quick retry (within the grace period, successor never used), which is a lost response.
 *
 * Session state is read from MongoDB on every request (the old 60 s Redis cache is not kept): a
 * per-process cache could not be invalidated on other server instances, and revocation must be immediate.
 */
export class SessionService {
  /** Runs inside the caller's transaction (old `create(tx, input)`). */
  async create(input: CreateSessionInput): Promise<{ session: SessionState; refreshToken: string }> {
    const id = uuidv7();
    const expiresAt = new Date(Date.now() + SESSION_ABSOLUTE_TTL_SECONDS * 1000);
    await sys("sessions").insertOne({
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
    const refreshToken = await this.issueRefreshToken(id, null, expiresAt);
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

  /**
   * Consume a refresh token and issue its successor. Two concurrent rotations of one token both
   * write the token document; MongoDB aborts one transaction and retries it, which then sees the
   * token as used (the old SELECT … FOR UPDATE).
   */
  async rotate(rawToken: string): Promise<RotateResult> {
    const tokenHash = sha256Hex(rawToken);
    return tx(async () => {
      const token = await sys("refresh_tokens").findOne({ tokenHash });
      if (!token) return { status: "invalid" } as const;
      const session = await sys("sessions").findOne({ _id: token.sessionId as string });
      if (!session) return { status: "invalid" } as const;
      const now = new Date();

      if (session.revokedAt || (session.expiresAt as Date) <= now || (token.expiresAt as Date) <= now) {
        return { status: "invalid" } as const;
      }
      if (token.revokedAt) {
        return { status: "reused", sessionId: session._id, userId: session.userId as string } as const;
      }
      if (token.usedAt) {
        // A client that lost the response (page navigated away, connection dropped) retries with the
        // token it still holds. Tolerate that briefly — but only while the successor is unused;
        // otherwise someone else is holding a copy of the token, which is treated as theft.
        const successor = await sys("refresh_tokens").findOne({ parentId: token._id }, { sort: { _id: 1 } });
        const withinGrace = now.getTime() - (token.usedAt as Date).getTime() <= REFRESH_REUSE_GRACE_SECONDS * 1000;
        if (!withinGrace || !successor || successor.usedAt || successor.revokedAt) {
          return { status: "reused", sessionId: session._id, userId: session.userId as string } as const;
        }
        await sys("refresh_tokens").updateOne({ _id: successor._id }, { $set: { revokedAt: now } });
        const refreshToken = await this.issueRefreshToken(session._id, token._id, session.expiresAt as Date);
        await sys("sessions").updateOne({ _id: session._id }, { $set: { lastSeenAt: now } });
        return { status: "ok", session: toState(session), refreshToken } as const;
      }

      await sys("refresh_tokens").updateOne({ _id: token._id }, { $set: { usedAt: now } });
      const refreshToken = await this.issueRefreshToken(session._id, token._id, session.expiresAt as Date);
      await sys("sessions").updateOne({ _id: session._id }, { $set: { lastSeenAt: now } });
      return { status: "ok", session: toState(session), refreshToken } as const;
    });
  }

  async getState(sessionId: string): Promise<SessionState | null> {
    const row = await sys("sessions").findOne({ _id: sessionId });
    return row ? toState(row) : null;
  }

  /** Joins the caller's transaction when there is one (old optional `tx` argument). */
  async revoke(sessionId: string, reason: string): Promise<void> {
    await tx(async () => {
      await sys("sessions").updateOne({ _id: sessionId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: reason } });
      await sys("refresh_tokens").updateMany({ sessionId, revokedAt: null }, { $set: { revokedAt: new Date() } });
    });
  }

  /** Revoke every session of a user, optionally keeping one (e.g. after a password change). */
  async revokeAllForUser(userId: string, reason: string, exceptSessionId?: string): Promise<number> {
    return tx(async () => {
      const active = await sys("sessions")
        .find({ userId, revokedAt: null, ...(exceptSessionId ? { _id: { $ne: exceptSessionId } } : {}) }, { projection: { _id: 1 } })
        .toArray();
      for (const s of active) await this.revoke(s._id, reason);
      return active.length;
    });
  }

  async switchTenant(sessionId: string, tenantId: string | null, membershipId: string | null): Promise<void> {
    await sys("sessions").updateOne({ _id: sessionId }, { $set: { tenantId, membershipId } });
  }

  async markMfaVerified(sessionId: string): Promise<void> {
    await sys("sessions").updateOne({ _id: sessionId }, { $set: { mfaVerified: true } });
  }

  /** Update last-seen at most every few minutes per session. */
  async touch(sessionId: string): Promise<void> {
    if (!touched.setIfAbsent(sessionId, true)) return;
    await sys("sessions").updateOne({ _id: sessionId }, { $set: { lastSeenAt: new Date() } });
  }

  async listActive(userId: string, currentSessionId: string): Promise<SessionItem[]> {
    const rows = await sys("sessions")
      .find({ userId, revokedAt: null, expiresAt: { $gt: new Date() } }, { sort: { lastSeenAt: -1 } })
      .toArray();
    return rows.map((s) => ({
      id: s._id,
      current: s._id === currentSessionId,
      deviceLabel: (s.deviceLabel as string | null) ?? null,
      userAgent: (s.userAgent as string | null) ?? null,
      ip: (s.ip as string | null) ?? null,
      createdAt: (s.createdAt as Date).toISOString(),
      lastSeenAt: (s.lastSeenAt as Date).toISOString(),
      expiresAt: (s.expiresAt as Date).toISOString(),
    }));
  }

  async findOwned(userId: string, sessionId: string): Promise<{ id: string } | null> {
    const row = await sys("sessions").findOne({ _id: sessionId, userId, revokedAt: null }, { projection: { _id: 1 } });
    return row ? { id: row._id } : null;
  }

  private async issueRefreshToken(sessionId: string, parentId: string | null, sessionExpiresAt: Date) {
    const raw = randomToken(32);
    const expiresAt = new Date(Math.min(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000, sessionExpiresAt.getTime()));
    await sys("refresh_tokens").insertOne({ id: uuidv7(), sessionId, tokenHash: sha256Hex(raw), parentId, expiresAt });
    return raw;
  }
}

function toState(s: Document): SessionState {
  return {
    id: String(s._id),
    userId: s.userId as string,
    tenantId: (s.tenantId as string | null) ?? null,
    membershipId: (s.membershipId as string | null) ?? null,
    mfaVerified: !!s.mfaVerified,
    clientType: s.clientType === "mobile" ? "mobile" : "web",
    expiresAt: (s.expiresAt as Date).toISOString(),
    revoked: s.revokedAt != null,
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

export const sessionService = new SessionService();
