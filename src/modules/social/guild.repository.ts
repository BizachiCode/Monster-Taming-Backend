import { In, LessThan } from "typeorm";
import { Guild } from "../../infrastructure/database/entities/Guild.js";
import { GuildInvite } from "../../infrastructure/database/entities/GuildInvite.js";
import { GuildMember, type GuildRank } from "../../infrastructure/database/entities/GuildMember.js";
import { db } from "../../infrastructure/database/unit-of-work.js";
import { upsertRows } from "../../infrastructure/database/upsert.js";

const guilds = () => db().getRepository(Guild);
const members = () => db().getRepository(GuildMember);
const invites = () => db().getRepository(GuildInvite);

/** Guilds, their members (one guild per character) and pending invites. */
export const GuildRepository = {
  findGuild(id: number): Promise<Guild | null> {
    return guilds().findOneBy({ id });
  },

  getGuild(id: number): Promise<Guild> {
    return guilds().findOneByOrFail({ id });
  },

  findGuilds(ids: number[]): Promise<Guild[]> {
    return guilds().find({ where: { id: In(ids) } });
  },

  /** Locks the guild row (inside a transaction): two joins at once cannot pass the member cap. */
  lockGuild(id: number): Promise<Guild | null> {
    return guilds().findOne({ where: { id }, lock: { mode: "pessimistic_write" } });
  },

  nameTaken(nameKey: string): Promise<boolean> {
    return guilds().exists({ where: { nameKey } });
  },

  tagTaken(tagKey: string): Promise<boolean> {
    return guilds().exists({ where: { tagKey } });
  },

  createGuild(fields: Pick<Guild, "name" | "nameKey" | "tag" | "tagKey" | "motd">): Promise<Guild> {
    return guilds().save(guilds().create(fields));
  },

  async setMotd(guildId: number, motd: string): Promise<void> {
    await guilds().update({ id: guildId }, { motd });
  },

  /** Deletes the guild with its members and invites. */
  async removeGuild(guildId: number): Promise<void> {
    await invites().delete({ guildId });
    await members().delete({ guildId });
    await guilds().delete({ id: guildId });
  },

  membershipOf(characterId: number): Promise<GuildMember | null> {
    return members().findOne({ where: { characterId } });
  },

  membershipsOf(characterIds: number[]): Promise<GuildMember[]> {
    return members().find({ where: { characterId: In(characterIds) } });
  },

  isMember(characterId: number): Promise<boolean> {
    return members().exists({ where: { characterId } });
  },

  findMember(guildId: number, characterId: number): Promise<GuildMember | null> {
    return members().findOne({ where: { characterId, guildId } });
  },

  /** Members of a guild, longest standing first. */
  membersOf(guildId: number): Promise<GuildMember[]> {
    return members().find({ where: { guildId }, order: { joinedAt: "ASC" } });
  },

  countMembers(guildId: number): Promise<number> {
    return members().count({ where: { guildId } });
  },

  async addMember(characterId: number, guildId: number, rank: GuildRank): Promise<void> {
    await members().insert({ characterId, guildId, rank });
  },

  /** Removes the character from its guild (from that guild only, when given). */
  async removeMember(characterId: number, guildId?: number): Promise<void> {
    await members().delete(guildId === undefined ? { characterId } : { characterId, guildId });
  },

  /** Changes a member's rank (in that guild only, when given); false if they are not a member. */
  async setRank(characterId: number, rank: GuildRank, guildId?: number): Promise<boolean> {
    const result = await members().update(guildId === undefined ? { characterId } : { characterId, guildId }, { rank });
    return !!result.affected;
  },

  /** Invites still valid for the character (expired ones are dropped first). */
  async invitesFor(characterId: number, now: Date): Promise<GuildInvite[]> {
    await invites().delete({ characterId, expiresAt: LessThan(now) });
    return invites().find({ where: { characterId } });
  },

  findInvite(characterId: number, guildId: number): Promise<GuildInvite | null> {
    return invites().findOne({ where: { characterId, guildId } });
  },

  /** One invite per character and guild: inviting again renews it. */
  async upsertInvite(invite: Pick<GuildInvite, "characterId" | "guildId" | "invitedBy" | "expiresAt">): Promise<void> {
    await upsertRows(GuildInvite, [invite], ["characterId", "guildId"]);
  },

  async deleteInvite(id: number): Promise<void> {
    await invites().delete({ id });
  },

  async deleteInvitesOf(characterIds: number | number[]): Promise<void> {
    await invites().delete({ characterId: Array.isArray(characterIds) ? In(characterIds) : characterIds });
  },
};
