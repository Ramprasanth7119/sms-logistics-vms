import { Inject, Injectable, Logger } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";
import { ENV, type Env } from "../../config/env";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Transactional email. SMTP_URL=memory keeps messages in memory (tests); any smtp:// URL sends
 * through that server (Mailpit locally, the transactional provider's SMTP endpoint in production).
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: Transporter;
  private readonly memory: boolean;
  /** Messages captured when SMTP_URL=memory. */
  readonly sent: MailMessage[] = [];

  constructor(@Inject(ENV) private readonly env: Env) {
    this.memory = env.SMTP_URL === "memory";
    this.transport = this.memory ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport(env.SMTP_URL);
  }

  /** Send and report failure to the caller (alert notifications track delivery and retry). */
  async sendStrict(message: MailMessage): Promise<{ messageId: string | null }> {
    if (this.memory) {
      this.sent.push(message);
      return { messageId: null };
    }
    const info = (await this.transport.sendMail({ from: this.env.MAIL_FROM, ...message })) as { messageId?: string };
    return { messageId: info.messageId ?? null };
  }

  async send(message: MailMessage): Promise<void> {
    if (this.memory) {
      this.sent.push(message);
      return;
    }
    try {
      await this.transport.sendMail({ from: this.env.MAIL_FROM, ...message });
    } catch (err) {
      // Delivery failures must not leak to the caller (e.g. reveal whether an account exists).
      this.logger.error({ err, to: maskEmail(message.to) }, "Email delivery failed");
    }
  }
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
