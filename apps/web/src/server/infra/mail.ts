import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../core/env";

// Port of apps/api/src/infra/messaging/mail.service.ts.

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Errors that mean "no SMTP server there" rather than "the server refused the message". */
const UNREACHABLE = new Set(["ECONNREFUSED", "ECONNECTION", "ESOCKET", "ETIMEDOUT", "ENOTFOUND", "EDNS", "EAI_AGAIN", "ECONNRESET"]);

function isUnreachable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return !!e && (UNREACHABLE.has(e.code ?? "") || UNREACHABLE.has(e.cause?.code ?? ""));
}

/**
 * Transactional email. SMTP_URL=memory keeps messages in memory (tests); any smtp:// URL sends
 * through that server (Mailpit locally, the transactional provider's SMTP endpoint in production).
 * In development, when the SMTP server cannot be reached, the message is printed to the server
 * console instead (so sign-in links still work without a mail catcher).
 */
export class MailService {
  private transportInstance: Transporter | null = null;
  /** Messages captured when SMTP_URL=memory. */
  readonly sent: MailMessage[] = [];

  private get memory(): boolean {
    return env().SMTP_URL === "memory";
  }

  private get transport(): Transporter {
    this.transportInstance ??= this.memory ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport(env().SMTP_URL);
    return this.transportInstance;
  }

  /** Send and report failure to the caller (alert notifications track delivery and retry). */
  async sendStrict(message: MailMessage): Promise<{ messageId: string | null }> {
    if (this.memory) {
      this.sent.push(message);
      return { messageId: null };
    }
    try {
      const info = (await this.transport.sendMail({ from: env().MAIL_FROM, ...message })) as { messageId?: string };
      return { messageId: info.messageId ?? null };
    } catch (err) {
      if (env().NODE_ENV === "development" && isUnreachable(err)) {
        logMail(message);
        return { messageId: null };
      }
      throw err;
    }
  }

  async send(message: MailMessage): Promise<void> {
    if (this.memory) {
      this.sent.push(message);
      return;
    }
    try {
      await this.transport.sendMail({ from: env().MAIL_FROM, ...message });
    } catch (err) {
      if (env().NODE_ENV === "development" && isUnreachable(err)) {
        logMail(message);
        return;
      }
      // Delivery failures must not leak to the caller (e.g. reveal whether an account exists).
      console.error("Email delivery failed", { to: maskEmail(message.to), error: err instanceof Error ? err.message : String(err) });
    }
  }
}

function logMail(message: MailMessage): void {
  console.warn(`[dev mail] SMTP unreachable (${env().SMTP_URL}); message not sent:\nTo: ${message.to}\nSubject: ${message.subject}\n\n${message.text}`);
}

export function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 2)}***@${domain}`;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function actionEmail(params: { greeting: string; body: string; actionLabel: string; actionUrl: string; footer: string }) {
  const text = `${params.greeting}\n\n${params.body}\n\n${params.actionLabel}: ${params.actionUrl}\n\n${params.footer}\n`;
  const html = `<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;color:#0f172a;line-height:1.5">
<p>${escapeHtml(params.greeting)}</p><p>${escapeHtml(params.body)}</p>
<p><a href="${escapeHtml(params.actionUrl)}" style="display:inline-block;background:#1e3a8a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${escapeHtml(params.actionLabel)}</a></p>
<p style="color:#64748b;font-size:13px">${escapeHtml(params.footer)}</p></body></html>`;
  return { text, html };
}

const g = globalThis as unknown as { _vmsMail?: MailService };
/** One instance per process (shared by every route bundle, so `sent` is complete in tests). */
export const mailService: MailService = (g._vmsMail ??= new MailService());
