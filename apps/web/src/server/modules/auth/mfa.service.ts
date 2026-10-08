import "server-only";
import { randomBytes } from "node:crypto";
import { uuidv7 } from "@vms/domain";
import { generateSecret, generateURI, verify } from "otplib";
import { decryptSecret, encryptSecret, sha256Hex } from "@/server/core/crypto";
import { env } from "@/server/core/env";
import { Errors } from "@/server/core/errors";
import { sys } from "@/server/core/mongo";

// Port of apps/api/src/modules/auth/mfa.service.ts. Methods run in the caller's transaction (tx arg dropped).

const ISSUER = "SMS Logistics VMS";
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** TOTP (authenticator app) two-factor authentication with single-use recovery codes. */
export class MfaService {
  async startSetup(userId: string, label: string): Promise<{ secret: string; otpauthUrl: string }> {
    const existing = await sys("mfa_totp").findOne({ _id: userId });
    if (existing?.confirmedAt) throw Errors.conflict("Two-factor authentication is already enabled.");

    const secret = generateSecret();
    const secretEncrypted = encryptSecret(secret, env().DATA_ENCRYPTION_KEY);
    await sys("mfa_totp").updateOne(
      { _id: userId },
      { $set: { secretEncrypted, createdAt: new Date(), lastUsedStep: null }, $setOnInsert: { userId } },
      { upsert: true },
    );
    return { secret, otpauthUrl: generateURI({ issuer: ISSUER, label, secret }) };
  }

  /** Confirm enrollment with a first code; returns plaintext recovery codes (shown once). */
  async confirmSetup(userId: string, code: string): Promise<string[]> {
    const row = await sys("mfa_totp").findOne({ _id: userId });
    if (!row) throw Errors.conflict("Start two-factor setup first.");
    if (row.confirmedAt) throw Errors.conflict("Two-factor authentication is already enabled.");
    const step = await this.verifyTotp(row.secretEncrypted as string, code, (row.lastUsedStep as number | null) ?? null);
    if (step === null) throw Errors.mfaInvalid();

    await sys("mfa_totp").updateOne({ _id: userId }, { $set: { confirmedAt: new Date(), lastUsedStep: step } });
    await sys("users").updateOne({ _id: userId }, { $set: { mfaEnabled: true } });
    return this.replaceRecoveryCodes(userId);
  }

  /** Verify a TOTP or recovery code during sign-in. Codes cannot be replayed. */
  async verifyCode(userId: string, code: string): Promise<boolean> {
    const normalized = code.trim().toLowerCase();
    if (/^\d{6}$/.test(normalized)) {
      const row = await sys("mfa_totp").findOne({ _id: userId });
      if (!row?.confirmedAt) return false;
      const lastUsedStep = (row.lastUsedStep as number | null) ?? null;
      const step = await this.verifyTotp(row.secretEncrypted as string, normalized, lastUsedStep);
      if (step === null) return false;
      // Conditional on the step we read (the old row lock): a concurrent use of the same code loses.
      const res = await sys("mfa_totp").updateOne({ _id: userId, lastUsedStep }, { $set: { lastUsedStep: step } });
      return res.matchedCount > 0;
    }
    const used = await sys("mfa_recovery_codes").updateOne(
      { userId, codeHash: sha256Hex(normalized), usedAt: null },
      { $set: { usedAt: new Date() } },
    );
    return used.matchedCount > 0;
  }

  async disable(userId: string): Promise<void> {
    await sys("mfa_totp").deleteMany({ _id: userId });
    await sys("mfa_recovery_codes").deleteMany({ userId });
    await sys("users").updateOne({ _id: userId }, { $set: { mfaEnabled: false } });
  }

  private async replaceRecoveryCodes(userId: string): Promise<string[]> {
    await sys("mfa_recovery_codes").deleteMany({ userId });
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const bytes = randomBytes(10);
      const chars = Array.from(bytes, (b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join("");
      return `${chars.slice(0, 5)}-${chars.slice(5, 10)}`;
    });
    await sys("mfa_recovery_codes").insertMany(codes.map((c) => ({ id: uuidv7(), userId, codeHash: sha256Hex(c) })));
    return codes;
  }

  /** Returns the matched time step, or null. Allows ±1 step of clock drift and rejects replays. */
  private async verifyTotp(secretEncrypted: string, code: string, lastUsedStep: number | null): Promise<number | null> {
    const secret = decryptSecret(secretEncrypted, env().DATA_ENCRYPTION_KEY);
    const result = await verify({
      secret,
      token: code,
      epochTolerance: 30,
      ...(lastUsedStep !== null ? { afterTimeStep: lastUsedStep } : {}),
    });
    return result.valid && "timeStep" in result ? result.timeStep : null;
  }
}

export const mfaService = new MfaService();
