import {
  type GameDataFile,
  type MapFile,
  type ElementDef,
  type ItemDef,
  type QuestDef,
  type SkillDef,
  type SpeciesDef,
  type DropTableDef,
  type StatusDef,
  type StoreProductDef,
} from "./types.js";
import { WalkGrid } from "./WalkGrid.js";
import { CUSTOM_EFFECTS, INSTANT_EFFECTS, MAX_STATUSES } from "../rules/EffectRules.js";

/** Every id used more than once in `list`, with how many times (mirror of GameCatalog.Duplicates in C#). */
function duplicates<T, K>(list: readonly T[], id: (item: T) => K): [K, number][] {
  const counts = new Map<K, number>();
  for (const item of list) counts.set(id(item), (counts.get(id(item)) ?? 0) + 1);
  return [...counts].filter(([, count]) => count > 1);
}

/** Hint for an unknown effect id: a custom effect must be registered in code on both sides. */
const customHint = (type: string) =>
  ` (a custom effect needs OfflineWorld.RegisterEffect("${type}") offline and registerEffect("${type}") on the server)`;

/** A body this close (m) under the top of what blocks a cell still counts as above it (feet resting on it). */
export const TOP_TOLERANCE = 0.3;
/** A body inside a blocked cell may step this far (m) to get out of it. */
export const ESCAPE_DISTANCE = 0.75;

/** config.movement.wallTopTolerance / wallEscapeDistance. */
export interface WallTolerances {
  topTolerance: number;
  escapeDistance: number;
}
const DEFAULT_WALLS: WallTolerances = { topTolerance: TOP_TOLERANCE, escapeDistance: ESCAPE_DISTANCE };

export class MapData {
  readonly walk: WalkGrid | null;
  /** Water a tamer may swim in (null = none baked). */
  readonly swim: WalkGrid | null;
  constructor(readonly def: MapFile) {
    this.walk = def.walkable ? WalkGrid.fromRle(def.walkable) : null;
    this.swim = def.swimmable ? WalkGrid.fromRle(def.swimmable) : null;
  }

  get id() {
    return this.def.id;
  }

  spawnPoint(id?: string) {
    const pts = this.def.spawnPoints;
    return (
      pts.find(point => point.id === id) ??
      pts.find(point => point.id === this.def.defaultSpawn) ??
      pts[0] ?? {
        id: "default",
        x: (this.def.bounds.minX + this.def.bounds.maxX) / 2,
        y: 0,
        z: (this.def.bounds.minZ + this.def.bounds.maxZ) / 2,
        rot: 0,
      }
    );
  }

  inBounds(x: number, z: number) {
    const bounds = this.def.bounds;
    return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
  }

  isWalkable(x: number, z: number) {
    if (!this.inBounds(x, z)) return false;
    return this.walk ? this.walk.isWalkable(x, z) : true;
  }

  /** Walkable, or water a tamer can swim in. */
  isPassable(x: number, z: number, canSwim: boolean) {
    if (this.isWalkable(x, z)) return true;
    return canSwim && !!this.swim && this.inBounds(x, z) && this.swim.isWalkable(x, z);
  }

  /**
   * Passable at height y: walkable / swimmable, or above the top of what blocks the cell (jumping or gliding over
   * a rock, standing on it). NaN y = on the ground (tops ignored).
   */
  isPassableAt(x: number, z: number, y: number, canSwim: boolean, topTolerance = TOP_TOLERANCE) {
    if (this.isPassable(x, z, canSwim)) return true;
    if (!this.walk || Number.isNaN(y) || !this.inBounds(x, z)) return false;
    const top = this.walk.topAt(x, z);
    return !Number.isNaN(top) && y >= top - topTolerance;
  }

  /**
   * Walks the segment a→b (heights ay→by) at half a cell. `ok` = every sample is passable. Otherwise `lastX/lastZ`
   * is the last free spot before the first blocked one, and `crossed` tells whether the segment comes out on free
   * ground past the blocked cells (going through a wall) rather than ending against them (brushing an edge).
   */
  segmentCheck(
    ax: number,
    az: number,
    ay: number,
    bx: number,
    bz: number,
    by: number,
    canSwim: boolean,
    walls: WallTolerances = DEFAULT_WALLS,
  ) {
    const result = { ok: true, lastX: bx, lastZ: bz, crossed: false };
    if (!this.walk) return result;
    const dx = bx - ax;
    const dz = bz - az;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.walk.cellSize * 0.5)));
    let lastX = ax;
    let lastZ = az;
    // Already inside a blocked cell (stood on a rock, an inexact top): stepping out of it is fine, for a short way
    // (thicker walls stay solid).
    let escape = this.isPassableAt(ax, az, ay, canSwim, walls.topTolerance) ? 0 : walls.escapeDistance;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = ax + dx * t;
      const z = az + dz * t;
      const free = this.isPassableAt(x, z, ay + (by - ay) * t, canSwim, walls.topTolerance);
      if (!free && escape > 0 && Math.hypot(x - ax, z - az) <= escape) {
        lastX = x;
        lastZ = z;
        continue;
      }
      if (free) escape = 0;
      if (free) {
        if (result.ok) {
          lastX = x;
          lastZ = z;
        } else {
          result.crossed = true;
        }
        continue;
      }
      result.ok = false;
    }
    if (!result.ok) {
      result.lastX = lastX;
      result.lastZ = lastZ;
      result.crossed &&= this.isPassableAt(bx, bz, by, canSwim, walls.topTolerance);
    }
    return result;
  }

  /** True when the straight segment a→b only crosses passable cells (sampled at half a cell). */
  segmentPassable(ax: number, az: number, bx: number, bz: number, canSwim: boolean) {
    if (!this.walk) return true;
    if (!canSwim || !this.swim) return this.walk.segmentWalkable(ax, az, bx, bz);
    const dx = bx - ax;
    const dz = bz - az;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.walk.cellSize * 0.5)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (!this.isPassable(ax + dx * t, az + dz * t, true)) return false;
    }
    return true;
  }

  inSafeZone(x: number, z: number) {
    for (const safeZone of this.def.safeZones) {
      const dx = safeZone.x - x;
      const dz = safeZone.z - z;
      if (dx * dx + dz * dz <= safeZone.radius * safeZone.radius) return true;
    }
    return false;
  }
}

/**
 * Immutable catalog loaded at boot. Rooms read from it; nothing writes to it.
 */
export class GameData {
  readonly species = new Map<number, SpeciesDef>();
  readonly skills = new Map<string, SkillDef>();
  readonly items = new Map<string, ItemDef>();
  readonly elements = new Map<string, ElementDef>();
  readonly maps = new Map<string, MapData>();
  readonly quests = new Map<string, QuestDef>();
  readonly dropTables = new Map<string, DropTableDef>();
  /** Buffs / debuffs by id, and their bit in NetEntity.status (catalog order). */
  readonly statuses = new Map<string, StatusDef>();
  readonly statusBits = new Map<string, number>();
  /** npc id → map ids where it stands (quest givers may exist on several maps). */
  readonly npcMaps = new Map<string, Set<string>>();
  /** Real-money store products by catalog id (Store Catalog asset). */
  readonly storeProducts = new Map<string, StoreProductDef>();

  constructor(
    readonly file: GameDataFile,
    maps: MapFile[],
  ) {
    for (const species of file.species) this.species.set(species.id, species);
    for (const skill of file.skills) this.skills.set(skill.id, skill);
    for (const i of file.items) this.items.set(i.id, i);
    for (const element of file.elements) this.elements.set(element.id, element);
    for (const map of maps) this.maps.set(map.id, new MapData(map));
    for (const quest of file.quests) this.quests.set(quest.id, quest);
    for (const t of file.dropTables) this.dropTables.set(t.id, t);
    for (const product of file.storeProducts) this.storeProducts.set(product.id, product);
    file.statuses.forEach((st, i) => {
      this.statuses.set(st.id, st);
      if (i < MAX_STATUSES) this.statusBits.set(st.id, 2 ** i);
    });
    for (const map of maps)
      for (const npc of map.npcs) {
        let set = this.npcMaps.get(npc.id);
        if (!set) this.npcMaps.set(npc.id, (set = new Set()));
        set.add(map.id);
      }
    this.validateReferences();
  }

  get config() {
    return this.file.config;
  }

  /** The basic attack of a species: its own, else config.combat.defaultBasicAttack (undefined = none). */
  basicAttackOf(species: SpeciesDef): SkillDef | undefined {
    const id = species.basicAttackId ?? this.config.combat.defaultBasicAttack;
    return id ? this.skills.get(id) : undefined;
  }

  private readonly passiveCache = new Map<number, SkillDef[]>();

  /**
   * Passive skills of a species at a level: the first combat.maxPassiveSlots passives (category "passive") it has
   * unlocked, in species order. Mirrors GameCatalog.PassivesOf (C#).
   */
  passivesOf(species: SpeciesDef, level: number): SkillDef[] {
    const key = species.id * 100000 + Math.max(0, Math.min(99999, level | 0));
    let list = this.passiveCache.get(key);
    if (!list) {
      list = [];
      const max = this.config.combat.maxPassiveSlots;
      for (const entry of species.skills) {
        if (list.length >= max) break;
        const skill = this.skills.get(entry.skillId);
        if (skill && skill.category === "passive" && entry.unlockLevel <= level) list.push(skill);
      }
      this.passiveCache.set(key, list);
    }
    return list;
  }

  /**
   * Chance that a defeated wild pet of this species stays down to be captured: its own, or capture.downedChance when it
   * has none (null or negative: PetData › Downed Chance -1). Mirrors GameCatalog.DownedChanceOf (C#).
   */
  downedChanceOf(species: SpeciesDef): number {
    if (!species.catchable) return 0;
    const own = species.downedChance;
    return own !== null && own >= 0 ? own : this.config.capture.downedChance;
  }

  /** Drop tables rolled for a wild pet: its species' tables, then its spawn spot's. */
  dropTablesFor(species: SpeciesDef, spotTableId: string | null): DropTableDef[] {
    const out: DropTableDef[] = [];
    for (const id of species.dropTableIds) {
      const t = this.dropTables.get(id);
      if (t) out.push(t);
    }
    if (spotTableId) {
      const t = this.dropTables.get(spotTableId);
      if (t) out.push(t);
    }
    return out;
  }

  private validateReferences() {
    const problems: string[] = [];
    // Ids must be unique: the lookups keep one entry per id, so a duplicate would silently hide the other one.
    const file = this.file;
    for (const [id, count] of duplicates(file.species, sp => sp.id))
      problems.push(`pet id ${id} is used by ${count} species: each PetData needs its own Pet Id`);
    for (const [id, count] of duplicates(file.skills, sk => sk.id))
      problems.push(`skill id '${id}' is used by ${count} skills: each SkillData needs its own Skill Id`);
    for (const [id, count] of duplicates(file.items, it => it.id))
      problems.push(`item id '${id}' is used by ${count} items: each ItemData needs its own Item Id`);
    for (const [id, count] of duplicates(file.quests, quest => quest.id))
      problems.push(`quest id '${id}' is used by ${count} quests: each QuestData needs its own Quest Id`);
    for (const [id, count] of duplicates(file.statuses, st => st.id))
      problems.push(`status id '${id}' is used by ${count} statuses: each StatusEffectData needs its own Status Id`);
    for (const [id, count] of duplicates(file.dropTables, t => t.id))
      problems.push(`drop table id '${id}' is used by ${count} drop tables: each DropTableData needs its own Table Id`);
    for (const [id, count] of duplicates(file.elements, el => el.id))
      problems.push(`element id '${id}' is used by ${count} elements`);
    for (const [id, count] of duplicates(file.storeProducts, product => product.id))
      problems.push(
        `store product id '${id}' is used by ${count} products: each Store Catalog product needs its own id`,
      );
    for (const [store, of] of [
      ["Google Play", (product: StoreProductDef) => product.googleId || product.id],
      ["App Store", (product: StoreProductDef) => product.appleId || product.id],
    ] as const)
      for (const [id, count] of duplicates(file.storeProducts, of))
        problems.push(`${store} product id '${id}' is used by ${count} store products`);
    for (const product of file.storeProducts) {
      if (product.gold <= 0 && product.items.length === 0)
        problems.push(`store product '${product.id}' grants nothing (no gold, no items)`);
      for (const it of product.items)
        if (!this.items.has(it.itemId)) problems.push(`store product '${product.id}': unknown item '${it.itemId}'`);
    }
    for (const sp of this.species.values()) {
      for (const sk of sp.skills)
        if (!this.skills.has(sk.skillId)) problems.push(`species ${sp.id}: unknown skill '${sk.skillId}'`);
      for (const el of sp.elements)
        if (!this.elements.has(el)) problems.push(`species ${sp.id}: unknown element '${el}'`);
      for (const drop of sp.drops)
        if (!this.items.has(drop.itemId)) problems.push(`species ${sp.id}: unknown drop item '${drop.itemId}'`);
    }
    for (const sk of this.skills.values()) {
      if (sk.elementId && !this.elements.has(sk.elementId))
        problems.push(`skill ${sk.id}: unknown element '${sk.elementId}'`);
      for (const effect of sk.effects)
        if (!this.isEffectType(effect.type))
          problems.push(`skill ${sk.id}: unknown effect or status '${effect.type}'` + customHint(effect.type));
      for (const trigger of sk.passive?.triggers ?? [])
        if (!this.isEffectType(trigger.effect.type))
          problems.push(
            `skill ${sk.id}: passive trigger '${trigger.on}' uses unknown effect '${trigger.effect.type}'` +
              customHint(trigger.effect.type),
          );
      for (const immune of sk.passive?.immune ?? [])
        if (!this.isEffectType(immune))
          problems.push(`skill ${sk.id}: passive immune to unknown effect or status '${immune}'`);
    }
    for (const st of this.file.statuses)
      if ((INSTANT_EFFECTS as readonly string[]).includes(st.id))
        problems.push(`status '${st.id}': that id is an instant effect, pick another one`);
    if (this.file.statuses.length > MAX_STATUSES)
      problems.push(
        `${this.file.statuses.length} statuses: at most ${MAX_STATUSES} (one bit each in NetEntity.status)`,
      );
    for (const sp of this.species.values()) {
      if (sp.basicAttackId && !this.skills.has(sp.basicAttackId))
        problems.push(`species ${sp.id}: unknown basic attack '${sp.basicAttackId}'`);
      if (sp.basicAttackId && this.skills.get(sp.basicAttackId)?.category === "passive")
        problems.push(`species ${sp.id}: basic attack '${sp.basicAttackId}' is a passive skill`);
    }
    const defaultBasic = this.config.combat.defaultBasicAttack;
    if (defaultBasic && !this.skills.has(defaultBasic))
      problems.push(`config.combat.defaultBasicAttack: unknown skill '${defaultBasic}'`);
    for (const it of this.items.values()) {
      if (it.held?.onHit && !this.isEffectType(it.held.onHit.type))
        problems.push(`item ${it.id}: unknown on-hit effect '${it.held.onHit.type}'`);
      for (const immune of it.held?.immune ?? [])
        if (!this.isEffectType(immune)) problems.push(`item ${it.id}: immune to unknown effect or status '${immune}'`);
    }
    for (const map of this.maps.values()) {
      for (const spot of map.def.spawnSpots)
        for (const entry of spot.entries)
          if (!this.species.has(entry.speciesId))
            problems.push(`map ${map.id} spot ${spot.id}: unknown species ${entry.speciesId}`);
      for (const portal of map.def.portals)
        if (!this.maps.has(portal.targetMap))
          problems.push(`map ${map.id} portal ${portal.id}: unknown map '${portal.targetMap}'`);
      for (const shop of map.def.shops)
        for (const it of shop.items) {
          const item = this.items.get(it.itemId);
          if (!item) problems.push(`map ${map.id} shop ${shop.id}: unknown item '${it.itemId}'`);
          else if ((it.price || item.price) <= 0)
            problems.push(`map ${map.id} shop ${shop.id}: item '${it.itemId}' has no price`);
        }
    }
    for (const sp of this.species.values())
      for (const ev of sp.evolutions) {
        if (!this.species.has(ev.toSpeciesId))
          problems.push(`species ${sp.id}: evolves into unknown species ${ev.toSpeciesId}`);
        if (ev.itemId && !this.items.has(ev.itemId))
          problems.push(`species ${sp.id}: evolution needs unknown item '${ev.itemId}'`);
      }
    for (const quest of this.quests.values()) {
      for (const npc of [quest.giverId, quest.turnInId ?? quest.giverId])
        if (!this.npcMaps.has(npc)) problems.push(`quest ${quest.id}: npc '${npc}' is on no map`);
      for (const pre of quest.prerequisites)
        if (!this.quests.has(pre)) problems.push(`quest ${quest.id}: unknown prerequisite '${pre}'`);
      for (const objective of quest.objectives) {
        if (objective.speciesId !== null && !this.species.has(objective.speciesId))
          problems.push(`quest ${quest.id}: unknown species ${objective.speciesId}`);
        if (objective.type === "collect" && (!objective.itemId || !this.items.has(objective.itemId)))
          problems.push(`quest ${quest.id}: collect objective needs a known itemId`);
        if (objective.type === "talk" && (!objective.npcId || !this.npcMaps.has(objective.npcId)))
          problems.push(`quest ${quest.id}: talk objective needs an npc on a map`);
      }
      for (const it of quest.rewards.items)
        if (!this.items.has(it.itemId)) problems.push(`quest ${quest.id}: unknown reward item '${it.itemId}'`);
    }
    for (const t of this.dropTables.values())
      for (const drop of [...t.drops, ...t.pool])
        if (drop.itemId && !this.items.has(drop.itemId))
          problems.push(`drop table ${t.id}: unknown item '${drop.itemId}'`);
    for (const sp of this.species.values())
      for (const id of sp.dropTableIds)
        if (!this.dropTables.has(id)) problems.push(`species ${sp.id}: unknown drop table '${id}'`);
    for (const map of this.maps.values())
      for (const spot of map.def.spawnSpots)
        if (spot.dropTableId && !this.dropTables.has(spot.dropTableId))
          problems.push(`map ${map.id} spot ${spot.id}: unknown drop table '${spot.dropTableId}'`);
    for (const it of this.items.values())
      if (it.type === "Held" && !it.held) problems.push(`item ${it.id}: type Held needs a 'held' definition`);
    const natureIds = new Set<string>();
    for (const nature of this.config.pets.natures) {
      if (natureIds.has(nature.id)) problems.push(`nature '${nature.id}' is defined twice`);
      natureIds.add(nature.id);
    }
    let prevCaught = 0;
    for (const [i, milestone] of this.config.dex.milestones.entries()) {
      if (milestone.caught <= prevCaught)
        problems.push(`dex milestone ${i}: 'caught' must grow (${milestone.caught} after ${prevCaught})`);
      prevCaught = milestone.caught;
      for (const it of milestone.items)
        if (!this.items.has(it.itemId)) problems.push(`dex milestone ${i}: unknown item '${it.itemId}'`);
    }
    const achievementIds = new Set<string>();
    for (const achievement of this.config.achievements) {
      if (achievementIds.has(achievement.id)) problems.push(`achievement '${achievement.id}' is defined twice`);
      achievementIds.add(achievement.id);
      for (const it of achievement.items)
        if (!this.items.has(it.itemId)) problems.push(`achievement ${achievement.id}: unknown item '${it.itemId}'`);
    }
    for (const [i, reward] of this.config.daily.rewards.entries())
      for (const it of reward.items)
        if (!this.items.has(it.itemId)) problems.push(`daily reward ${i + 1}: unknown item '${it.itemId}'`);
    for (const starterPet of this.file.starterPets)
      if (!this.species.has(starterPet.speciesId))
        problems.push(`starter pet: unknown species ${starterPet.speciesId}`);
    for (const starterItem of this.file.starterItems)
      if (!this.items.has(starterItem.itemId)) problems.push(`starter item: unknown item '${starterItem.itemId}'`);
    if (!this.maps.has(this.file.startMapId)) problems.push(`startMapId '${this.file.startMapId}' has no map file`);
    if (problems.length) throw new Error("Invalid game data:\n  " + problems.join("\n  "));
  }

  /** A status id of the catalog, an instant effect (knockback, cleanse, dispel) or a registered custom effect. */
  isEffectType(type: string) {
    return this.statuses.has(type) || (INSTANT_EFFECTS as readonly string[]).includes(type) || CUSTOM_EFFECTS.has(type);
  }
}
