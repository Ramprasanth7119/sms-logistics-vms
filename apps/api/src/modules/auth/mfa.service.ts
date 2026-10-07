import { randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { mfaRecoveryCodes, mfaTotp, type Transaction, users } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, eq, isNull } from "drizzle-orm";
import { generateSecret, generateURI, verify } from "otplib";
import { decryptSecret, encryptSecret, sha256Hex } from "../../common/crypto";
import { Errors } from "../../common/errors";
import { ENV, type Env } from "../../config/env";

const ISSUER = "VMS";
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** TOTP (authenticator app) two-factor authentication with single-use recovery codes. */
@Injectable()
export class MfaService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  async startSetup(tx: Transaction, userId: string, label: string): Promise<{ secret: string; otpauthUrl: string }> {
    const existing = (await tx.select().from(mfaTotp).where(eq(mfaTotp.userId, userId)))[0];
    if (existing?.confirmedAt) throw Errors.conflict("Two-factor authentication is already enabled.");

    const secret = generateSecret();
    const secretEncrypted = encryptSecret(secret, this.env.DATA_ENCRYPTION_KEY);
    await tx
      .insert(mfaTotp)
      .values({ userId, secretEncrypted })
      .onConflictDoUpdate({ target: mfaTotp.userId, set: { secretEncrypted, createdAt: new Date(), lastUsedStep: null } });
    return { secret, otpauthUrl: generateURI({ issuer: ISSUER, label, secret }) };
  }

  /** Confirm enrollment with a first code; returns plaintext recovery codes (shown once). */
  async confirmSetup(tx: Transaction, userId: string, code: string): Promise<string[]> {
    const row = (await tx.select().from(mfaTotp).where(eq(mfaTotp.userId, userId)))[0];
    if (!row) throw Errors.conflict("Start two-factor setup first.");
    if (row.confirmedAt) throw Errors.conflict("Two-factor authentication is already enabled.");
    const step = await this.verifyTotp(row.secretEncrypted, code, row.lastUsedStep);
    if (step === null) throw Errors.mfaInvalid();

    await tx.update(mfaTotp).set({ confirmedAt: new Date(), lastUsedStep: step }).where(eq(mfaTotp.userId, userId));
    await tx.update(users).set({ mfaEnabled: true }).where(eq(users.id, userId));
    return this.replaceRecoveryCodes(tx, userId);
  }

  /** Verify a TOTP or recovery code during sign-in. Codes cannot be replayed. */
  async verifyCode(tx: Transaction, userId: string, code: string): Promise<boolean> {
    const normalized = code.trim().toLowerCase();
    if (/^\d{6}$/.test(normalized)) {
      const row = (await tx.select().from(mfaTotp).where(eq(mfaTotp.userId, userId)).for("update"))[0];
      if (!row?.confirmedAt) return false;
      const step = await this.verifyTotp(row.secretEncrypted, normalized, row.lastUsedStep);
      if (step === null) return false;
      await tx.update(mfaTotp).set({ lastUsedStep: step }).where(eq(mfaTotp.userId, userId));
      return true;
    }
    const used = await tx
      .update(mfaRecoveryCodes)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(mfaRecoveryCodes.userId, userId),
          eq(mfaRecoveryCodes.codeHash, sha256Hex(normalized)),
          isNull(mfaRecoveryCodes.usedAt),
        ),
      )
      .returning({ id: mfaRecoveryCodes.id });
    return used.length > 0;
  }

  async disable(tx: Transaction, userId: string): Promise<void> {
    await tx.delete(mfaTotp).where(eq(mfaTotp.userId, userId));
    await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, userId));
    await tx.update(users).set({ mfaEnabled: false }).where(eq(users.id, userId));
  }

  private async replaceRecoveryCodes(tx: Transaction, userId: string): Promise<string[]> {
    await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, userId));
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const bytes = randomBytes(10);
      const chars = Array.from(bytes, (b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join("");
      return `${chars.slice(0, 5)}-${chars.slice(5, 10)}`;
    });
    await tx
      .insert(mfaRecoveryCodes)
      .values(codes.map((c) => ({ id: uuidv7(), userId, codeHash: sha256Hex(c) })));
    return codes;
  }

  /** Returns the matched time step, or null. Allows ±1 step of clock drift and rejects replays. */
  private async verifyTotp(secretEncrypted: string, code: string, lastUsedStep: number | null): Promise<number | null> {
    const secret = decryptSecret(secretEncrypted, this.env.DATA_ENCRYPTION_KEY);
    const result = await verify({
      secret,
      token: code,
      epochTolerance: 30,
      ...(lastUsedStep !== null ? { afterTimeStep: lastUsedStep } : {}),
    });
    return result.valid && "timeStep" in result ? result.timeStep : null;
  }
}
