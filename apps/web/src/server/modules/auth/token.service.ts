import "server-only";
import { uuidv7 } from "@vms/domain";
import { type CryptoKey, importPKCS8, importSPKI, jwtVerify, SignJWT } from "jose";
import { env } from "@/server/core/env";
import { Errors } from "@/server/core/errors";

// Port of apps/api/src/modules/auth/token.service.ts.

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const MFA_TOKEN_TTL_SECONDS = 5 * 60;
const ALG = "EdDSA";

export interface AccessClaims {
  sub: string;
  sid: string;
  tid: string | null;
  mid: string | null;
}

export interface MfaClaims {
  sub: string;
  jti: string;
  clientType: "web" | "mobile";
}

/** Signs and verifies JWTs (EdDSA / Ed25519). Access tokens are short-lived and bound to a session. */
export class TokenService {
  private keys: Promise<{ privateKey: CryptoKey; publicKey: CryptoKey }> | null = null;

  /** Imported once per process (was onModuleInit). */
  private loadKeys() {
    this.keys ??= (async () => ({
      privateKey: await importPKCS8(env().JWT_PRIVATE_KEY, ALG),
      publicKey: await importSPKI(env().JWT_PUBLIC_KEY, ALG),
    }))().catch((err) => {
      this.keys = null;
      throw err;
    });
    return this.keys;
  }

  async signAccess(claims: AccessClaims): Promise<{ token: string; expiresAt: Date }> {
    const { privateKey } = await this.loadKeys();
    const e = env();
    const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000);
    const token = await new SignJWT({ sid: claims.sid, tid: claims.tid, mid: claims.mid, typ: "access" })
      .setProtectedHeader({ alg: ALG, typ: "JWT" })
      .setSubject(claims.sub)
      .setIssuer(e.JWT_ISSUER)
      .setAudience(e.JWT_AUDIENCE)
      .setJti(uuidv7())
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(privateKey);
    return { token, expiresAt };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    const { publicKey } = await this.loadKeys();
    const e = env();
    try {
      const { payload } = await jwtVerify(token, publicKey, {
        issuer: e.JWT_ISSUER,
        audience: e.JWT_AUDIENCE,
        algorithms: [ALG],
      });
      if (payload.typ !== "access" || typeof payload.sub !== "string" || typeof payload.sid !== "string") {
        throw new Error("wrong token type");
      }
      return {
        sub: payload.sub,
        sid: payload.sid,
        tid: typeof payload.tid === "string" ? payload.tid : null,
        mid: typeof payload.mid === "string" ? payload.mid : null,
      };
    } catch {
      throw Errors.unauthenticated("Your session token is invalid or has expired.");
    }
  }

  async signMfa(userId: string, clientType: "web" | "mobile"): Promise<{ token: string; jti: string }> {
    const { privateKey } = await this.loadKeys();
    const e = env();
    const jti = uuidv7();
    const token = await new SignJWT({ typ: "mfa", clientType })
      .setProtectedHeader({ alg: ALG, typ: "JWT" })
      .setSubject(userId)
      .setIssuer(e.JWT_ISSUER)
      .setAudience(`${e.JWT_AUDIENCE}:mfa`)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime(`${MFA_TOKEN_TTL_SECONDS}s`)
      .sign(privateKey);
    return { token, jti };
  }

  async verifyMfa(token: string): Promise<MfaClaims> {
    const { publicKey } = await this.loadKeys();
    const e = env();
    try {
      const { payload } = await jwtVerify(token, publicKey, {
        issuer: e.JWT_ISSUER,
        audience: `${e.JWT_AUDIENCE}:mfa`,
        algorithms: [ALG],
      });
      if (payload.typ !== "mfa" || typeof payload.sub !== "string" || typeof payload.jti !== "string") {
        throw new Error("wrong token type");
      }
      return { sub: payload.sub, jti: payload.jti, clientType: payload.clientType === "mobile" ? "mobile" : "web" };
    } catch {
      throw Errors.mfaInvalid();
    }
  }
}

export const tokenService = new TokenService();
