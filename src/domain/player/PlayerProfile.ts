import crypto from "node:crypto";
import type { GameData } from "../catalog/GameData.js";
import { expToNext } from "../rules/ExpRules.js";
import { statsOf, type Individuality } from "../catalog/traits.js";
import type { TamerAppearance } from "./TamerAppearance.js";
/** Where an owned pet is: in the party (summonable) or in storage. */
export type PetLocation = "party" | "storage";

/** The two item containers of a tamer. */
export type ItemContainer = "bag" | "warehouse";

export interface PetModel {
  id: string;
  speciesId: number;
  nickname: string;
  level: number;
  exp: number;
  hp: number;
  mp: number;
  location: PetLocation;
  slot: number;
  caughtMapId: string | null;
  nature: string;
  ivHp: number;
  ivDamage: number;
  ivDefense: number;
  shiny: boolean;
  heldItemId: string | null;
}

export interface CharacterModel {
  id: number;
  accountId: number;
  name: string;
  characterIndex: number;
  appearance: TamerAppearance;
  level: number;
  exp: number;
  gold: number;
  inventorySlots: number;
  warehouseSlots: number;
  mapId: string;
  posX: number;
  posY: number;
  posZ: number;
  rotY: number;
  pendingSpawnId: string | null;
  dexRewardsClaimed: number;
  statCaptures: number;
  statDefeats: number;
  statDuelWins: number;
  statDuelLosses: number;
  achievementsClaimed: string[];
  /** Saved state of game modules, by module name. */
  moduleData: Record<string, Record<string, unknown>>;
  dailyLastDay: number;
  dailyStreak: number;
}

export interface PetDto {
  uid: string;
  speciesId: number;
  nickname: string;
  level: number;
  exp: number;
  expToNext: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  location: PetLocation;
  slot: number;
  /** Species it can evolve into right now (level reached; an item may still be needed). */
  canEvolveTo: number[];
  nature: string;
  ivs: { hp: number; damage: number; defense: number };
  shiny: boolean;
  heldItemId: string | null;
  damage: number;
  defense: number;
  moveSpeed: number;
}

export interface ItemStackDto {
  itemId: string;
  quantity: number;
}

export interface QuestState {
  status: "active" | "completed";
  progress: number[];
  completions: number;
}
export interface QuestDto extends QuestState {
  questId: string;
}

/** The guild a tamer belongs to, as shown on its profile and nameplate. */
export interface GuildBadge {
  id: number;
  name: string;
  tag: string;
}

export interface ProfileDto {
  character: {
    id: number;
    name: string;
    characterIndex: number;
    appearance: TamerAppearance;
    level: number;
    exp: number;
    expToNext: number;
    gold: number;
    mapId: string;
    inventorySlots: number;
    warehouseSlots: number;
  };
  party: PetDto[];
  storage: PetDto[];
  bag: ItemStackDto[];
  warehouse: ItemStackDto[];
  quests: QuestDto[];
  dex: { seen: number[]; caught: number[]; rewardsClaimed: number };
  stats: { captures: number; defeats: number; duelWins: number; duelLosses: number };
  achievements: { claimed: string[] };
  daily: { lastDay: number; streak: number };
  /** Null when the tamer is in no guild. */
  guild: GuildBadge | null;
}

/**
 * In-memory copy of a player while they are online. The world room is the
 * only writer; PlayerRepository flushes it (write-behind) on an interval,
 * after important events and on leave.
 */
export class PlayerProfile {
  readonly pets = new Map<string, PetModel>();
  readonly bag = new Map<string, number>();
  readonly warehouse = new Map<string, number>();
  readonly quests = new Map<string, QuestState>();
  readonly removedQuestIds = new Set<string>();
  readonly removedPetIds = new Set<string>();
  /** Character ids this tamer blocked (stored in the blocks table, not saved with the profile). */
  readonly blocked = new Set<number>();
  /** Guild of this tamer (guild_members table, kept live by GuildService controls); see setGuild. */
  guildId: number | null = null;
  /** Name and tag of that guild ("" when none): profile DTO and the nameplate (NetEntity.guildName / guildTag). */
  guildName = "";
  guildTag = "";
  readonly dexSeen = new Set<number>();
  readonly dexCaught = new Set<number>();
  dirty = false;
  /** Tail of this profile's save queue (PlayerRepository serializes saves). */
  saveChain: Promise<unknown> = Promise.resolve();
  /** Set while a trade commits: periodic flushes must not save one side alone. */
  tradeLocked = false;

  constructor(readonly character: CharacterModel) {}

  markDirty() {
    this.dirty = true;
  }

  /** A module's saved state for this tamer (created empty). Call markDirty() after changing it. */
  moduleState(name: string): Record<string, unknown> {
    const data = this.character.moduleData;
    return (data[name] ??= {});
  }

  /** Marks a species as seen. True when it is a new dex entry. */
  see(speciesId: number) {
    if (this.dexSeen.has(speciesId)) return false;
    this.dexSeen.add(speciesId);
    this.markDirty();
    return true;
  }

  /** Marks a species as caught (and seen). True the first time. */
  registerCaught(speciesId: number) {
    this.dexSeen.add(speciesId);
    if (this.dexCaught.has(speciesId)) return false;
    this.dexCaught.add(speciesId);
    this.markDirty();
    return true;
  }

  /** Joins / leaves a guild in memory (the membership itself is stored by GuildService). */
  setGuild(guild: GuildBadge | null) {
    this.guildId = guild && guild.id > 0 ? guild.id : null;
    this.guildName = this.guildId ? guild!.name : "";
    this.guildTag = this.guildId ? guild!.tag : "";
  }

  /** The current guild, or null. */
  guild(): GuildBadge | null {
    return this.guildId ? { id: this.guildId, name: this.guildName, tag: this.guildTag } : null;
  }

  party(): PetModel[] {
    return [...this.pets.values()]
      .filter(pet => pet.location === "party")
      .sort((left, right) => left.slot - right.slot);
  }

  storage(): PetModel[] {
    return [...this.pets.values()]
      .filter(pet => pet.location === "storage")
      .sort((left, right) => left.slot - right.slot);
  }

  container(container: ItemContainer) {
    return container === "bag" ? this.bag : this.warehouse;
  }

  count(container: ItemContainer, itemId: string) {
    return this.container(container).get(itemId) ?? 0;
  }

  /** Slots used: each item uses ceil(qty / maxStacks) slots. */
  usedSlots(gd: GameData, container: ItemContainer, override?: { itemId: string; qty: number }) {
    let used = 0;
    for (const [id, qty] of this.container(container)) {
      const quantity = override && override.itemId === id ? override.qty : qty;
      used += Math.ceil(quantity / (gd.items.get(id)?.maxStacks ?? 99));
    }
    if (override && !this.container(container).has(override.itemId))
      used += Math.ceil(override.qty / (gd.items.get(override.itemId)?.maxStacks ?? 99));
    return used;
  }

  capacity(container: ItemContainer) {
    return container === "bag" ? this.character.inventorySlots : this.character.warehouseSlots;
  }

  canAdd(gd: GameData, container: ItemContainer, itemId: string, qty: number) {
    if (!gd.items.has(itemId) || qty <= 0) return false;
    const next = this.count(container, itemId) + qty;
    return this.usedSlots(gd, container, { itemId, qty: next }) <= this.capacity(container);
  }

  addItem(gd: GameData, container: ItemContainer, itemId: string, qty: number): boolean {
    if (!this.canAdd(gd, container, itemId, qty)) return false;
    this.container(container).set(itemId, this.count(container, itemId) + qty);
    this.markDirty();
    return true;
  }

  removeItem(container: ItemContainer, itemId: string, qty: number): boolean {
    const have = this.count(container, itemId);
    if (qty <= 0 || have < qty) return false;
    if (have === qty) this.container(container).delete(itemId);
    else this.container(container).set(itemId, have - qty);
    this.markDirty();
    return true;
  }

  /** Adds a new pet in the first free party slot, or in storage. Returns null when both are full. */
  addPet(
    gd: GameData,
    speciesId: number,
    level: number,
    mapId: string | null,
    ind: Individuality,
    hpFraction = 1,
  ): PetModel | null {
    const species = gd.species.get(speciesId);
    if (!species) return null;
    const cfg = gd.config.pets;
    const party = this.party();
    let location: PetLocation;
    let slot: number;
    if (party.length < cfg.maxPartySlots) {
      location = "party";
      slot = firstFree(
        party.map(pet => pet.slot),
        cfg.maxPartySlots,
      );
    } else {
      const storage = this.storage();
      if (storage.length >= cfg.maxStorageSlots) return null;
      location = "storage";
      slot = firstFree(
        storage.map(pet => pet.slot),
        cfg.maxStorageSlots,
      );
    }
    const st = statsOf(gd, species, level, ind);
    const pet: PetModel = {
      id: crypto.randomUUID(),
      speciesId,
      nickname: "",
      level,
      exp: 0,
      hp: Math.max(1, Math.round(st.maxHp * hpFraction)),
      mp: st.maxMp,
      location,
      slot,
      caughtMapId: mapId,
      nature: ind.nature,
      ivHp: ind.ivHp,
      ivDamage: ind.ivDamage,
      ivDefense: ind.ivDefense,
      shiny: ind.shiny,
      heldItemId: null,
    };
    this.pets.set(pet.id, pet);
    this.markDirty();
    return pet;
  }

  removePet(id: string) {
    if (this.pets.delete(id)) {
      this.removedPetIds.add(id);
      this.markDirty();
      return true;
    }
    return false;
  }

  toDto(gd: GameData): ProfileDto {
    const character = this.character;
    return {
      character: {
        id: character.id,
        name: character.name,
        characterIndex: character.characterIndex,
        appearance: { ...character.appearance },
        level: character.level,
        exp: character.exp,
        expToNext: expToNext(gd.config.tamer, character.level),
        gold: character.gold,
        mapId: character.mapId,
        inventorySlots: character.inventorySlots,
        warehouseSlots: character.warehouseSlots,
      },
      party: this.party().map(pet => petDto(gd, pet)),
      storage: this.storage().map(pet => petDto(gd, pet)),
      bag: [...this.bag].map(([itemId, quantity]) => ({ itemId, quantity })),
      warehouse: [...this.warehouse].map(([itemId, quantity]) => ({ itemId, quantity })),
      quests: [...this.quests].map(([questId, quest]) => ({ questId, ...quest, progress: [...quest.progress] })),
      dex: {
        seen: [...this.dexSeen].sort((left, right) => left - right),
        caught: [...this.dexCaught].sort((left, right) => left - right),
        rewardsClaimed: character.dexRewardsClaimed,
      },
      stats: {
        captures: character.statCaptures,
        defeats: character.statDefeats,
        duelWins: character.statDuelWins,
        duelLosses: character.statDuelLosses,
      },
      achievements: { claimed: [...character.achievementsClaimed] },
      daily: { lastDay: character.dailyLastDay, streak: character.dailyStreak },
      guild: this.guild(),
    };
  }
}

export function petDto(gd: GameData, pet: PetModel): PetDto {
  const sp = gd.species.get(pet.speciesId);
  const st = sp
    ? statsOf(gd, sp, pet.level, pet)
    : { maxHp: pet.hp, maxMp: pet.mp, damage: 0, defense: 0, moveSpeed: 0 };
  return {
    uid: pet.id,
    speciesId: pet.speciesId,
    nickname: pet.nickname,
    level: pet.level,
    exp: pet.exp,
    expToNext: sp ? expToNext(sp, pet.level) : 0,
    hp: pet.hp,
    maxHp: st.maxHp,
    mp: pet.mp,
    maxMp: st.maxMp,
    location: pet.location,
    slot: pet.slot,
    canEvolveTo: sp
      ? sp.evolutions.filter(evolution => pet.level >= evolution.level).map(evolution => evolution.toSpeciesId)
      : [],
    nature: pet.nature,
    ivs: { hp: pet.ivHp, damage: pet.ivDamage, defense: pet.ivDefense },
    shiny: pet.shiny,
    heldItemId: pet.heldItemId,
    damage: st.damage,
    defense: st.defense,
    moveSpeed: Math.round(st.moveSpeed * 100) / 100,
  };
}

function firstFree(used: number[], max: number) {
  const set = new Set(used);
  for (let i = 0; i < max; i++) if (!set.has(i)) return i;
  return used.length;
}
