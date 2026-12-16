import type { World } from "../world.js";
import type { PlayerSession } from "../runtime.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";
import { CHAT_CHANNELS, type ChatChannelName } from "../../../domain/catalog/types.js";
import { filterChat } from "../../../domain/chat/ChatFilter.js";
import { OnlineRegistry } from "../../presence/online-registry.js";
import type { ReportReason } from "../../../infrastructure/database/entities/PlayerReport.js";
import { ReportRepository } from "../../moderation/report.repository.js";
import { PlayerRepository } from "../../player/player.repository.js";
import { SocialRepository } from "../../social/social.repository.js";
import { ChatLog } from "./chat-log.js";

export interface ChatMessage {
  channel: ChatChannelName | "whisper";
  from: string;
  name: string;
  characterId: number;
  text: string;
  to?: string;
}

const HEARD_KEEP = 40;
const REPORT_REASONS: ReportReason[] = ["spam", "abuse", "cheating", "name", "other"];
const str = (value: unknown, max = 64) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

/**
 * Chat channels (local = around you, group, global and trade = the whole server
 * on every process), private messages, the block list and player reports. Every
 * channel can be switched off, gated by level and rate limited in config.chat.
 */
export class ChatSystem {
  constructor(private readonly world: World) {}

  private get cfg() {
    return this.world.cfg.chat;
  }

  /** Common checks of chat and whispers: mute, interval, filter. Returns the text or an error. */
  private prepare(
    session: PlayerSession,
    raw: unknown,
    key: string,
    intervalSeconds: number,
  ): { text: string } | { error: string } {
    const now = Date.now();
    if (session.mutedUntil > now) return { error: "MUTED" };
    if (typeof raw !== "string") return { error: "INVALID" };
    const text = filterChat(raw, this.cfg.maxLength, this.cfg);
    if (!text) return { error: "EMPTY" };
    if (now - (session.chatAt.get(key) ?? 0) < intervalSeconds * 1000) return { error: "CHAT_TOO_FAST" };
    session.chatAt.set(key, now);
    return { text };
  }

  async send(session: PlayerSession, request: { text?: unknown; channel?: unknown }): Promise<Reply> {
    const channel = (request?.channel ?? "local") as ChatChannelName;
    if (!CHAT_CHANNELS.includes(channel)) return fail("UNKNOWN_CHANNEL");
    const ch = this.cfg.channels[channel];
    if (!ch.enabled) return fail("CHANNEL_DISABLED");
    if (session.profile.character.level < ch.minLevel) return fail("LEVEL_TOO_LOW");
    if (channel === "group" && this.world.group.members(session).length < 2) return fail("NOT_IN_GROUP");
    if (channel === "guild" && !session.profile.guildId) return fail("NOT_IN_GUILD");
    const prepared = this.prepare(session, request?.text, channel, ch.minIntervalSeconds);
    if ("error" in prepared) return fail(prepared.error);
    const character = session.profile.character;
    const msg: ChatMessage = {
      channel,
      from: session.tamer.id,
      name: character.name,
      characterId: character.id,
      text: prepared.text,
    };
    ChatLog.add({
      at: Date.now(),
      channel,
      mapId: this.world.map.id,
      characterId: character.id,
      name: character.name,
      text: prepared.text,
    });
    switch (channel) {
      case "local": {
        const obs = this.world.grid.observersAt(session.tamer.x, session.tamer.z);
        if (obs) for (const observer of obs) this.deliver(observer as PlayerSession, msg);
        break;
      }
      case "group":
        for (const member of this.world.group.members(session)) this.deliver(member, msg);
        break;
      case "guild":
        // Every process delivers to its own members of that guild.
        await OnlineRegistry.broadcast(S2C.Chat, msg, character.id, session.profile.guildId!);
        break;
      default:
        // Server-wide: every process delivers to its own players (blocks filtered per recipient).
        await OnlineRegistry.broadcast(S2C.Chat, msg, character.id);
    }
    return ok();
  }

  /** Sends a chat message to one player of this room, unless they blocked the sender. */
  deliver(session: PlayerSession, msg: ChatMessage) {
    if (session.profile.blocked.has(msg.characterId)) return;
    this.heard(session, msg);
    this.world.net.send(session, S2C.Chat, msg);
  }

  /** Keeps what a player received, as evidence for reports. */
  heard(session: PlayerSession, msg: Partial<ChatMessage>) {
    if (!msg.characterId || msg.characterId === session.profile.character.id) return;
    session.heard.push({
      characterId: msg.characterId,
      channel: String(msg.channel ?? ""),
      text: String(msg.text ?? ""),
      at: Date.now(),
    });
    if (session.heard.length > HEARD_KEEP) session.heard.splice(0, session.heard.length - HEARD_KEEP);
  }

  /** Private message to an online player (any map, any process). A block hides it silently. */
  async whisper(session: PlayerSession, request: { name?: unknown; text?: unknown }): Promise<Reply> {
    const target = await this.byName(request?.name);
    if (!target) return fail("PLAYER_NOT_FOUND");
    if (target.id === session.profile.character.id) return fail("INVALID_TARGET");
    const prepared = this.prepare(session, request?.text, "whisper", this.cfg.minIntervalSeconds);
    if ("error" in prepared) return fail(prepared.error);
    if (!(await OnlineRegistry.isOnlineAnywhere(target.accountId))) return fail("NOT_ONLINE");
    const me = session.profile.character;
    const msg: ChatMessage = {
      channel: "whisper",
      from: session.tamer.id,
      name: me.name,
      characterId: me.id,
      to: target.name,
      text: prepared.text,
    };
    ChatLog.add({
      at: Date.now(),
      channel: "whisper",
      mapId: this.world.map.id,
      characterId: me.id,
      name: me.name,
      text: prepared.text,
      to: target.name,
    });
    if (!(await this.isBlockedBy(target.id, me.id)))
      await OnlineRegistry.deliver(target.accountId, S2C.Whisper, { ...msg, from: me.name });
    this.world.net.send(session, S2C.Whisper, { ...msg, from: me.name });
    return ok({ to: target.name });
  }

  /* -------------------------------- blocks -------------------------------- */

  async block(session: PlayerSession, request: { name?: unknown }): Promise<Reply> {
    const target = await this.byName(request?.name);
    if (!target) return fail("PLAYER_NOT_FOUND");
    const me = session.profile.character;
    if (target.id === me.id) return fail("INVALID_TARGET");
    if (session.profile.blocked.has(target.id)) return ok({ characterId: target.id });
    if (session.profile.blocked.size >= this.cfg.maxBlocked) return fail("BLOCK_LIMIT");
    await SocialRepository.block(me.id, target.id);
    // Blocking ends a friendship (or a pending request) both ways.
    await SocialRepository.deleteBetween(me.id, target.id);
    session.profile.blocked.add(target.id);
    return ok({ characterId: target.id });
  }

  async unblock(session: PlayerSession, request: { characterId?: unknown }): Promise<Reply> {
    const id = Number(request?.characterId);
    if (!session.profile.blocked.has(id)) return fail("NOT_BLOCKED");
    await SocialRepository.unblock(session.profile.character.id, id);
    session.profile.blocked.delete(id);
    return ok();
  }

  async blockedList(session: PlayerSession): Promise<Reply> {
    const ids = [...session.profile.blocked];
    if (!ids.length) return ok({ blocked: [] });
    const rows = await PlayerRepository.findSummaries(ids);
    return ok({
      blocked: rows
        .map(row => ({ characterId: row.id, name: row.name }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    });
  }

  async isBlockedBy(characterId: number, byWhom: number) {
    return SocialRepository.hasBlocked(characterId, byWhom);
  }

  /* -------------------------------- reports ------------------------------- */

  async report(session: PlayerSession, request: { name?: unknown; reason?: unknown; text?: unknown }): Promise<Reply> {
    const now = Date.now();
    session.reportTimes = session.reportTimes.filter(t => now - t < 600_000);
    if (session.reportTimes.length >= this.cfg.reportsPer10Min) return fail("REPORT_LIMIT");
    const target = await this.byName(request?.name);
    if (!target) return fail("PLAYER_NOT_FOUND");
    if (target.id === session.profile.character.id) return fail("INVALID_TARGET");
    const reason = String(request?.reason ?? "other") as ReportReason;
    if (!REPORT_REASONS.includes(reason)) return fail("INVALID_REASON");
    const text =
      typeof request?.text === "string" ? filterChat(request.text, 300, { bannedWords: [], blockLinks: false }) : "";
    session.reportTimes.push(now);
    const chatLog = session.heard
      .filter(line => line.characterId === target.id)
      .slice(-20)
      .map(line => ({ channel: line.channel, text: line.text, at: line.at }));
    await ReportRepository.insertPlayerReport({
      reporterCharacterId: session.profile.character.id,
      targetCharacterId: target.id,
      reason,
      text,
      chatLog,
      mapId: this.world.map.id,
    });
    return ok();
  }

  private async byName(name: unknown) {
    const checked = str(name, 24);
    if (!checked) return null;
    return PlayerRepository.findByName(checked);
  }
}
