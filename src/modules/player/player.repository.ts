import { In } from "typeorm";
import { PlayerProfile, type CharacterModel, type PetModel } from "../../domain/player/PlayerProfile.js";
import { normalizeAppearance } from "../../domain/player/TamerAppearance.js";
import { Block } from "../../infrastructure/database/entities/Block.js";
import { Character } from "../../infrastructure/database/entities/Character.js";
import { CharacterQuest } from "../../infrastructure/database/entities/CharacterQuest.js";
import { Guild } from "../../infrastructure/database/entities/Guild.js";
import { GuildMember } from "../../infrastructure/database/entities/GuildMember.js";
import { InventoryItem } from "../../infrastructure/database/entities/InventoryItem.js";
import { PetInstance } from "../../infrastructure/database/entities/PetInstance.js";
import { db, transaction } from "../../infrastructure/database/unit-of-work.js";
import { upsertRows } from "../../infrastructure/database/upsert.js";

const characters = () => db().getRepository(Character);

/** A JSON path member, quoted: `"name"` (any key a module picks, dots and quotes included). */
const jsonPathKey = (member: string) => JSON.stringify(member);

function toModel(row: Character): CharacterModel {
  return {
    id: row.id,
    accountId: row.accountId,
    name: row.name,
    characterIndex: row.characterIndex,
    appearance: normalizeAppearance(row.appearance),
    level: row.level,
    exp: row.exp,
    gold: row.gold,
    inventorySlots: row.inventorySlots,
    warehouseSlots: row.warehouseSlots,
    mapId: row.mapId,
    posX: row.posX,
    posY: row.posY,
    posZ: row.posZ,
    rotY: row.rotY,
    pendingSpawnId: row.pendingSpawnId,
    dexRewardsClaimed: row.dexRewardsClaimed,
    statCaptures: row.statCaptures,
    statDefeats: row.statDefeats,
    statDuelWins: row.statDuelWins,
    statDuelLosses: row.statDuelLosses,
    moduleData: structuredClone(row.moduleData ?? {}),
    achievementsClaimed: [...(row.achievementsClaimed ?? [])],
    dailyLastDay: row.dailyLastDay ?? -1,
    dailyStreak: row.dailyStreak ?? 0,
  };
}

/** Fields of a brand new character row (the rest starts at its column default). */
export type NewCharacter = Pick<
  Character,
  | "accountId"
  | "name"
  | "characterIndex"
  | "appearance"
  | "inventorySlots"
  | "warehouseSlots"
  | "mapId"
  | "posX"
  | "posY"
  | "posZ"
  | "rotY"
>;

/**
 * Characters and everything saved with them (pets, items, quests). A profile is loaded whole when its player joins
 * and written back whole (write-behind) by the world room, its only writer while the player is online.
 */
export const PlayerRepository = {
  async loadByAccount(accountId: number): Promise<PlayerProfile | null> {
    const row = await characters().findOne({ where: { accountId } });
    if (!row) return null;
    const profile = new PlayerProfile(toModel(row));
    for (const id of row.dexSeen ?? []) profile.dexSeen.add(id);
    for (const id of row.dexCaught ?? []) profile.dexCaught.add(id);
    const blocks = await db()
      .getRepository(Block)
      .find({ where: { characterId: row.id } });
    for (const block of blocks) profile.blocked.add(block.blockedId);
    const membership = await db()
      .getRepository(GuildMember)
      .findOne({ where: { characterId: row.id } });
    const guild = membership
      ? await db()
          .getRepository(Guild)
          .findOne({ where: { id: membership.guildId }, select: { id: true, name: true, tag: true } })
      : null;
    profile.setGuild(guild ? { id: guild.id, name: guild.name, tag: guild.tag } : null);
    const [pets, items, quests] = await Promise.all([
      db()
        .getRepository(PetInstance)
        .find({ where: { characterId: row.id } }),
      db()
        .getRepository(InventoryItem)
        .find({ where: { characterId: row.id } }),
      db()
        .getRepository(CharacterQuest)
        .find({ where: { characterId: row.id } }),
    ]);
    for (const quest of quests) {
      profile.quests.set(quest.questId, {
        status: quest.status,
        progress: [...quest.progress],
        completions: quest.completions,
      });
    }
    for (const pet of pets) {
      profile.pets.set(pet.id, {
        id: pet.id,
        speciesId: pet.speciesId,
        nickname: pet.nickname,
        level: pet.level,
        exp: pet.exp,
        hp: pet.hp,
        mp: pet.mp,
        location: pet.location,
        slot: pet.slot,
        caughtMapId: pet.caughtMapId,
        nature: pet.nature,
        ivHp: pet.ivHp,
        ivDamage: pet.ivDamage,
        ivDefense: pet.ivDefense,
        shiny: pet.shiny,
        heldItemId: pet.heldItemId,
      });
    }
    for (const item of items) profile.container(item.container).set(item.itemId, item.quantity);
    return profile;
  },

  hasCharacter(accountId: number): Promise<boolean> {
    return characters().exists({ where: { accountId } });
  },

  /** Character names are unique regardless of case. */
  nameTaken(name: string): Promise<boolean> {
    return characters().createQueryBuilder("c").where("LOWER(c.name) = LOWER(:name)", { name }).getExists();
  },

  /** Case-insensitive lookup by character name. */
  findByName(name: string): Promise<Character | null> {
    return characters().createQueryBuilder("c").where("LOWER(c.name) = LOWER(:name)", { name }).getOne();
  },

  /** Characters whose name contains `fragment` (operator lookup; LIKE wildcards and escapes are stripped). */
  searchByName(fragment: string, limit: number): Promise<Character[]> {
    return characters()
      .createQueryBuilder("c")
      .where("LOWER(c.name) LIKE LOWER(:pattern)", { pattern: `%${fragment.replace(/[%_\\]/g, "")}%` })
      .limit(limit)
      .getMany();
  },

  findById(id: number): Promise<Character | null> {
    return characters().findOneBy({ id });
  },

  /** Ids, names, levels, accounts and last online time of several characters (friends, guild members, blocks). */
  findSummaries(ids: number[]): Promise<Pick<Character, "id" | "name" | "level" | "accountId" | "lastSeenAt">[]> {
    if (!ids.length) return Promise.resolve([]);
    return characters().find({
      where: { id: In(ids) },
      select: { id: true, name: true, level: true, accountId: true, lastSeenAt: true },
    });
  },

  /** Stamps "online now" on characters (join, periodic save, leave): friends see when an offline tamer was last on. */
  async markSeen(characterIds: number[], at = new Date()): Promise<void> {
    if (!characterIds.length) return;
    await characters()
      .createQueryBuilder()
      .update(Character)
      .set({ lastSeenAt: at })
      .where({ id: In(characterIds) })
      .execute();
  },

  /** The account that owns a character, or null. */
  async accountOf(characterId: number): Promise<number | null> {
    const row = await characters().findOne({ where: { id: characterId }, select: { id: true, accountId: true } });
    return row?.accountId ?? null;
  },

  /** Saved state of one game module for the account's character ({} when none). */
  async moduleStateOf(accountId: number, moduleName: string): Promise<Record<string, unknown>> {
    const row = await characters().findOne({ where: { accountId }, select: { id: true, moduleData: true } });
    return (row?.moduleData?.[moduleName] as Record<string, unknown> | undefined) ?? {};
  },

  /**
   * Characters ranked by a number a game module saves (moduleData[moduleName][key]), highest first, ties by
   * character id; banned accounts are left out. For a module's best-of lists (killStreak: best streaks).
   */
  async moduleTop(
    moduleName: string,
    key: string,
    limit: number,
  ): Promise<{ name: string; characterIndex: number; value: number }[]> {
    const path = `$.${jsonPathKey(moduleName)}.${jsonPathKey(key)}`;
    const rows: { name: string; characterIndex: number; value: number | string }[] = await db().query(
      "SELECT c.name, c.characterIndex, JSON_EXTRACT(c.moduleData, ?) + 0 AS value FROM characters c " +
        "WHERE JSON_TYPE(JSON_EXTRACT(c.moduleData, ?)) IN ('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL') " +
        "AND NOT EXISTS (SELECT 1 FROM accounts a " +
        "WHERE a.id = c.accountId AND a.banned = 1 AND (a.bannedUntil IS NULL OR a.bannedUntil > ?)) " +
        "ORDER BY value DESC, c.id ASC LIMIT ?",
      [path, path, new Date(), Math.max(1, Math.min(100, Math.floor(limit)))],
    );
    return rows.map(row => ({ name: row.name, characterIndex: Number(row.characterIndex), value: Number(row.value) }));
  },

  /** Sets the saved gold of a character (a purchase paid inside a transaction). */
  async setGold(characterId: number, gold: number): Promise<void> {
    await characters().update({ id: characterId }, { gold });
  },

  async characterIdsOf(accountId: number): Promise<number[]> {
    const rows = await characters().find({ where: { accountId }, select: { id: true } });
    return rows.map(row => row.id);
  },

  /** Inserts the character row of a new tamer. */
  insertCharacter(fields: NewCharacter): Promise<Character> {
    return characters().save(
      characters().create({
        ...fields,
        level: 1,
        exp: 0,
        gold: 0,
        pendingSpawnId: null,
        dexSeen: [],
        dexCaught: [],
        dexCaughtCount: 0,
        dexRewardsClaimed: 0,
        statCaptures: 0,
        statDefeats: 0,
        statDuelWins: 0,
        statDuelLosses: 0,
        achievementsClaimed: [],
        dailyLastDay: -1,
        dailyStreak: 0,
        moduleData: {},
      }),
    );
  },

  /** A profile for a freshly inserted character row. */
  profileOf(row: Character): PlayerProfile {
    return new PlayerProfile(toModel(row));
  },

  /** Account purge: pets, items and quests of the characters (the character rows go last). */
  async purgeCharacterData(characterIds: number[]): Promise<void> {
    const ids = In(characterIds);
    await db().delete(PetInstance, { characterId: ids });
    await db().delete(InventoryItem, { characterId: ids });
    await db().delete(CharacterQuest, { characterId: ids });
  },

  async deleteCharacters(characterIds: number[]): Promise<void> {
    await db().delete(Character, { id: In(characterIds) });
  },

  /** Writes the whole profile in one transaction. Safe to call repeatedly. */
  save(profile: PlayerProfile): Promise<void> {
    return PlayerRepository.saveMany([profile]);
  },

  /**
   * Writes several profiles in ONE transaction (trades: both sides or neither), plus the optional `extra` writes
   * (repository calls made inside it join the same transaction). Saves of the same profile are queued, never
   * concurrent.
   */
  saveMany(profiles: PlayerProfile[], extra?: () => Promise<void>): Promise<void> {
    const run = async () => {
      const snapshots = profiles.map(snapshot);
      for (const profile of profiles) profile.dirty = false;
      try {
        await transaction(async () => {
          for (const snap of snapshots) await writeSnapshot(snap);
          // Rows that must change with the profiles (mail sent / claimed): all or nothing.
          if (extra) await extra();
        });
        snapshots.forEach((snap, i) => {
          const profile = profiles[i];
          for (const id of snap.removed) profile.removedPetIds.delete(id);
          for (const id of snap.removedQuests) if (!profile.quests.has(id)) profile.removedQuestIds.delete(id);
        });
      } catch (error) {
        for (const profile of profiles) profile.dirty = true; // retried on the next flush
        throw error;
      }
    };
    const prior = Promise.all(profiles.map(profile => profile.saveChain));
    const job = prior.then(run, run);
    for (const profile of profiles) profile.saveChain = job.catch(() => undefined);
    return job;
  },
};

interface Snapshot {
  character: PlayerProfile["character"];
  dexSeen: number[];
  dexCaught: number[];
  pets: PetModel[];
  removed: string[];
  items: { characterId: number; container: "bag" | "warehouse"; itemId: string; quantity: number }[];
  quests: {
    characterId: number;
    questId: string;
    status: "active" | "completed";
    progress: number[];
    completions: number;
  }[];
  removedQuests: string[];
}

/** Copies the values to write, so later in-memory changes do not leak into this save. */
function snapshot(profile: PlayerProfile): Snapshot {
  const character = {
    ...profile.character,
    achievementsClaimed: [...profile.character.achievementsClaimed],
    moduleData: structuredClone(profile.character.moduleData),
  };
  const id = character.id;
  return {
    character,
    dexSeen: [...profile.dexSeen],
    dexCaught: [...profile.dexCaught],
    pets: [...profile.pets.values()].map(pet => ({ ...pet })),
    removed: [...profile.removedPetIds],
    items: [
      ...[...profile.bag].map(([itemId, quantity]) => ({
        characterId: id,
        container: "bag" as const,
        itemId,
        quantity,
      })),
      ...[...profile.warehouse].map(([itemId, quantity]) => ({
        characterId: id,
        container: "warehouse" as const,
        itemId,
        quantity,
      })),
    ],
    removedQuests: [...profile.removedQuestIds],
    quests: [...profile.quests].map(([questId, quest]) => ({
      characterId: id,
      questId,
      status: quest.status,
      progress: [...quest.progress],
      completions: quest.completions,
    })),
  };
}

async function writeSnapshot({ character, dexSeen, dexCaught, pets, removed, items, quests, removedQuests }: Snapshot) {
  const id = character.id;
  await db()
    .getRepository(Character)
    .update(
      { id },
      {
        level: character.level,
        exp: character.exp,
        gold: character.gold,
        characterIndex: character.characterIndex,
        inventorySlots: character.inventorySlots,
        warehouseSlots: character.warehouseSlots,
        mapId: character.mapId,
        posX: character.posX,
        posY: character.posY,
        posZ: character.posZ,
        rotY: character.rotY,
        pendingSpawnId: character.pendingSpawnId,
        dexSeen,
        dexCaught,
        dexCaughtCount: dexCaught.length,
        dexRewardsClaimed: character.dexRewardsClaimed,
        statCaptures: character.statCaptures,
        statDefeats: character.statDefeats,
        statDuelWins: character.statDuelWins,
        statDuelLosses: character.statDuelLosses,
        achievementsClaimed: [...character.achievementsClaimed],
        dailyLastDay: character.dailyLastDay,
        dailyStreak: character.dailyStreak,
        moduleData: character.moduleData as never,
      },
    );
  // characterId in the condition: a pet traded away is deleted only while it is still ours.
  if (removed.length)
    await db()
      .getRepository(PetInstance)
      .delete({ id: In(removed), characterId: id });
  if (pets.length) {
    const rows = pets.map(pet => ({
      id: pet.id,
      characterId: id,
      speciesId: pet.speciesId,
      nickname: pet.nickname,
      level: pet.level,
      exp: pet.exp,
      hp: pet.hp,
      mp: pet.mp,
      location: pet.location,
      slot: pet.slot,
      caughtMapId: pet.caughtMapId,
      nature: pet.nature,
      ivHp: pet.ivHp,
      ivDamage: pet.ivDamage,
      ivDefense: pet.ivDefense,
      shiny: pet.shiny,
      heldItemId: pet.heldItemId,
    }));
    await upsertRows(PetInstance, rows, ["id"]);
  }
  await db().getRepository(InventoryItem).delete({ characterId: id });
  if (items.length) await db().getRepository(InventoryItem).insert(items);
  // Upsert (not delete + insert): quest rows are few, but a tamer may keep hundreds of completed ones.
  if (removedQuests.length) {
    await db()
      .getRepository(CharacterQuest)
      .delete({ characterId: id, questId: In(removedQuests) });
  }
  await upsertRows(CharacterQuest, quests, ["characterId", "questId"]);
}
