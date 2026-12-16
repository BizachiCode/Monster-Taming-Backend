import type { PetStats } from "./StatRules.js";

/**
 * Status effects (buffs and debuffs) are data: every status is a StatusDef of the game data
 * (`statuses`, exported from the StatusEffectData assets in Unity). A status can change stats,
 * deal or heal over time, absorb damage, and stop its carrier from moving or acting:
 *
 *   { id: "burn", kind: "debuff", periodic: "damage" }                → caster damage × magnitude every second
 *   { id: "attackUp", kind: "buff", stats: { damage: 1 } }           → damage × (1 + magnitude)
 *   { id: "slow", kind: "debuff", stats: { moveSpeed: -1 } }         → move speed × (1 − magnitude), at most −90 %
 *   { id: "sleep", kind: "debuff", control: "sleep" }                → cannot move or act; damage wakes it up
 *
 * New statuses need no code: add a StatusEffectData asset (or an entry in the JSON) and use its id in a
 * skill effect. Pure rules shared with MonsterTaming.Rules.EffectRules (C#), checked by the parity fixture.
 */

/** Stats a status can change. damage / defense / moveSpeed / attackSpeed multiply; critRate / cooldownReduction add. */
export const STATUS_STATS = ["damage", "defense", "moveSpeed", "attackSpeed", "critRate", "cooldownReduction"] as const;
export type StatusStat = (typeof STATUS_STATS)[number];
const ADDITIVE: ReadonlySet<StatusStat> = new Set(["critRate", "cooldownReduction"]);

export const STATUS_CONTROLS = ["none", "stun", "root", "silence", "sleep"] as const;
/**
 * none: no control. stun: cannot move, attack or use skills. root: cannot move. silence: cannot use skills
 * (basic attacks still work). sleep: like stun, but any damage wakes the target up (hits, damage over time, thorns),
 * except the damage over time of that sleep status itself.
 */
export type StatusControl = (typeof STATUS_CONTROLS)[number];

/** Effects that happen once instead of lasting: they are not statuses. */
export const INSTANT_EFFECTS = ["knockback", "cleanse", "dispel"] as const;
export type InstantEffect = (typeof INSTANT_EFFECTS)[number];

/**
 * Ids of the instant effects added by game modules (EffectSystem's registerEffect): skills may use them like the
 * built-in ones (SkillData › Effect › Custom Effect in Unity exports the id as the effect's type). Filled at boot,
 * before the game data is validated.
 */
export const CUSTOM_EFFECTS = new Set<string>();

/** Most statuses the game data may define: NetEntity.status carries one bit per status. */
export const MAX_STATUSES = 32;

export interface StatusRule {
  id: string;
  name: string;
  kind: "buff" | "debuff";
  /** Change per point of magnitude (and per stack): +1 = +100 % × magnitude, −1 = −100 % × magnitude. */
  stats: Partial<Record<StatusStat, number>>;
  /** damage: caster damage × magnitude per tick. heal: carrier max HP × magnitude per tick. */
  periodic: "none" | "damage" | "heal";
  tickSeconds: number;
  control: StatusControl;
  /** Absorbs damage: caster max HP × magnitude. */
  shield: boolean;
  /** refresh: the strongest magnitude and the latest end win. stack: each application adds a stack (to maxStacks). */
  stacking: "refresh" | "stack";
  maxStacks: number;
  /**
   * After it ends the carrier cannot get it again for this long. null = config.combat.stunImmunitySeconds for
   * stun / sleep, else 0.
   */
  immunitySeconds: number | null;
  /** Cleanse removes debuffs, dispel removes buffs: false keeps this one. */
  removable: boolean;
}

/** A status a fighter carries, as the stat rules see it. */
export interface CarriedStatus {
  type: string;
  magnitude: number;
  /** stacking "stack": how many (default 1). */
  stacks?: number;
}

/** Magnitudes are kept within [0, 10]; the stat factors then cap reductions at 90 %. */
export function clampMagnitude(magnitude: number) {
  return Math.min(10, Math.max(0, Number.isFinite(magnitude) ? magnitude : 0));
}

/**
 * Stats with the carried statuses applied. Multiplied stats take every status' factor, each kept within
 * [0.1, 11] (at most −90 % / +1000 %); added stats are summed, then clamped like the base stats.
 */
export function effectiveStats(
  base: PetStats,
  effects: readonly CarriedStatus[],
  statuses: ReadonlyMap<string, StatusRule>,
): PetStats {
  if (!effects.length) return base;
  const mul: Record<string, number> = { damage: 1, defense: 1, moveSpeed: 1, attackSpeed: 1 };
  const add: Record<string, number> = { critRate: 0, cooldownReduction: 0 };
  let changed = false;
  for (const effect of effects) {
    const rule = statuses.get(effect.type);
    if (!rule) continue;
    const amount = clampMagnitude(effect.magnitude) * Math.max(1, effect.stacks ?? 1);
    for (const stat of STATUS_STATS) {
      const scale = rule.stats[stat];
      if (!scale) continue;
      changed = true;
      if (ADDITIVE.has(stat)) add[stat] += scale * amount;
      else mul[stat] *= Math.min(11, Math.max(0.1, 1 + scale * amount));
    }
  }
  if (!changed) return base;
  // The epsilon keeps products like 10 × (1 − 0.9) = 0.9999… from flooring one point short.
  return {
    ...base,
    damage: Math.floor(base.damage * mul.damage + 1e-9),
    defense: Math.floor(base.defense * mul.defense + 1e-9),
    moveSpeed: Math.max(0.5, base.moveSpeed * mul.moveSpeed),
    attackSpeed: Math.max(0.1, base.attackSpeed * mul.attackSpeed),
    critRate: Math.min(1, Math.max(0, base.critRate + add.critRate)),
    cooldownReduction: Math.min(0.8, Math.max(0, base.cooldownReduction + add.cooldownReduction)),
  };
}

/** Damage of one damage-over-time tick: magnitude (× stacks) × the caster's damage. */
export function dotTick(magnitude: number, casterDamage: number) {
  return Math.max(1, Math.round(clampMagnitude(magnitude) * Math.max(0, casterDamage)));
}

/** Hit points restored by one heal-over-time tick: magnitude × the carrier's max HP. */
export function regenTick(magnitude: number, maxHp: number) {
  return Math.max(1, Math.round(clampMagnitude(magnitude) * maxHp));
}

/** Absorb of a shield: magnitude × the caster's max HP. */
export function shieldAmount(magnitude: number, casterMaxHp: number) {
  return Math.max(1, Math.round(clampMagnitude(magnitude) * casterMaxHp));
}

/** Splits incoming damage between a shield and the hit points. */
export function absorbDamage(shield: number, amount: number) {
  const absorbed = Math.min(Math.max(0, shield), amount);
  return { absorbed, shieldLeft: shield - absorbed, toHp: amount - absorbed };
}

/** Heal skill amount: baseDamage + caster damage × percentPetDamage (no defense, no crit). */
export function healAmount(skill: { baseDamage: number; percentPetDamage: number }, caster: PetStats) {
  return Math.max(1, Math.round(skill.baseDamage + caster.damage * skill.percentPetDamage));
}

/** Can a fighter carrying these controls move / use its basic attack / use skills? */
export function controlFlags(controls: readonly StatusControl[]) {
  let move = true;
  let attack = true;
  let skills = true;
  for (const control of controls) {
    if (control === "stun" || control === "sleep") move = attack = skills = false;
    else if (control === "root") move = false;
    else if (control === "silence") skills = false;
  }
  return { move, attack, skills };
}
