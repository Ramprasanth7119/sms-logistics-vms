import "server-only";
import { randomUUID } from "node:crypto";
import { env } from "../../core/env";
import { sendStrict } from "./mail";

// Port of apps/api/src/modules/alerts/providers.ts.

export interface OutboundMessage {
  /** Chat id, phone number (E.164) or email address. */
  address: string;
  title: string;
  body: string;
  severity: string;
  /** Deep link to the alert in the web app. */
  link: string | null;
}

export interface ChannelConfig {
  config: Record<string, unknown>;
  /** Decrypted bot / access token. */
  secret: string | null;
}

export interface SendResult {
  provider: string;
  messageId: string | null;
}

/** A failure the provider will not accept on retry (bad token, unknown chat): fail at once. */
export class PermanentDeliveryError extends Error {}

/** A notification provider (specification 10: "use notification provider adapters"). */
export interface NotificationProvider {
  send(message: OutboundMessage, channel: ChannelConfig): Promise<SendResult>;
}

const SEVERITY_MARK: Record<string, string> = { info: "ℹ️", warning: "⚠️", serious: "🟠", critical: "🔴" };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

/** Rate limits and server errors are retried; other client errors mean the set-up is wrong. */
function failure(provider: string, status: number, detail: string): Error {
  const message = `${provider} returned ${status}: ${detail}`.slice(0, 500);
  return status >= 400 && status < 500 && status !== 429 && status !== 408 ? new PermanentDeliveryError(message) : new Error(message);
}

export class EmailProvider implements NotificationProvider {
  async send(m: OutboundMessage): Promise<SendResult> {
    const text = `${m.title}\n\n${m.body}${m.link ? `\n\nOpen in VMS: ${m.link}` : ""}\n`;
    const html = `<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;color:#0f172a;line-height:1.5">
<p style="font-size:16px;font-weight:600">${SEVERITY_MARK[m.severity] ?? ""} ${escapeHtml(m.title)}</p>
<p>${escapeHtml(m.body).replace(/\n/g, "<br>")}</p>
${m.link ? `<p><a href="${escapeHtml(m.link)}" style="display:inline-block;background:#1e3a8a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Open alert</a></p>` : ""}
<p style="color:#64748b;font-size:13px">You receive this because of the alert settings of your organization in VMS.</p></body></html>`;
    const { messageId } = await sendStrict({ to: m.address, subject: `[${m.severity.toUpperCase()}] ${m.title}`, text, html });
    return { provider: "smtp", messageId };
  }
}

/** Telegram Bot API: the bot must be a member of the group (address = chat id). */
export class TelegramProvider implements NotificationProvider {
  async send(m: OutboundMessage, c: ChannelConfig): Promise<SendResult> {
    if (!c.secret) throw new PermanentDeliveryError("Telegram bot token missing");
    const text = `${SEVERITY_MARK[m.severity] ?? ""} <b>${escapeHtml(m.title)}</b>\n${escapeHtml(m.body)}${m.link ? `\n<a href="${escapeHtml(m.link)}">Open in VMS</a>` : ""}`;
    const { status, json } = await postJson(`${env().TELEGRAM_API_URL}/bot${c.secret}/sendMessage`, { chat_id: m.address, text, parse_mode: "HTML", disable_web_page_preview: true });
    if (status !== 200 || json.ok !== true) throw failure("Telegram", status, String(json.description ?? "error"));
    const id = (json.result as { message_id?: number } | undefined)?.message_id;
    return { provider: "telegram", messageId: id != null ? `${m.address}:${id}` : null };
  }
}

/**
 * WhatsApp Business: the Meta Cloud API (an approved template for business-initiated messages,
 * with the title and details as its two body parameters), or a mock provider for demos.
 * Delivery and read receipts arrive on the status webhook.
 */
export class WhatsAppProvider implements NotificationProvider {
  async send(m: OutboundMessage, c: ChannelConfig): Promise<SendResult> {
    const cfg = c.config as { provider?: string; phoneNumberId?: string; templateName?: string; language?: string };
    const to = m.address.replace(/[^\d]/g, "");
    if (cfg.provider === "mock") return { provider: "whatsapp", messageId: `mock.${randomUUID()}` };
    if (!c.secret || !cfg.phoneNumberId) throw new PermanentDeliveryError("WhatsApp phone number id or access token missing");
    const payload = cfg.templateName
      ? {
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: cfg.templateName,
            language: { code: cfg.language || "en" },
            components: [{ type: "body", parameters: [{ type: "text", text: m.title.slice(0, 200) }, { type: "text", text: m.body.slice(0, 900) }] }],
          },
        }
      : { messaging_product: "whatsapp", to, type: "text", text: { preview_url: false, body: `${m.title}\n${m.body}${m.link ? `\n${m.link}` : ""}`.slice(0, 4000) } };
    const { status, json } = await postJson(`${env().WHATSAPP_API_URL}/${cfg.phoneNumberId}/messages`, payload, { authorization: `Bearer ${c.secret}` });
    if (status !== 200) throw failure("WhatsApp", status, String((json.error as { message?: string } | undefined)?.message ?? "error"));
    const id = (json.messages as { id?: string }[] | undefined)?.[0]?.id ?? null;
    return { provider: "whatsapp", messageId: id };
  }
}

export const emailProvider = new EmailProvider();
export const telegramProvider = new TelegramProvider();
export const whatsAppProvider = new WhatsAppProvider();

/** The external channel providers, by channel. */
export const providers: Record<"email" | "telegram" | "whatsapp", NotificationProvider> = { email: emailProvider, telegram: telegramProvider, whatsapp: whatsAppProvider };
