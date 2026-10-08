import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../../core/env";
import * as mailInfra from "../../infra/mail";

/**
 * Adapter over server/infra/mail.ts (port of MailService). Alert e-mails need the strict variant
 * that reports failures (the dispatcher retries); the plain send() swallows them on purpose.
 * Falls back to a direct nodemailer transport with the same settings (SMTP_URL, MAIL_FROM;
 * SMTP_URL=memory keeps messages in memory) if the infra module exposes no strict sender.
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

type StrictSender = (m: MailMessage) => Promise<{ messageId?: string | null } | void>;

function infraSender(): StrictSender | null {
  const m = mailInfra as unknown as Record<string, unknown>;
  for (const holder of [m.mailService, m.mail, m.mailer, m.default, m]) {
    if (!holder || (typeof holder !== "object" && typeof holder !== "function")) continue;
    const h = holder as Record<string, unknown>;
    for (const name of ["sendStrict", "sendMailStrict"]) {
      if (typeof h[name] === "function") return (msg) => (h[name] as StrictSender).call(holder, msg);
    }
  }
  return null;
}

const g = globalThis as unknown as { _vmsAlertMail?: { transport: Transporter; memory: boolean; sent: MailMessage[] } };

function fallback() {
  if (!g._vmsAlertMail) {
    const memory = env().SMTP_URL === "memory";
    g._vmsAlertMail = { memory, sent: [], transport: memory ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport(env().SMTP_URL) };
  }
  return g._vmsAlertMail;
}

/** Send and report failure to the caller (alert notifications track delivery and retry). */
export async function sendStrict(message: MailMessage): Promise<{ messageId: string | null }> {
  const infra = infraSender();
  if (infra) {
    const res = await infra(message);
    return { messageId: (res && typeof res === "object" ? res.messageId : null) ?? null };
  }
  const f = fallback();
  if (f.memory) {
    f.sent.push(message);
    return { messageId: null };
  }
  const info = (await f.transport.sendMail({ from: env().MAIL_FROM, ...message })) as { messageId?: string };
  return { messageId: info.messageId ?? null };
}
