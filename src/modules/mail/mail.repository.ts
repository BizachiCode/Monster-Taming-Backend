import { In, IsNull, LessThanOrEqual } from "typeorm";
import { Mail } from "../../infrastructure/database/entities/Mail.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

const mails = () => db().getRepository(Mail);

export type NewMail = Pick<
  Mail,
  "recipientId" | "senderId" | "senderName" | "kind" | "subject" | "body" | "gold" | "items" | "expiresAt"
> &
  Partial<Pick<Mail, "template">>;

/** Mailboxes: every mail row belongs to its recipient. */
export const MailRepository = {
  /** Newest mails of a mailbox. */
  listOf(recipientId: number, limit: number): Promise<Mail[]> {
    return mails().find({ where: { recipientId }, order: { id: "DESC" }, take: limit });
  },

  countUnread(recipientId: number): Promise<number> {
    return mails().count({ where: { recipientId, readAt: IsNull() } });
  },

  countMailbox(recipientId: number): Promise<number> {
    return mails().count({ where: { recipientId } });
  },

  /** A mail looked up under its recipient (no IDOR). */
  findOwned(id: number, recipientId: number): Promise<Mail | null> {
    return mails().findOne({ where: { id, recipientId } });
  },

  async markRead(id: number): Promise<void> {
    await mails().update({ id }, { readAt: new Date() });
  },

  /** Takes the attachments; false when they were already taken (conditional, so never twice). */
  async claim(id: number, readAt: Date): Promise<boolean> {
    const result = await mails().update({ id, claimedAt: IsNull() }, { claimedAt: new Date(), readAt });
    return !!result.affected;
  },

  async deleteOwned(id: number, recipientId: number): Promise<void> {
    await mails().delete({ id, recipientId });
  },

  /** Inserts a mail and returns its id. */
  async insert(mail: NewMail): Promise<number> {
    const result = await mails().insert({ ...mail, template: mail.template ?? null, readAt: null, claimedAt: null });
    return Number(result.identifiers[0]?.id ?? 0);
  },

  findExpired(now: Date, limit = 500): Promise<Mail[]> {
    return mails().find({ where: { expiresAt: LessThanOrEqual(now) }, take: limit });
  },

  /** False when another process deleted it first. */
  async deleteById(id: number): Promise<boolean> {
    const result = await mails().delete({ id });
    return !!result.affected;
  },

  /** Account purge: their mailboxes go, and mail they sent can no longer be returned to them. */
  async purgeCharacters(characterIds: number[]): Promise<void> {
    if (!characterIds.length) return;
    await mails().delete({ recipientId: In(characterIds) });
    await mails().update({ senderId: In(characterIds) }, { senderId: null });
  },
};
