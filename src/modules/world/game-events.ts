import type { ItemStackDto, PetModel } from "../../domain/player/PlayerProfile.js";
import type { PlayerSession, SummonedPet, WildPet } from "./runtime.js";
import { logger } from "../../shared/logging/logger.js";

/**
 * Everything the core simulation announces. Modules (and systems) subscribe with
 * `world.events.on(name, handler)` instead of being called from inside Combat,
 * Actions, Quests… so new features never need edits to the core.
 * Handlers run synchronously after the change; an exception in one is logged and
 * does not stop the others or the game.
 *
 * Offline twin: OfflineGameEvents (Assets/MonsterTaming/Core/Backend/Offline/OfflineWorld.Events.cs), same events
 * raised at the same places. A module that needs an event of its own can add it to this map from its own file
 * (TypeScript module augmentation: `declare module "../modules/world/game-events.js" { interface GameEventMap {…} }`).
 */
export interface GameEventMap {
  /** The player is in the world (profile loaded, entity spawned). */
  playerJoined: { s: PlayerSession };
  /** Leaving (map change, logout, kick) — before the final save. */
  playerLeft: { s: PlayerSession };
  /** A skill went off (after cooldown / mana checks). */
  skillCast: { caster: SummonedPet | WildPet; skillId: string; targetId: string | null };
  /** Damage landed (hits, damage over time). `absorbed` = taken by a shield. */
  damaged: {
    target: SummonedPet | WildPet;
    source: SummonedPet | WildPet | null;
    amount: number;
    crit: boolean;
    absorbed: number;
  };
  /** A fighter reached 0 HP (wild pet defeated or player pet fainted). */
  fainted: { target: SummonedPet | WildPet; killer: SummonedPet | WildPet | null };
  /** A defeated wild pet stays down to be captured (only `by`'s group may capture it when capture.downedReserved). */
  wildDowned: { wild: WildPet; by: PlayerSession | null };
  /** A wild pet was defeated by a player's pet; `sharers` = who got rewards. */
  wildDefeated: { wild: WildPet; killer: SummonedPet; sharers: PlayerSession[] };
  /** Rewards of one sharer, after they were applied. */
  /** petExp = the pet out's part; pets = every pet's part (combat.expSplit). */
  rewarded: {
    s: PlayerSession;
    wild: WildPet;
    petExp: number;
    tamerExp: number;
    gold: number;
    pets: { uid: string; exp: number; level: number; levelUp: boolean }[];
  };
  captured: { s: PlayerSession; wild: WildPet; pet: PetModel | null };
  captureFailed: { s: PlayerSession; wild: WildPet; chance: number };
  tamerLevelUp: { s: PlayerSession; level: number };
  petLevelUp: { s: PlayerSession; pet: PetModel; level: number };
  /**
   * Items put in the bag by the simulation: "loot", "quest:<id>", and every reward paid through world.rewards
   * ("daily", "achievement:<id>", "dex:<milestone>", "<module>:<what>"). `source` says from what.
   */
  itemsGained: { s: PlayerSession; items: { itemId: string; quantity: number }[]; source: string };
  questCompleted: { s: PlayerSession; questId: string };
  duelEnded: { winner: PlayerSession | null; loser: PlayerSession | null; reason: string };
  /** An item of the bag was used on a pet (useItem: Heal, Mana or Revive). */
  itemUsed: { s: PlayerSession; itemId: string; pet: PetModel };
  /** A pet evolved (`pet.speciesId` is already the new species). */
  evolved: { s: PlayerSession; pet: PetModel; fromSpeciesId: number; toSpeciesId: number };
  /** Bought at a map shop; `gold` = gold spent. */
  shopBought: { s: PlayerSession; shopId: string; itemId: string; quantity: number; gold: number };
  /** Sold to a map shop; `gold` = gold earned. */
  shopSold: { s: PlayerSession; shopId: string; itemId: string; quantity: number; gold: number };
  /** The party was restored at a healer (map healer, Req.Heal). */
  healed: { s: PlayerSession; healerId: string };
  /** The daily login reward was claimed (`streak` after claiming). */
  dailyClaimed: { s: PlayerSession; streak: number; gold: number; items: ItemStackDto[] };
  achievementClaimed: { s: PlayerSession; achievementId: string; gold: number; items: ItemStackDto[] };
  /** A Monsterdex milestone was claimed (`milestone` = its index in config.dex.milestones). */
  dexClaimed: { s: PlayerSession; milestone: number; gold: number; items: ItemStackDto[] };
  /** First time this tamer owns a species (capture, evolution, trade, a granted pet): a new caught dex entry. */
  dexNew: { s: PlayerSession; speciesId: number };
  /** A pet given by world.rewards.grantPet (summons, gifts…); `source` says from what. Captures send `captured`. */
  petGained: { s: PlayerSession; pet: PetModel; source: string };
  /**
   * Mission (activity) points earned, announced by the missions module; the season module turns them into season
   * exp. `source` = the mission that paid them.
   */
  missionPoints: { s: PlayerSession; points: number; source: string };
}

export type GameEventName = keyof GameEventMap;
type Handler<K extends GameEventName> = (event: GameEventMap[K]) => void;
/** The handlers of one event; `on` and `emit` keep each set to its own event type. */
type HandlerSet = Set<Handler<never>>;

export class GameEvents {
  private readonly handlers = new Map<GameEventName, HandlerSet>();

  /** Subscribes; returns the unsubscribe function. */
  on<K extends GameEventName>(name: K, handler: Handler<K>): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(handler);
    return () => {
      set!.delete(handler);
    };
  }

  emit<K extends GameEventName>(name: K, event: GameEventMap[K]) {
    const set = this.handlers.get(name);
    if (!set) return;
    for (const handler of set as Set<Handler<K>>) {
      try {
        handler(event);
      } catch (err) {
        logger.error(`game event '${name}' handler failed`, err);
      }
    }
  }

  has(name: GameEventName) {
    return (this.handlers.get(name)?.size ?? 0) > 0;
  }
}
