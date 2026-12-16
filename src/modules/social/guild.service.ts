import { gameData } from "../../config/catalog.js";
import { filterChat, isNameBanned } from "../../domain/chat/ChatFilter.js";
import type { GuildBadge, PlayerProfile } from "../../domain/player/PlayerProfile.js";
import type { GuildRank } from "../../infrastructure/database/entities/GuildMember.js";
import { isUniqueViolation, transaction } from "../../infrastructure/database/unit-of-work.js";
import { AppError } from "../../shared/errors/app-error.js";
import { PlayerRepository } from "../player/player.repository.js";
import { OnlineRegistry } from "../presence/online-registry.js";
import { S2C } from "../world/protocol.js";
import { characterNamed } from "./friend.service.js";
import { GuildRepository } from "./guild.repository.js";
import { SocialRepository } from "./social.repository.js";

export interface GuildMemberView {
  characterId: number;
  name: string;
  level: number;
  rank: GuildRank;
  online: boolean;
  mapId: string | null;
  joinedAt: string;
  /** ISO time the member was last online (null = never recorded). */
  lastSeenAt: string | null;
}

export interface GuildView {
  id: number;
  name: string;
  tag: string;
  motd: string;
  createdAt: string;
  maxMembers: number;
  myRank: GuildRank;
  members: GuildMemberView[];
}

export interface GuildInviteView {
  guildId: number;
  name: string;
  tag: string;
  invitedBy: string;
  expiresAt: string;
}

/** What the caller passes about themself (from the live session). */
export interface GuildActor {
  id: number;
  name: string;
  level: number;
  accountId: number;
  profile: PlayerProfile;
}

const HOUR_MS = 3_600_000;
const POWER: Record<GuildRank, number> = { leader: 3, officer: 2, member: 1 };

/**
 * Letters of any alphabet (accented, Chinese, Japanese, Korean...) and digits, spaces only inside; lengths in
 * config.names. Same rule as NameRules.IsGuildName (C#, the client's check).
 */
function guildNamePattern() {
  const { guildMin, guildMax } = gameData().config.names;
  const inner = `[\\p{L}\\p{N} ]{${Math.max(0, guildMin - 2)},${Math.max(0, guildMax - 2)}}`;
  return new RegExp(`^[\\p{L}\\p{N}](?:${inner}[\\p{L}\\p{N}])$`, "u");
}

/** Letters of any alphabet and digits; lengths in config.names (NameRules.IsGuildTag in C#). */
function guildTagPattern() {
  const { guildTagMin, guildTagMax } = gameData().config.names;
  return new RegExp(`^[\\p{L}\\p{N}]{${guildTagMin},${guildTagMax}}$`, "u");
}

const settings = () => gameData().config.guild;

const can = (rank: GuildRank, action: "invite" | "kick" | "motd") =>
  POWER[rank] >= POWER[settings().permissions[action]];

async function myMembership(me: { id: number }) {
  const membership = await GuildRepository.membershipOf(me.id);
  if (!membership) throw new AppError("NOT_IN_GUILD");
  return membership;
}

/**
 * Live change of an online member's guild, wherever they play: the profile here at once, then the world room
 * hosting the player (any process) updates its nameplate (NetEntity.guildName / guildTag) and pushes the profile.
 */
async function setLiveGuild(accountId: number, guild: GuildBadge | null) {
  const local = OnlineRegistry.profileOf(accountId);
  if (local) local.setGuild(guild);
  await OnlineRegistry.control({
    accountId,
    kind: "guild",
    data: { guildId: guild?.id ?? 0, name: guild?.name ?? "", tag: guild?.tag ?? "" },
  });
}

/** Tells every online member (they re-read the guild). */
const notifyGuild = (guildId: number, event: Record<string, unknown>) =>
  OnlineRegistry.broadcast(S2C.GuildEvent, { guildId, ...event }, 0, guildId);

const nameOf = async (characterId: number) => (await PlayerRepository.findById(characterId))?.name ?? "?";

/**
 * Guilds: found (costs gold), invite, join, leave, kick, promote / demote,
 * transfer leadership, message of the day, disband. Stored in the database (a
 * guild spans maps and processes); each online member's profile carries its
 * guild id so guild chat is routed by every process to its own players.
 * Which rank may invite / kick / edit the motd is set in config.guild.permissions.
 */
export const GuildService = {
  async view(me: { id: number }): Promise<GuildView | null> {
    const mine = await GuildRepository.membershipOf(me.id);
    if (!mine) return null;
    const guild = await GuildRepository.getGuild(mine.guildId);
    const rows = await GuildRepository.membersOf(guild.id);
    const characters = await PlayerRepository.findSummaries(rows.map(row => row.characterId));
    const where = await OnlineRegistry.whereAre(characters.map(character => character.accountId));
    const members = rows
      .map((row): GuildMemberView => {
        const character = characters.find(candidate => candidate.id === row.characterId);
        const mapId = character ? (where.get(character.accountId) ?? null) : null;
        return {
          characterId: row.characterId,
          name: character?.name ?? "?",
          level: character?.level ?? 1,
          rank: row.rank,
          online: mapId !== null,
          mapId,
          joinedAt: row.joinedAt.toISOString(),
          lastSeenAt: character?.lastSeenAt ? character.lastSeenAt.toISOString() : null,
        };
      })
      .sort(
        (first, second) =>
          POWER[second.rank] - POWER[first.rank] ||
          Number(second.online) - Number(first.online) ||
          first.name.localeCompare(second.name),
      );
    return {
      id: guild.id,
      name: guild.name,
      tag: guild.tag,
      motd: guild.motd,
      createdAt: guild.createdAt.toISOString(),
      maxMembers: settings().maxMembers,
      myRank: mine.rank,
      members,
    };
  },

  /** Founds a guild: the gold is taken in the same transaction (the live profile follows). */
  async create(me: GuildActor, request: { name?: unknown; tag?: unknown }) {
    const config = settings();
    const name = typeof request?.name === "string" ? request.name.trim().replace(/\s+/g, " ") : "";
    const tag = typeof request?.tag === "string" ? request.tag.trim() : "";
    const chat = gameData().config.chat;
    if (!guildNamePattern().test(name) || isNameBanned(name, chat)) throw new AppError("INVALID_GUILD_NAME");
    if (!guildTagPattern().test(tag) || isNameBanned(tag, chat)) throw new AppError("INVALID_GUILD_TAG");
    if (me.level < config.minLevelToCreate) throw new AppError("LEVEL_TOO_LOW");
    if (me.profile.character.gold < config.createCost) throw new AppError("NOT_ENOUGH_GOLD");
    if (await GuildRepository.isMember(me.id)) throw new AppError("ALREADY_IN_GUILD");
    if (await GuildRepository.nameTaken(name.toLowerCase())) throw new AppError("GUILD_NAME_TAKEN");
    if (await GuildRepository.tagTaken(tag.toLowerCase())) throw new AppError("GUILD_TAG_TAKEN");
    const gold = me.profile.character.gold - config.createCost;
    let guildId = 0;
    let badge: GuildBadge | null = null;
    try {
      await transaction(async () => {
        const guild = await GuildRepository.createGuild({
          name,
          nameKey: name.toLowerCase(),
          // Upper case when it keeps its length (some letters grow: "ß" → "SS"); scripts without case stay as they are.
          tag: [...tag.toUpperCase()].length === [...tag].length ? tag.toUpperCase() : tag,
          tagKey: tag.toLowerCase(),
          motd: "",
        });
        await GuildRepository.addMember(me.id, guild.id, "leader");
        await PlayerRepository.setGold(me.id, gold);
        guildId = guild.id;
        badge = { id: guild.id, name: guild.name, tag: guild.tag };
      });
    } catch (error) {
      // Unique indexes: someone took the name / tag, or the founder joined a guild meanwhile.
      if (isUniqueViolation(error)) throw new AppError("GUILD_NAME_TAKEN");
      throw error;
    }
    // Relative: gold earned while the transaction ran is kept (the next save writes the live value).
    me.profile.character.gold = Math.max(0, me.profile.character.gold - config.createCost);
    me.profile.markDirty();
    me.profile.setGuild(badge);
    await setLiveGuild(me.accountId, badge);
    await GuildRepository.deleteInvitesOf(me.id);
    return { guildId, gold: me.profile.character.gold, saveNow: true };
  },

  async invite(me: GuildActor, targetName: unknown) {
    const mine = await myMembership(me);
    if (!can(mine.rank, "invite")) throw new AppError("NO_PERMISSION");
    const target = await characterNamed(targetName);
    if (target.id === me.id) throw new AppError("INVALID_TARGET");
    if (await SocialRepository.hasBlocked(target.id, me.id)) throw new AppError("REQUEST_REFUSED");
    if (await GuildRepository.isMember(target.id)) throw new AppError("ALREADY_IN_GUILD");
    if ((await GuildRepository.countMembers(mine.guildId)) >= settings().maxMembers) throw new AppError("GUILD_FULL");
    const guild = await GuildRepository.getGuild(mine.guildId);
    const expiresAt = new Date(Date.now() + settings().inviteHours * HOUR_MS);
    await GuildRepository.upsertInvite({ characterId: target.id, guildId: guild.id, invitedBy: me.name, expiresAt });
    await OnlineRegistry.deliver(target.accountId, S2C.GuildEvent, {
      kind: "invited",
      guildId: guild.id,
      name: guild.name,
      tag: guild.tag,
      by: me.name,
    });
  },

  async invitesFor(me: { id: number }): Promise<GuildInviteView[]> {
    const rows = await GuildRepository.invitesFor(me.id, new Date());
    if (!rows.length) return [];
    const guilds = await GuildRepository.findGuilds(rows.map(row => row.guildId));
    return rows.flatMap(row => {
      const guild = guilds.find(candidate => candidate.id === row.guildId);
      if (!guild) return [];
      return [
        {
          guildId: guild.id,
          name: guild.name,
          tag: guild.tag,
          invitedBy: row.invitedBy,
          expiresAt: row.expiresAt.toISOString(),
        },
      ];
    });
  },

  /** Answers an invite addressed to the caller (looked up under the caller: no IDOR). */
  async respond(me: GuildActor, guildIdRaw: unknown, accept: unknown) {
    const guildId = Number(guildIdRaw);
    const invite = Number.isInteger(guildId) ? await GuildRepository.findInvite(me.id, guildId) : null;
    if (!invite || invite.expiresAt <= new Date()) throw new AppError("NO_INVITE");
    if (accept !== true) {
      await GuildRepository.deleteInvite(invite.id);
      return {};
    }
    let badge: GuildBadge | null = null;
    await transaction(async () => {
      const guild = await GuildRepository.lockGuild(guildId);
      if (!guild) throw new AppError("NO_INVITE");
      badge = { id: guild.id, name: guild.name, tag: guild.tag };
      if ((await GuildRepository.countMembers(guildId)) >= settings().maxMembers) throw new AppError("GUILD_FULL");
      if (await GuildRepository.isMember(me.id)) throw new AppError("ALREADY_IN_GUILD");
      await GuildRepository.addMember(me.id, guildId, "member");
      await GuildRepository.deleteInvitesOf(me.id);
    });
    await setLiveGuild(me.accountId, badge);
    await notifyGuild(guildId, { kind: "joined", name: me.name });
    return { guildId };
  },

  /** The leader leaves by transferring first, or by being the last member (the guild closes). */
  async leave(me: GuildActor) {
    const mine = await myMembership(me);
    if (mine.rank === "leader") {
      if ((await GuildRepository.countMembers(mine.guildId)) > 1) throw new AppError("TRANSFER_FIRST");
      return GuildService.disband(me);
    }
    await GuildRepository.removeMember(me.id);
    await setLiveGuild(me.accountId, null);
    await notifyGuild(mine.guildId, { kind: "left", name: me.name });
    return {};
  },

  /** Removes a member of a lower rank. */
  async kick(me: GuildActor, characterIdRaw: unknown) {
    const mine = await myMembership(me);
    if (!can(mine.rank, "kick")) throw new AppError("NO_PERMISSION");
    const target = await GuildRepository.findMember(mine.guildId, Number(characterIdRaw));
    if (!target || target.characterId === me.id) throw new AppError("NOT_A_MEMBER");
    if (POWER[target.rank] >= POWER[mine.rank]) throw new AppError("NO_PERMISSION");
    await GuildRepository.removeMember(target.characterId, mine.guildId);
    const character = await PlayerRepository.findById(target.characterId);
    if (character) {
      await setLiveGuild(character.accountId, null);
      await OnlineRegistry.deliver(character.accountId, S2C.GuildEvent, {
        kind: "kicked",
        guildId: mine.guildId,
        by: me.name,
      });
    }
    await notifyGuild(mine.guildId, { kind: "left", name: character?.name ?? "?" });
  },

  /** Leader only: member ↔ officer. */
  async setRank(me: GuildActor, characterIdRaw: unknown, rankRaw: unknown) {
    const mine = await myMembership(me);
    if (mine.rank !== "leader") throw new AppError("NO_PERMISSION");
    if (rankRaw !== "officer" && rankRaw !== "member") throw new AppError("INVALID_RANK");
    const target = await GuildRepository.findMember(mine.guildId, Number(characterIdRaw));
    if (!target || target.characterId === me.id) throw new AppError("NOT_A_MEMBER");
    await GuildRepository.setRank(target.characterId, rankRaw, mine.guildId);
    await notifyGuild(mine.guildId, { kind: "rank", name: await nameOf(target.characterId), rank: rankRaw });
  },

  /** The leader hands the guild over and becomes an officer. */
  async transfer(me: GuildActor, characterIdRaw: unknown) {
    const mine = await myMembership(me);
    if (mine.rank !== "leader") throw new AppError("NO_PERMISSION");
    const targetId = Number(characterIdRaw);
    if (targetId === me.id) throw new AppError("INVALID_TARGET");
    await transaction(async () => {
      if (!(await GuildRepository.setRank(targetId, "leader", mine.guildId))) throw new AppError("NOT_A_MEMBER");
      await GuildRepository.setRank(me.id, "officer");
    });
    await notifyGuild(mine.guildId, { kind: "rank", name: await nameOf(targetId), rank: "leader" });
  },

  async setMotd(me: GuildActor, text: unknown) {
    const mine = await myMembership(me);
    if (!can(mine.rank, "motd")) throw new AppError("NO_PERMISSION");
    const motd = typeof text === "string" ? filterChat(text, 200, gameData().config.chat) : "";
    await GuildRepository.setMotd(mine.guildId, motd);
    await notifyGuild(mine.guildId, { kind: "motd", motd, by: me.name });
    return { motd };
  },

  async disband(me: GuildActor) {
    const mine = await myMembership(me);
    if (mine.rank !== "leader") throw new AppError("NO_PERMISSION");
    const rows = await GuildRepository.membersOf(mine.guildId);
    const characters = await PlayerRepository.findSummaries(rows.map(row => row.characterId));
    await notifyGuild(mine.guildId, { kind: "disbanded", by: me.name });
    await transaction(() => GuildRepository.removeGuild(mine.guildId));
    for (const character of characters) await setLiveGuild(character.accountId, null);
    return {};
  },

  /** Rank of a member in their guild, or null (chat routing, tests). */
  async rankOf(characterId: number) {
    return (await GuildRepository.membershipOf(characterId))?.rank ?? null;
  },

  /**
   * Account purge (inside its transaction): drops the characters' memberships and invites. A leaving leader hands
   * the guild to the highest ranked, longest standing member; an empty guild closes.
   */
  async purgeMemberships(characterIds: number[]) {
    if (!characterIds.length) return;
    await GuildRepository.deleteInvitesOf(characterIds);
    for (const membership of await GuildRepository.membershipsOf(characterIds)) {
      await GuildRepository.removeMember(membership.characterId);
      if (membership.rank !== "leader") continue;
      const rest = await GuildRepository.membersOf(membership.guildId);
      if (!rest.length) {
        await GuildRepository.removeGuild(membership.guildId);
        continue;
      }
      const heir = rest.find(member => member.rank === "officer") ?? rest[0];
      await GuildRepository.setRank(heir.characterId, "leader");
    }
  },
};
