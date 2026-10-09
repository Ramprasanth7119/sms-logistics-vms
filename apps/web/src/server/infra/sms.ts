import "server-only";
import { env } from "../core/env";

// Port of apps/api/src/infra/messaging/sms.service.ts.

export interface SmsMessage {
  to: string;
  text: string;
}

/**
 * SMS delivery behind a provider adapter. Only the development "log" provider exists until a
 * production SMS provider (and its DLT-registered templates for India) is chosen; "none" (the
 * production default) sends nothing and text-message sign-in is switched off.
 */
export class SmsService {
  /** Messages sent through the log provider (development and tests). */
  readonly sent: SmsMessage[] = [];

  /** False when no provider is set up (production until one is chosen). */
  get available(): boolean {
    return env().SMS_PROVIDER !== "none";
  }

  async send(message: SmsMessage): Promise<void> {
    const e = env();
    switch (e.SMS_PROVIDER) {
      case "none":
        return;
      case "log":
        this.sent.push(message);
        if (this.sent.length > 100) this.sent.shift();
        if (e.NODE_ENV === "development") console.warn(`[dev SMS] to ${message.to}: ${message.text}`);
        return;
    }
  }
}

const g = globalThis as unknown as { _vmsSms?: SmsService };
export const smsService: SmsService = (g._vmsSms ??= new SmsService());
