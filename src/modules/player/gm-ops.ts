import type { GameData } from "../../domain/catalog/GameData.js";
import { rollIndividuality, statsOf } from "../../domain/catalog/traits.js";
import { defaultRng } from "../../domain/rules/Rng.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { ItemContainer, PlayerProfile } from "../../domain/player/PlayerProfile.js";

/**
 * Game Master changes to a tamer, as plain data: the operator panel sends one, and it is applied to the live profile
 * by the world room hosting the player (the client sees it at once) or to the saved profile when the player is
 * offline. Both paths run applyGmOp, so the result is the same. Inputs are checked by the panel's routes; this file
 * checks them against the game data.
 */
export type GmOp =
  | { op: "snapshot" }
  /** `save`: an online player is saved before the answer (store purchases: delivered means stored). */
  | { op: "grant"; gold: number; items: { itemId: string; quantity: number }[]; save?: boolean }
  | { op: "setGold"; gold: number }
  | { op: "takeItem"; container: ItemContainer; itemId: string; quantity: number }
  | { op: "setLevel"; level: number; exp: number }
  | { op: "rename"; name: string }
  | { op: "giveMonster"; speciesId: number; level: number; shiny: boolean }
  | { op: "editMonster"; petId: string; level?: number; nickname?: string }
  | { op: "removeMonster"; petId: string }
  | { op: "healMonsters" }
  | { op: "resetQuest"; questId: string | null }
  | { op: "teleport"; mapId: string; spawnId: string | null };

export type GmOpName = GmOp["op"];

export interface GmOpResult {
  /** One line for the panel's toast and the audit log. */
  summary: string;
  /** The pet the change created (giveMonster). */
  petId?: string;
  /** teleport: the tamer changes map (the room sends the client there). */
  travelTo?: string;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(value)));

/** What the operator panel shows of a tamer: the client's profile plus the fields only staff sees. */
export function gmProfileView(gd: GameData, profile: PlayerProfile) {
  const dto = profile.toDto(gd);
  const character = profile.character;
  const pets = (list: typeof dto.party) =>
    list.map(pet => ({
      ...pet,
      speciesName: gd.species.get(pet.speciesId)?.name || String(pet.speciesId),
      rarity: gd.species.get(pet.speciesId)?.rarity ?? "",
      caughtMapId: profile.pets.get(pet.uid)?.caughtMapId ?? null,
    }));
  return {
    character: {
      ...dto.character,
      mapName: gd.maps.get(character.mapId)?.def.name || character.mapId,
      pos: { x: character.posX, y: character.posY, z: character.posZ },
      maxLevel: gd.config.tamer.maxLevel,
      maxGold: gd.config.economy.maxGold,
      pendingSpawnId: character.pendingSpawnId,
    },
    party: pets(dto.party),
    storage: pets(dto.storage),
    bag: dto.bag,
    warehouse: dto.warehouse,
    quests: dto.quests.map(quest => ({ ...quest, name: gd.quests.get(quest.questId)?.name || quest.questId })),
    dex: { seen: dto.dex.seen.length, caught: dto.dex.caught.length, rewardsClaimed: dto.dex.rewardsClaimed },
    stats: dto.stats,
    achievements: dto.achievements.claimed.length,
    daily: dto.daily,
    guild: dto.guild,
    modules: Object.keys(character.moduleData ?? {}),
  };
}

export type GmProfileView = ReturnType<typeof gmProfileView>;

/** Restores a pet's HP / MP to the maximum of its level. */
function healPet(gd: GameData, profile: PlayerProfile, petId: string) {
  const pet = profile.pets.get(petId);
  const species = pet ? gd.species.get(pet.speciesId) : undefined;
  if (!pet || !species) return;
  const stats = statsOf(gd, species, pet.level, pet);
  pet.hp = stats.maxHp;
  pet.mp = stats.maxMp;
}

/** Applies one change to a profile (live or saved) and marks it dirty. Throws AppError on a refused change. */
export function applyGmOp(gd: GameData, profile: PlayerProfile, op: GmOp): GmOpResult {
  const character = profile.character;
  const maxGold = gd.config.economy.maxGold;
  switch (op.op) {
    case "snapshot":
      return { summary: "snapshot" };

    case "grant": {
      for (const item of op.items) if (!gd.items.has(item.itemId)) throw new AppError("UNKNOWN_ITEM");
      character.gold = Math.min(maxGold, character.gold + Math.max(0, op.gold));
      // Operator grants may exceed the bag slots.
      for (const item of op.items)
        profile.container("bag").set(item.itemId, profile.count("bag", item.itemId) + item.quantity);
      profile.markDirty();
      const parts = [op.gold > 0 ? `${op.gold} gold` : "", ...op.items.map(item => `${item.quantity}x ${item.itemId}`)];
      return { summary: "granted " + parts.filter(Boolean).join(", ") };
    }

    case "setGold":
      character.gold = clamp(op.gold, 0, maxGold);
      profile.markDirty();
      return { summary: `gold set to ${character.gold}` };

    case "takeItem": {
      const owned = profile.count(op.container, op.itemId);
      if (owned <= 0) throw new AppError("ITEM_NOT_OWNED");
      const taken = Math.min(owned, Math.max(1, Math.floor(op.quantity)));
      profile.removeItem(op.container, op.itemId, taken);
      profile.markDirty();
      return { summary: `took ${taken}x ${op.itemId} from the ${op.container}` };
    }

    case "setLevel":
      character.level = clamp(op.level, 1, gd.config.tamer.maxLevel);
      character.exp = Math.max(0, Math.floor(op.exp));
      profile.markDirty();
      return { summary: `level set to ${character.level} (${character.exp} exp)` };

    case "rename": {
      const before = character.name;
      character.name = op.name;
      profile.markDirty();
      return { summary: `renamed ${before} to ${op.name}` };
    }

    case "giveMonster": {
      const species = gd.species.get(op.speciesId);
      if (!species) throw new AppError("UNKNOWN_SPECIES");
      const individuality = { ...rollIndividuality(gd, defaultRng), shiny: op.shiny };
      const level = clamp(op.level, 1, species.maxLevel);
      const pet = profile.addPet(gd, species.id, level, null, individuality);
      if (!pet) throw new AppError("MONSTERS_FULL");
      profile.registerCaught(species.id);
      return { summary: `gave ${species.name || species.id} lv ${level}${op.shiny ? " (shiny)" : ""}`, petId: pet.id };
    }

    case "editMonster": {
      const pet = profile.pets.get(op.petId);
      const species = pet ? gd.species.get(pet.speciesId) : undefined;
      if (!pet || !species) throw new AppError("MONSTER_NOT_FOUND", 404);
      const changes: string[] = [];
      if (op.level !== undefined) {
        pet.level = clamp(op.level, 1, species.maxLevel);
        pet.exp = 0;
        healPet(gd, profile, pet.id);
        changes.push(`level ${pet.level}`);
      }
      if (op.nickname !== undefined) {
        pet.nickname = op.nickname.trim().slice(0, 24);
        changes.push(`nickname "${pet.nickname}"`);
      }
      profile.markDirty();
      return { summary: `${species.name || species.id}: ${changes.join(", ") || "no change"}` };
    }

    case "removeMonster": {
      const pet = profile.pets.get(op.petId);
      if (!pet) throw new AppError("MONSTER_NOT_FOUND", 404);
      if (profile.pets.size <= 1) throw new AppError("LAST_MONSTER");
      profile.removePet(pet.id);
      return { summary: `released ${gd.species.get(pet.speciesId)?.name || pet.speciesId} lv ${pet.level}` };
    }

    case "healMonsters":
      for (const id of profile.pets.keys()) healPet(gd, profile, id);
      profile.markDirty();
      return { summary: `healed ${profile.pets.size} monster(s)` };

    case "resetQuest": {
      const ids = op.questId ? [op.questId] : [...profile.quests.keys()];
      if (op.questId && !profile.quests.has(op.questId)) throw new AppError("QUEST_NOT_FOUND", 404);
      for (const id of ids) {
        profile.quests.delete(id);
        profile.removedQuestIds.add(id);
      }
      profile.markDirty();
      return { summary: op.questId ? `quest ${op.questId} reset` : `${ids.length} quest(s) reset` };
    }

    case "teleport": {
      const map = gd.maps.get(op.mapId);
      if (!map) throw new AppError("UNKNOWN_MAP");
      const spawn = map.spawnPoint(op.spawnId ?? undefined);
      const travel = character.mapId !== map.id;
      character.mapId = map.id;
      character.posX = spawn.x;
      character.posY = spawn.y;
      character.posZ = spawn.z;
      character.rotY = spawn.rot;
      character.pendingSpawnId = null;
      profile.markDirty();
      return {
        summary: `teleported to ${map.id}${op.spawnId ? " / " + op.spawnId : ""}`,
        ...(travel ? { travelTo: map.id } : {}),
      };
    }
  }
}
