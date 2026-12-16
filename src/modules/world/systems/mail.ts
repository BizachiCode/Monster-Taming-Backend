import { filterChat } from "../../../domain/chat/ChatFilter.js";
import type { MailItem } from "../../../infrastructure/database/entities/Mail.js";
import { MailRepository } from "../../mail/mail.repository.js";
import { mailView, notifyMail } from "../../mail/mail.service.js";
import { PlayerRepository } from "../../player/player.repository.js";
import { SocialRepository } from "../../social/social.repository.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";
import type { PlayerSession } from "../runtime.js";
import type { World } from "../world.js";

const PAGE = 50;
const SUBJECT_MAX = 60;
const BODY_MAX = 500;
const NAME_MAX = 24;
const DEFAULT_STACK = 99;

interface MailSendRequest {
  to?: unknown;
  subject?: unknown;
  body?: unknown;
  gold?: unknown;
  items?: unknown;
}

/**
 * Mailbox of a tamer: read, claim attachments (gold and items), delete, and send
 * mail with attachments to any tamer (online or not). Sending removes the gold and
 * items and stores the mail in ONE transaction with the sender's save.
 */
export class MailSystem {
  /** One mail operation at a time per player (no double claims). */
  private readonly busy = new WeakSet<PlayerSession>();
  private readonly lastSend = new WeakMap<PlayerSession, number>();

  constructor(private readonly world: World) {}

  private get cfg() {
    return this.world.cfg.mail;
  }

  private async exclusive(session: PlayerSession, work: () => Promise<Reply>): Promise<Reply> {
    if (this.busy.has(session)) return fail("BUSY");
    this.busy.add(session);
    try {
      return await work();
    } finally {
      this.busy.delete(session);
    }
  }

  async list(session: PlayerSession): Promise<Reply> {
    const me = session.profile.character.id;
    const rows = await MailRepository.listOf(me, PAGE);
    const unread = await MailRepository.countUnread(me);
    return ok({ mails: rows.map(mailView), unread });
  }

  /** Marks one of your mails as read (the id is looked up under you: no IDOR). */
  async read(session: PlayerSession, request: { id?: unknown }): Promise<Reply> {
    const row = await this.mine(session, request?.id);
    if (!row) return fail("MAIL_NOT_FOUND");
    if (!row.readAt) await MailRepository.markRead(row.id);
    return ok({ mail: mailView({ ...row, readAt: row.readAt ?? new Date() }) });
  }

  claim(session: PlayerSession, request: { id?: unknown }): Promise<Reply> {
    return this.exclusive(session, async () => {
      const row = await this.mine(session, request?.id);
      if (!row) return fail("MAIL_NOT_FOUND");
      if (row.claimedAt || (!row.gold && !row.items.length)) return fail("NOTHING_TO_CLAIM");
      const profile = session.profile;
      const catalog = this.world.gd;
      if (profile.character.gold + row.gold > this.world.cfg.economy.maxGold) return fail("GOLD_CAP");
      if (!this.fits(session, row.items)) return fail("CONTAINER_FULL");
      // Taken first (conditional): a crash afterwards may lose the attachments, never duplicate them.
      if (!(await MailRepository.claim(row.id, row.readAt ?? new Date()))) return fail("NOTHING_TO_CLAIM");
      profile.character.gold += row.gold;
      for (const item of row.items) {
        // Item ids removed from the game data since the mail was sent are skipped.
        if (!catalog.items.has(item.itemId)) continue;
        profile.container("bag").set(item.itemId, profile.count("bag", item.itemId) + item.quantity);
      }
      profile.markDirty();
      this.world.net.profileChanged(session);
      return { ok: true, gold: profile.character.gold, items: row.items, saveNow: true };
    });
  }

  async remove(session: PlayerSession, request: { id?: unknown }): Promise<Reply> {
    const row = await this.mine(session, request?.id);
    if (!row) return fail("MAIL_NOT_FOUND");
    if (!row.claimedAt && (row.gold > 0 || row.items.length > 0)) return fail("CLAIM_FIRST");
    await MailRepository.deleteOwned(row.id, session.profile.character.id);
    return ok();
  }

  send(session: PlayerSession, request: MailSendRequest): Promise<Reply> {
    return this.exclusive(session, async () => {
      const cfg = this.cfg;
      const profile = session.profile;
      const character = profile.character;
      if (session.mutedUntil > Date.now()) return fail("MUTED");
      if (character.level < cfg.minLevelToSend) return fail("LEVEL_TOO_LOW");
      const now = Date.now();
      if (now - (this.lastSend.get(session) ?? 0) < cfg.sendIntervalSeconds * 1000) return fail("MAIL_TOO_FAST");

      const chat = this.world.cfg.chat;
      const subject = typeof request?.subject === "string" ? filterChat(request.subject, SUBJECT_MAX, chat) : "";
      const body = typeof request?.body === "string" ? filterChat(request.body, BODY_MAX, chat) : "";
      if (!subject) return fail("EMPTY_SUBJECT");
      const gold = request?.gold === undefined ? 0 : Number(request.gold);
      if (!Number.isSafeInteger(gold) || gold < 0) return fail("INVALID");
      const items = this.parseItems(request?.items);
      if (typeof items === "string") return fail(items);
      const cost = gold + cfg.postage;
      const missing = () =>
        character.gold < cost
          ? "NOT_ENOUGH_GOLD"
          : items.some(item => profile.count("bag", item.itemId) < item.quantity)
            ? "NO_ITEM"
            : null;
      const before = missing();
      if (before) return fail(before);

      const target =
        typeof request?.to === "string" && request.to.length <= NAME_MAX
          ? await PlayerRepository.findByName(request.to)
          : null;
      if (!target) return fail("PLAYER_NOT_FOUND");
      if (target.id === character.id) return fail("INVALID_TARGET");
      if (await SocialRepository.hasBlocked(target.id, character.id)) return fail("REQUEST_REFUSED");
      if ((await MailRepository.countMailbox(target.id)) >= cfg.mailboxSize) return fail("MAILBOX_FULL");
      // Checked again after the awaits: the bag or gold may have changed meanwhile.
      const after = missing();
      if (after) return fail(after);

      character.gold -= cost;
      for (const item of items) profile.removeItem("bag", item.itemId, item.quantity);
      profile.markDirty();
      let mailId = 0;
      try {
        await this.world.net.saveTogether([profile], async () => {
          mailId = await MailRepository.insert({
            recipientId: target.id,
            senderId: character.id,
            senderName: character.name,
            kind: "player",
            subject,
            body,
            gold,
            items,
            expiresAt: new Date(now + cfg.expireDays * 86_400_000),
          });
        });
      } catch (error) {
        // Not written: give everything back (the profile is saved again on the next flush).
        character.gold += cost;
        for (const item of items) {
          profile.container("bag").set(item.itemId, profile.count("bag", item.itemId) + item.quantity);
        }
        profile.markDirty();
        throw error;
      }
      this.lastSend.set(session, now);
      this.world.net.profileChanged(session);
      await notifyMail(target.id, { id: mailId, from: character.name, subject });
      return ok({ id: mailId, gold: character.gold });
    });
  }

  /** Unread count, sent once after joining. */
  async greet(session: PlayerSession) {
    const unread = await MailRepository.countUnread(session.profile.character.id);
    if (unread > 0) this.world.net.send(session, S2C.MailNew, { unread });
  }

  private async mine(session: PlayerSession, idRaw: unknown) {
    const id = Number(idRaw);
    if (!Number.isInteger(id) || id <= 0) return null;
    return MailRepository.findOwned(id, session.profile.character.id);
  }

  private parseItems(raw: unknown): MailItem[] | string {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) return "INVALID";
    if (raw.length > this.cfg.maxAttachments) return "TOO_MANY_ATTACHMENTS";
    const merged = new Map<string, number>();
    for (const entry of raw) {
      const itemId = typeof entry?.itemId === "string" ? entry.itemId : "";
      const quantity = Number(entry?.quantity);
      const def = this.world.gd.items.get(itemId);
      if (!def || !Number.isSafeInteger(quantity) || quantity <= 0) return "INVALID";
      if (!def.tradeable) return "NOT_TRADEABLE";
      merged.set(itemId, (merged.get(itemId) ?? 0) + quantity);
    }
    return [...merged].map(([itemId, quantity]) => ({ itemId, quantity }));
  }

  private fits(session: PlayerSession, items: MailItem[]) {
    const catalog = this.world.gd;
    const profile = session.profile;
    const bag = new Map(profile.bag);
    for (const item of items) {
      if (catalog.items.has(item.itemId)) bag.set(item.itemId, (bag.get(item.itemId) ?? 0) + item.quantity);
    }
    let slots = 0;
    for (const [id, quantity] of bag) {
      slots += Math.ceil(quantity / (catalog.items.get(id)?.maxStacks ?? DEFAULT_STACK));
    }
    return slots <= profile.character.inventorySlots;
  }
}
