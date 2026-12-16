import { gameData } from "../../config/catalog.js";
import type { Mail, MailItem, MailTemplate } from "../../infrastructure/database/entities/Mail.js";
import { transaction } from "../../infrastructure/database/unit-of-work.js";
import { logger } from "../../shared/logging/logger.js";
import { PlayerRepository } from "../player/player.repository.js";
import { OnlineRegistry } from "../presence/online-registry.js";
import { S2C } from "../world/protocol.js";
import { MailRepository } from "./mail.repository.js";

const DAY_MS = 86_400_000;

export interface MailView {
  id: number;
  kind: string;
  from: string;
  subject: string;
  body: string;
  /** System mails: key of the text ("" = none: show subject / body as they are), see MailTemplate. */
  key: string;
  /** Parameters of the text (item ids, amounts, names). */
  args: Record<string, string | number>;
  gold: number;
  items: MailItem[];
  read: boolean;
  claimed: boolean;
  sentAt: string;
  expiresAt: string;
}

export interface SystemMail {
  from?: string;
  subject: string;
  body?: string;
  gold?: number;
  items?: MailItem[];
  /** Key and parameters of the text, so the client shows it in the player's language (see systemMailText). */
  template?: MailTemplate | null;
}

/** What a mail push (S2C.MailNew) carries: the client toasts it. */
export interface MailNoticeInfo {
  id: number;
  from: string;
  subject: string;
  key?: string;
  args?: Record<string, string | number>;
}

type MailArgs = Record<string, string | number>;

/** The English name of an item id (the stored fallback text; clients name it in their language from the id). */
const itemName = (itemId: unknown) => {
  const id = String(itemId ?? "");
  return gameData().items.get(id)?.name || id;
};

/**
 * The system mails the server writes: sender, subject and body in English (stored as the fallback) from the key's
 * parameters. Clients show the same mail with their own texts (mail_<key>_subject / mail_<key>_body, sender
 * mail_from_<sender>). Keep the keys stable: old mails keep them.
 */
export const SYSTEM_MAIL_TEXTS = {
  /** Loot that did not fit in the bag (config.mail.lootOverflow). */
  loot_overflow: {
    from: "Postmaster",
    subject: () => "Loot (bag full)",
    body: () => "Your bag was full, so this loot was mailed to you.",
  },
  /** A reward that did not fit in the bag (world.rewards.grant with overflow "mail"). */
  reward_overflow: {
    from: "Postmaster",
    subject: () => "Reward (bag full)",
    body: () => "Your bag was full, so this reward was mailed to you.",
  },
  /** Player mail not claimed in time, back to its sender. args: subject (the original one). */
  returned: {
    from: "Postmaster",
    subject: (args: MailArgs) => `Returned: ${args.subject ?? ""}`,
    body: () => "Your mail was not claimed in time.",
  },
  /** Market sale. args: itemId, quantity, buyer, cost, proceeds. */
  market_sold: {
    from: "Market",
    subject: (args: MailArgs) => `Sold: ${itemName(args.itemId)} x${args.quantity}`,
    body: (args: MailArgs) =>
      `${args.buyer} bought ${args.quantity} for ${args.cost} gold (after tax: ${args.proceeds}).`,
  },
  /** The seller took a listing down. args: itemId, quantity. */
  market_cancelled: {
    from: "Market",
    subject: (args: MailArgs) => `Cancelled: ${itemName(args.itemId)}`,
    body: () => "Your unsold items are attached.",
  },
  /** A listing ran out of time. args: itemId, quantity. */
  market_expired: {
    from: "Market",
    subject: (args: MailArgs) => `Expired: ${itemName(args.itemId)}`,
    body: () => "Your unsold items are attached.",
  },
  /** End of a season pass: the rewards that did not fit in the bag (default texts of season.endMail). */
  season_end: {
    from: "Season Pass",
    subject: () => "Season rewards",
    body: () => "The season is over. Here are the rewards you had not claimed yet.",
  },
} as const;

export type SystemMailKey = keyof typeof SYSTEM_MAIL_TEXTS;

/** Sender, English subject / body and template of a system mail (spread it into a SystemMail). */
export function systemMailText(key: SystemMailKey, args: MailArgs = {}) {
  const text = SYSTEM_MAIL_TEXTS[key];
  return {
    from: text.from,
    subject: text.subject(args),
    body: text.body(args),
    template: { key, args } as MailTemplate,
  };
}

export const mailView = (mail: Mail): MailView => ({
  id: mail.id,
  kind: mail.kind,
  from: mail.senderName,
  subject: mail.subject,
  body: mail.body,
  key: mail.template?.key ?? "",
  args: mail.template?.args ?? {},
  gold: mail.gold,
  items: mail.items,
  read: !!mail.readAt,
  claimed: !!mail.claimedAt,
  sentAt: mail.createdAt.toISOString(),
  expiresAt: mail.expiresAt.toISOString(),
});

/** When a mail sent now expires. */
export const mailExpiry = (from = Date.now()) => new Date(from + gameData().config.mail.expireDays * DAY_MS);

/** Tells the recipient (wherever they play) that a mail arrived. */
export async function notifyMail(recipientId: number, info: MailNoticeInfo) {
  const accountId = await PlayerRepository.accountOf(recipientId);
  if (accountId !== null) await OnlineRegistry.deliver(accountId, S2C.MailNew, info);
}

/**
 * Inserts a system mail; inside a transaction it is part of it (notify with notifyMail after the commit).
 * Returns its id.
 */
export function insertSystemMail(recipientId: number, mail: SystemMail) {
  return MailRepository.insert({
    recipientId,
    senderId: null,
    senderName: (mail.from ?? "System").slice(0, 24),
    kind: "system",
    subject: mail.subject.slice(0, 60),
    body: (mail.body ?? "").slice(0, 500),
    gold: Math.max(0, Math.floor(mail.gold ?? 0)),
    items: mail.items ?? [],
    template: mail.template ?? null,
    expiresAt: mailExpiry(),
  });
}

/** The push of a system mail: its sender, subject and text key. */
export const systemNotice = (id: number, mail: SystemMail): MailNoticeInfo => ({
  id,
  from: mail.from ?? "System",
  subject: mail.subject,
  ...(mail.template ? { key: mail.template.key, args: mail.template.args } : {}),
});

/**
 * Mail from the game itself (rewards, admin gifts, loot that did not fit in the
 * bag). Always delivered, whatever the mailbox size. Returns the mail id.
 */
export async function sendSystemMail(recipientId: number, mail: SystemMail) {
  const id = await insertSystemMail(recipientId, mail);
  await notifyMail(recipientId, systemNotice(id, mail));
  return id;
}

/**
 * Expired mail: a player's mail with unclaimed attachments goes back to the sender
 * once (as "returned"); everything else is deleted. Returns how many expired.
 */
export async function sweepExpiredMail(now = new Date()) {
  const due = await MailRepository.findExpired(now);
  for (const mail of due) {
    await transaction(async () => {
      if (!(await MailRepository.deleteById(mail.id))) return;
      const unclaimed = !mail.claimedAt && (mail.gold > 0 || mail.items.length > 0);
      if (mail.kind !== "player" || !unclaimed || !mail.senderId) return;
      const text = systemMailText("returned", { subject: mail.subject });
      await MailRepository.insert({
        recipientId: mail.senderId,
        senderId: null,
        senderName: text.from,
        kind: "returned",
        subject: text.subject.slice(0, 60),
        body: text.body,
        gold: mail.gold,
        items: mail.items,
        template: text.template,
        expiresAt: mailExpiry(now.getTime()),
      });
    });
  }
  if (due.length) logger.info(`mail sweep: ${due.length} expired`);
  return due.length;
}
