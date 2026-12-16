import { rollIndividuality, type Individuality } from "../../../domain/catalog/traits.js";
import { petDto, type ItemStackDto, type PetDto, type PetModel } from "../../../domain/player/PlayerProfile.js";
import { addExp } from "../../../domain/rules/ExpRules.js";
import { logger } from "../../../shared/logging/logger.js";
import type { MailTemplate } from "../../../infrastructure/database/entities/Mail.js";
import { sendSystemMail, systemMailText } from "../../mail/mail.service.js";
import type { PlayerSession } from "../runtime.js";
import type { World } from "../world.js";

/** A reward: gold, items for the bag and tamer exp; every part is optional. Same shape as RewardDef in C#. */
export interface Reward {
  gold?: number;
  items?: readonly ItemStackDto[];
  tamerExp?: number;
}

/**
 * What happens to the part of a reward that does not fit (bag slots, economy.maxGold):
 * - "fail": nothing is given; grant() answers GOLD_CAP or CONTAINER_FULL. For claims: the player makes room and
 *   claims again.
 * - "mail": what fits is given, the rest arrives as one system mail. For grants nobody is waiting on (rollovers,
 *   jobs). It needs the mail feature: with config.features.mail off it acts as "fail" (offline too: no mailbox).
 */
export type RewardOverflow = "fail" | "mail";

export interface GrantOptions {
  /** What paid it: the itemsGained source and the overflow mail's tag ("missions:daily", "season:12:premium"). */
  source: string;
  /** Default "fail". */
  overflow?: RewardOverflow;
  /**
   * Header of the overflow mail (defaults: the "reward_overflow" system mail, from "Postmaster", subject "Reward (bag
   * full)"). Your own subject / body are shown as written; add `template` (a key and its parameters) to let clients
   * show it in the player's language (texts mail_<key>_subject / mail_<key>_body).
   */
  mail?: { from?: string; subject?: string; body?: string; template?: MailTemplate | null };
}

/** What a grant gave. */
export interface Granted {
  /** Gold put on the character. */
  gold: number;
  /** Items put in the bag. */
  items: ItemStackDto[];
  /** What went to the mailbox instead (overflow "mail"); null when everything fit. */
  mailed: { gold: number; items: ItemStackDto[] } | null;
  tamerExp: number;
  /** The tamer's level afterwards, and whether the exp raised it. */
  tamerLevel: number;
  tamerLevelUp: boolean;
}

export type GrantError = "INVALID" | "UNKNOWN_ITEM" | "GOLD_CAP" | "CONTAINER_FULL";

/** BAG_MAX: the bag already has config.inventory.maxSlots slots. */
export type BagSlotsResult = { slots: number; added: number } | { error: "INVALID" | "BAG_MAX" };
export type GrantResult = Granted | { error: GrantError };

export interface PetGrantOptions {
  /** What gave it ("summon:egg_rare"): the petGained source. */
  source: string;
  /** Traits of the new pet; rolled like a wild spawn's (nature, IVs, shiny chance) when absent. */
  ind?: Individuality;
  /** HP it starts with, as a fraction of its max HP (default 1 = full). */
  hpFraction?: number;
  /** Stored as the map it was obtained on (default: this map). */
  mapId?: string | null;
}

export type PetGrantError = "INVALID" | "UNKNOWN_SPECIES" | "STORAGE_FULL";
export type PetGrantResult = { pet: PetModel; dto: PetDto; newEntry: boolean } | { error: PetGrantError };

const isAmount = (value: number) => Number.isSafeInteger(value) && value >= 0;

/**
 * Pays rewards and gives pets with the rules every payout follows (world.rewards): gold capped at economy.maxGold,
 * items limited by the bag's slots (all or nothing, or the rest mailed), tamer exp with level ups, and new pets
 * placed like a capture's. Daily rewards, achievements and Monsterdex milestones pay through it, and so should every
 * module. Offline twin: OfflineWorld.GrantReward / GrantPet (OfflineWorld.Rewards.cs).
 */
export class RewardSystem {
  constructor(private readonly world: World) {}

  /** The error grant() would answer with overflow "fail" (GOLD_CAP, CONTAINER_FULL…), or null when it fits. */
  check(session: PlayerSession, reward: Reward): GrantError | null {
    const invalid = this.invalid(reward);
    if (invalid) return invalid;
    const character = session.profile.character;
    if (character.gold + (reward.gold ?? 0) > this.world.cfg.economy.maxGold) return "GOLD_CAP";
    return this.fits(session, reward.items ?? []) ? null : "CONTAINER_FULL";
  }

  /**
   * Gives a reward: gold, then items (bag), then tamer exp. Queues the profile push and marks the profile dirty
   * (answer `saveNow: true` to save at once), then announces `itemsGained` (source) and `tamerLevelUp`.
   */
  grant(session: PlayerSession, reward: Reward, options: GrantOptions): GrantResult {
    const invalid = this.invalid(reward);
    if (invalid) return { error: invalid };
    const gd = this.world.gd;
    const profile = session.profile;
    const character = profile.character;
    const gold = reward.gold ?? 0;
    const tamerExp = reward.tamerExp ?? 0;
    const items = reward.items ?? [];
    const maxGold = this.world.cfg.economy.maxGold;
    const mail = options.overflow === "mail" && this.world.cfg.features.mail;
    if (!mail) {
      if (character.gold + gold > maxGold) return { error: "GOLD_CAP" };
      if (!this.fits(session, items)) return { error: "CONTAINER_FULL" };
    }

    const given: ItemStackDto[] = [];
    const mailedItems: ItemStackDto[] = [];
    for (const it of items) {
      // Checked above when it must all fit; in mail mode a stack that does not fit is mailed whole.
      if (profile.addItem(gd, "bag", it.itemId, it.quantity)) given.push({ itemId: it.itemId, quantity: it.quantity });
      else mailedItems.push({ itemId: it.itemId, quantity: it.quantity });
    }
    const goldIn = mail ? Math.max(0, Math.min(gold, maxGold - character.gold)) : gold;
    character.gold += goldIn;
    const level = { level: character.level, exp: character.exp };
    const ups = addExp(gd.config.tamer, level, tamerExp);
    character.level = level.level;
    character.exp = level.exp;
    if (ups > 0) session.tamer.net.level = character.level;
    profile.markDirty();
    this.world.net.profileChanged(session);

    const mailedGold = gold - goldIn;
    const mailed = mailedGold > 0 || mailedItems.length > 0 ? { gold: mailedGold, items: mailedItems } : null;
    if (mailed) this.mailOverflow(session, mailed, options);
    if (given.length) this.world.events.emit("itemsGained", { s: session, items: given, source: options.source });
    if (ups > 0) this.world.events.emit("tamerLevelUp", { s: session, level: character.level });
    return { gold: goldIn, items: given, mailed, tamerExp, tamerLevel: character.level, tamerLevelUp: ups > 0 };
  }

  /**
   * A bag upgrade: adds `slots` bag slots, up to config.inventory.maxSlots (the rest is not given). BAG_MAX when the
   * bag is already that big. Saved with the character; queues the profile push. Offline twin: OfflineWorld.AddBagSlots.
   */
  addBagSlots(session: PlayerSession, slots: number): BagSlotsResult {
    if (!Number.isSafeInteger(slots) || slots <= 0) return { error: "INVALID" };
    const cfg = this.world.cfg.inventory;
    const character = session.profile.character;
    const max = Math.max(cfg.initialSlots, cfg.maxSlots);
    const added = Math.min(slots, max - character.inventorySlots);
    if (added <= 0) return { error: "BAG_MAX" };
    character.inventorySlots += added;
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return { slots: character.inventorySlots, added };
  }

  /** Free places for new pets: empty party slots plus empty storage slots. */
  petRoom(session: PlayerSession): number {
    const cfg = this.world.cfg.pets;
    const profile = session.profile;
    return (
      Math.max(0, cfg.maxPartySlots - profile.party().length) +
      Math.max(0, cfg.maxStorageSlots - profile.storage().length)
    );
  }

  /**
   * Gives a new pet as a capture does: traits rolled (or given), the first free party slot else storage, caught in
   * the Monsterdex (dex push, `dexNew`), then `petGained`. Not a capture: statCaptures and quests do not count it.
   * STORAGE_FULL when there is no room; to give several, check petRoom() before spending anything.
   */
  grantPet(session: PlayerSession, speciesId: number, level: number, options: PetGrantOptions): PetGrantResult {
    const gd = this.world.gd;
    const species = gd.species.get(speciesId);
    if (!species) return { error: "UNKNOWN_SPECIES" };
    const fraction = options.hpFraction ?? 1;
    if (!Number.isInteger(level) || level < 1 || !(fraction > 0)) return { error: "INVALID" };
    if (this.petRoom(session) < 1) return { error: "STORAGE_FULL" };
    const profile = session.profile;
    const ind = options.ind ?? rollIndividuality(gd, this.world.rng);
    const mapId = options.mapId === undefined ? this.world.map.id : options.mapId;
    const pet = profile.addPet(gd, species.id, Math.min(level, species.maxLevel), mapId, ind, Math.min(1, fraction));
    if (!pet) return { error: "STORAGE_FULL" };
    const newEntry = !profile.dexCaught.has(species.id);
    this.world.dex.caught(session, species.id);
    this.world.net.profileChanged(session);
    this.world.events.emit("petGained", { s: session, pet, source: options.source });
    return { pet, dto: petDto(gd, pet), newEntry };
  }

  private invalid(reward: Reward): GrantError | null {
    if (!isAmount(reward.gold ?? 0) || !isAmount(reward.tamerExp ?? 0)) return "INVALID";
    for (const it of reward.items ?? []) {
      if (!this.world.gd.items.has(it.itemId)) return "UNKNOWN_ITEM";
      if (!Number.isSafeInteger(it.quantity) || it.quantity <= 0) return "INVALID";
    }
    return null;
  }

  /** Whether all these items fit in the bag together (slot rules of PlayerProfile.canAdd). */
  private fits(session: PlayerSession, items: readonly ItemStackDto[]) {
    if (!items.length) return true;
    const gd = this.world.gd;
    const profile = session.profile;
    const bag = new Map(profile.bag);
    for (const it of items) bag.set(it.itemId, (bag.get(it.itemId) ?? 0) + it.quantity);
    let used = 0;
    for (const [id, quantity] of bag) used += Math.ceil(quantity / (gd.items.get(id)?.maxStacks ?? 99));
    return used <= profile.capacity("bag");
  }

  private mailOverflow(session: PlayerSession, mailed: { gold: number; items: ItemStackDto[] }, options: GrantOptions) {
    const own = options.mail;
    const fallback = systemMailText("reward_overflow");
    // A subject or body of its own is shown as written (translated only through its own template); else the mail is
    // the "reward_overflow" system mail, shown in the player's language.
    const custom = !!(own?.subject || own?.body);
    sendSystemMail(session.profile.character.id, {
      from: own?.from ?? fallback.from,
      subject: own?.subject || fallback.subject,
      body: own?.body ?? fallback.body,
      template: own?.template ?? (custom ? null : fallback.template),
      gold: mailed.gold,
      items: mailed.items,
    }).catch(error => logger.error(`reward overflow mail failed (${options.source})`, error));
  }
}
