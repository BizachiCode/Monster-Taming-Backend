import { env } from "../../config/env.js";
import { logger } from "../../shared/logging/logger.js";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  kind: string;
}

/** Delivers account emails. Swap it with setMailer() (SES, SendGrid, SMTP...) or use MAIL_TRANSPORT. */
export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Every mail sent in tests (NODE_ENV=test), newest last. */
export const testOutbox: Mail[] = [];

class ConsoleMailer implements Mailer {
  async send(mail: Mail) {
    if (env.NODE_ENV === "test") {
      testOutbox.push(mail);
      return;
    }
    logger.info(`[mail] to=${mail.to} subject="${mail.subject}"\n${mail.text}`);
  }
}

/**
 * POSTs { from, to, subject, text, kind } as JSON to MAIL_WEBHOOK_URL, with
 * "Authorization: Bearer MAIL_WEBHOOK_SECRET". Point it at a small relay or a
 * provider that accepts JSON (most transactional email APIs do).
 */
class WebhookMailer implements Mailer {
  async send(mail: Mail) {
    const res = await fetch(env.MAIL_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(env.MAIL_WEBHOOK_SECRET ? { authorization: `Bearer ${env.MAIL_WEBHOOK_SECRET}` } : {}),
      },
      body: JSON.stringify({ from: env.MAIL_FROM, ...mail }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`mail webhook answered ${res.status}`);
  }
}

class NoMailer implements Mailer {
  async send() {}
}

let mailer: Mailer =
  env.MAIL_TRANSPORT === "webhook"
    ? new WebhookMailer()
    : env.MAIL_TRANSPORT === "none"
      ? new NoMailer()
      : new ConsoleMailer();

export function setMailer(transport: Mailer) {
  mailer = transport;
}

/** Never throws: a mail provider outage must not break the request (the user can ask again). */
export async function sendMail(mail: Mail) {
  try {
    await mailer.send(mail);
  } catch (error) {
    logger.error(`mail "${mail.kind}" to ${mail.to} failed`, error);
  }
}
