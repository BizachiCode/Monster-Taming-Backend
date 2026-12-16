import type { World } from "../world.js";
import type { ActiveEffect, SummonedPet, WildPet } from "../runtime.js";
import type { SkillEffectDef, StatusDef } from "../../../domain/catalog/types.js";
import type { PetStats } from "../../../domain/rules/StatRules.js";
import { EntityFlags } from "../schema/WorldState.js";
import {
  CUSTOM_EFFECTS,
  INSTANT_EFFECTS,
  absorbDamage,
  clampMagnitude,
  controlFlags,
  dotTick,
  effectiveStats,
  regenTick,
  shieldAmount,
  type StatusControl,
} from "../../../domain/rules/EffectRules.js";

type Unit = SummonedPet | WildPet;

const KNOCKBACK_STEP = 0.25;

/** What a custom instant effect gets: the world, who used it (null = environment), who it lands on, its definition. */
export interface EffectContext {
  world: World;
  source: Unit | null;
  target: Unit;
  def: SkillEffectDef;
  /** def.magnitude kept within [0, 10]. */
  magnitude: number;
}
export type EffectHandler = (ctx: EffectContext) => void;

const handlers = new Map<string, EffectHandler>();

/**
 * Adds an instant effect skills can use by id, next to knockback / cleanse / dispel: a mana drain, a pull, a
 * lifesteal... (see src/game-modules/extra-effects.ts). Register it at boot (a game module file) so the game data
 * validation knows the id, and mirror it in C# (OfflineWorld.RegisterEffect) for offline play. In Unity a skill uses it
 * through SkillData › Effect › Custom Effect (the id); a status asset with the same id still works as its carrier.
 */
export function registerEffect(id: string, handler: EffectHandler) {
  if ((INSTANT_EFFECTS as readonly string[]).includes(id)) throw new Error(`effect '${id}' is built in`);
  if (handlers.has(id)) throw new Error(`effect '${id}' is registered twice`);
  handlers.set(id, handler);
  CUSTOM_EFFECTS.add(id);
}

/** Removes a custom effect (tests). */
export function unregisterEffect(id: string) {
  handlers.delete(id);
  CUSTOM_EFFECTS.delete(id);
}

/**
 * Status effects on fighters, driven by the game data's `statuses`: stat changes (through effectiveStats),
 * crowd control (stun / sleep / root / silence), damage and heal over time, shields, stacks, and the instant
 * effects knockback / cleanse / dispel. Only fighters carrying effects are visited each tick.
 * Port: Assets/MonsterTaming/Core/Backend/Offline/OfflineWorld.Effects.cs.
 */
export class EffectSystem {
  private readonly affected = new Set<Unit>();

  constructor(private readonly world: World) {}

  private rule(type: string): StatusDef | undefined {
    return this.world.gd.statuses.get(type);
  }

  /** Stats with the fighter's buffs / debuffs. Use this for damage and speed. */
  stats(unit: Unit): PetStats {
    return unit.effects.length ? effectiveStats(unit.stats, unit.effects, this.world.gd.statuses) : unit.stats;
  }

  /** What the fighter's crowd control still lets it do. */
  can(unit: Unit, now = this.world.now()) {
    if (!unit.effects.length) return { move: true, attack: true, skills: true };
    const controls: StatusControl[] = [];
    for (const effect of unit.effects) {
      const rule = this.rule(effect.type);
      if (rule && rule.control !== "none" && effect.until > now) controls.push(rule.control);
    }
    return controlFlags(controls);
  }

  /** Stunned or asleep: no move, no attack, no skill. */
  isStunned(unit: Unit, now = this.world.now()) {
    return !this.can(unit, now).attack;
  }

  has(unit: Unit, type: string) {
    return unit.effects.some(effect => effect.type === type);
  }

  /**
   * Is the fighter immune to this effect (a status, an instant or a custom effect): its held item or one of its passive
   * skills lists it. Checked before anything else, rolls included. Mirrors OfflineWorld.IsImmune (C#).
   */
  isImmune(target: Unit, type: string) {
    if (
      target.kind === "pet" &&
      target.model.heldItemId &&
      this.world.gd.items.get(target.model.heldItemId)?.held?.immune.includes(type)
    )
      return true;
    return this.world.gd.passivesOf(target.species, target.level).some(skill => skill.passive?.immune.includes(type));
  }

  /** Rolls and applies one effect of a skill. `source` may be null (environment). */
  apply(source: Unit | null, target: Unit, def: SkillEffectDef) {
    if (target.dead) return;
    // Held items and passive skills can make a pet immune to statuses and to instant effects (knockback...).
    if (this.isImmune(target, def.type)) return;
    const custom = handlers.get(def.type);
    if (custom) {
      if (def.chance < 1 && this.world.rng() >= def.chance) return;
      custom({ world: this.world, source, target, def, magnitude: clampMagnitude(def.magnitude) });
      return;
    }
    if (def.type === "knockback" || def.type === "cleanse" || def.type === "dispel") {
      if (def.chance < 1 && this.world.rng() >= def.chance) return;
      if (def.type === "knockback") {
        if (source) this.knockback(target, source.x, source.z, clampMagnitude(def.magnitude));
      } else this.removeKind(target, def.type === "cleanse" ? "debuff" : "buff");
      return;
    }
    const rule = this.rule(def.type);
    if (!rule) return;
    if (def.chance < 1 && this.world.rng() >= def.chance) return;
    const now = this.world.now();
    if ((target.immunities.get(this.immunityKey(rule)) ?? 0) > now) return;
    if (def.duration <= 0) return;

    const magnitude = clampMagnitude(def.magnitude);
    const until = now + def.duration * 1000;
    const casterStats = source ? this.stats(source) : null;
    let effect = target.effects.find(x => x.type === def.type);
    let announce = false;
    if (!effect) {
      if (target.effects.length >= this.world.cfg.combat.maxEffects) this.remove(target, target.effects[0]);
      effect = {
        type: def.type,
        magnitude,
        stacks: 1,
        until,
        sourceId: source?.id ?? "",
        nextTickAt: now + rule.tickSeconds * 1000,
        tick: 0,
        absorb: 0,
      };
      target.effects.push(effect);
      announce = true;
    } else {
      // refresh: the strongest magnitude and the latest end win. stack: one more stack, the end is refreshed.
      if (rule.stacking === "stack" && effect.stacks < rule.maxStacks) {
        effect.stacks++;
        announce = true;
      }
      effect.magnitude = Math.max(effect.magnitude, magnitude);
      effect.until = Math.max(effect.until, until);
      if (source) effect.sourceId = source.id;
    }
    const power = effect.magnitude * effect.stacks;
    if (rule.periodic === "damage") effect.tick = Math.max(effect.tick, dotTick(power, casterStats?.damage ?? 0));
    else if (rule.periodic === "heal") effect.tick = Math.max(effect.tick, regenTick(power, target.stats.maxHp));
    if (rule.shield) effect.absorb = Math.max(effect.absorb, shieldAmount(power, (casterStats ?? target.stats).maxHp));
    if (rule.control === "stun" || rule.control === "sleep" || rule.control === "root") {
      target.rootedUntil = Math.max(target.rootedUntil, effect.until);
      this.world.setFlag(target.net, EntityFlags.Rooted, true);
      // A pet that cannot act drops what it was ordered to do.
      if (target.kind === "pet" && rule.control !== "root") target.order = null;
    }
    this.affected.add(target);
    this.syncStatus(target);
    if (announce) this.world.emitStatus(target, source?.id ?? "", effect.type, true, effect.stacks);
  }

  /** Lets a shield take the damage first. Returns what reaches the hit points. */
  absorb(target: Unit, amount: number) {
    const shield = target.effects.find(effect => effect.absorb > 0 && this.rule(effect.type)?.shield);
    if (!shield) return { toHp: amount, absorbed: 0 };
    const split = absorbDamage(shield.absorb, amount);
    shield.absorb = split.shieldLeft;
    if (shield.absorb <= 0) this.remove(target, shield);
    return { toHp: split.toHp, absorbed: split.absorbed };
  }

  /** Damage landed (a hit, a damage-over-time tick, thorns): sleep ends, except the sleep status whose own tick it
   * is. */
  onDamaged(unit: Unit, fromStatus = "") {
    if (!unit.effects.length) return;
    for (const effect of [...unit.effects])
      if (this.rule(effect.type)?.control === "sleep" && effect.type !== fromStatus) this.remove(unit, effect);
  }

  /** Removes the removable buffs or debuffs (cleanse / dispel). */
  removeKind(unit: Unit, kind: "buff" | "debuff") {
    for (const effect of [...unit.effects]) {
      const rule = this.rule(effect.type);
      if (rule && rule.kind === kind && rule.removable) this.remove(unit, effect);
    }
  }

  /** Death, recall, despawn. */
  clear(unit: Unit) {
    if (!unit.effects.length) return;
    unit.effects.length = 0;
    this.affected.delete(unit);
    this.syncStatus(unit);
  }

  tick(now: number) {
    for (const unit of [...this.affected]) {
      if (unit.dead || !this.world.fighters.has(unit.id)) {
        this.clear(unit);
        continue;
      }
      for (const effect of [...unit.effects]) {
        const rule = this.rule(effect.type);
        if (rule && effect.tick > 0 && now >= effect.nextTickAt) {
          effect.nextTickAt += rule.tickSeconds * 1000;
          this.tickEffect(unit, effect, rule);
          if (unit.dead) break;
        }
        if (now >= effect.until) this.remove(unit, effect);
      }
      if (!unit.effects.length) this.affected.delete(unit);
    }
  }

  private tickEffect(unit: Unit, effect: ActiveEffect, rule: StatusDef) {
    // No combat in safe zones: damage over time pauses there.
    const safe = unit.kind === "pet" && this.world.map.inSafeZone(unit.x, unit.z);
    if (rule.periodic === "damage" && !safe) {
      this.world.combat.applyTickDamage(this.world.fighter(effect.sourceId) ?? null, unit, effect.tick, effect.type);
    } else if (rule.periodic === "heal" && unit.hp < unit.stats.maxHp) {
      unit.hp = Math.min(unit.stats.maxHp, unit.hp + effect.tick);
      this.world.syncVitals(unit);
      this.world.emitHealed(unit, effect.sourceId, effect.tick, unit.hp);
    }
  }

  /** Crowd control statuses share one immunity per control (a stun and a freeze cannot chain). */
  private immunityKey(rule: StatusDef) {
    if (rule.control === "none") return rule.id;
    return `control:${rule.control === "sleep" ? "stun" : rule.control}`;
  }

  private remove(unit: Unit, effect: ActiveEffect) {
    const i = unit.effects.indexOf(effect);
    if (i < 0) return;
    unit.effects.splice(i, 1);
    const rule = this.rule(effect.type);
    const now = this.world.now();
    if (rule) {
      const control = rule.control === "stun" || rule.control === "sleep";
      const seconds = rule.immunitySeconds ?? (control ? this.world.cfg.combat.stunImmunitySeconds : 0);
      if (seconds > 0) unit.immunities.set(this.immunityKey(rule), now + seconds * 1000);
      // The status owned the root unless a cast (or another control) extended it.
      if (rule.control !== "none" && rule.control !== "silence" && unit.rootedUntil <= effect.until) {
        const other = unit.effects.some(x => {
          const other = this.rule(x.type);
          return other && other.control !== "none" && other.control !== "silence" && x.until > now;
        });
        if (!other) unit.rootedUntil = now;
      }
    }
    this.syncStatus(unit);
    if (!unit.dead) this.world.emitStatus(unit, effect.sourceId, effect.type, false, 0);
  }

  private syncStatus(unit: Unit) {
    let bits = 0;
    for (const effect of unit.effects) bits = (bits | (this.world.gd.statusBits.get(effect.type) ?? 0)) >>> 0;
    if (unit.net.status !== bits) unit.net.status = bits;
  }

  /** Pushes along the walk grid, away from (fromX, fromZ), stopping at walls and map bounds. */
  knockback(unit: Unit, fromX: number, fromZ: number, metres: number) {
    let dx = unit.x - fromX;
    let dz = unit.z - fromZ;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3 || metres <= 0) return;
    dx /= len;
    dz /= len;
    let moved = 0;
    while (moved < metres) {
      const step = Math.min(KNOCKBACK_STEP, metres - moved);
      const nx = unit.x + dx * step;
      const nz = unit.z + dz * step;
      if (!this.world.map.inBounds(nx, nz) || !this.world.map.isWalkable(nx, nz)) break;
      unit.x = nx;
      unit.z = nz;
      moved += step;
    }
    if (moved <= 0) return;
    this.world.moved(unit);
    // A pet driven by its player is told where it ended up.
    if (unit.kind === "pet" && unit.manual) this.world.correctPet(unit.owner);
  }
}
