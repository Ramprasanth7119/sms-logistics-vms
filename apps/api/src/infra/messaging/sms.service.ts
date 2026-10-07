import { Inject, Injectable, Logger } from "@nestjs/common";
import { ENV, type Env } from "../../config/env";

export interface SmsMessage {
  to: string;
  text: string;
}

/**
 * SMS delivery behind a provider adapter. Only the development "log" provider exists until a
 * production SMS provider (and its DLT-registered templates for India) is chosen.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  /** Messages sent through the log provider (development and tests). */
  readonly sent: SmsMessage[] = [];

  constructor(@Inject(ENV) private readonly env: Env) {}

  async send(message: SmsMessage): Promise<void> {
    switch (this.env.SMS_PROVIDER) {
      case "log":
        this.sent.push(message);
        if (this.sent.length > 100) this.sent.shift();
        if (this.env.NODE_ENV === "development") this.logger.warn(`[dev SMS] to ${message.to}: ${message.text}`);
        return;
    }
  }
}
