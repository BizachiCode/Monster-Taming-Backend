import type { PassiveStatsDef, SpeciesDef } from "../catalog/types.js";

export interface PetStats {
  maxHp: number;
  maxMp: number;
  hpRegen: number;
  mpRegen: number;
  damage: number;
  defense: number;
  critRate: number;
  /** Multiplier, e.g. 1.5. */
  critMultiplier: number;
  cooldownReduction: number;
  moveSpeed: number;
  /** Basic attacks per second multiplier (1 = the basic attack's own cooldown). */
  attackSpeed: number;
  /** Share (0..1) of the damage its hits deal to hit points that heals it (species BaseHPLeech %), on top of its
   * passives' lifesteal. */
  hpLeech: number;
}

/**
 * Stats of a species at a level: base * (1 + statsIncreasePerLevel * (level - 1)).
 * Mirrors MonsterTaming.Rules.StatRules (C#).
 */
export function statsAt(species: SpeciesDef, level: number): PetStats {
  const baseStats = species.stats;
  const growth = 1 + species.statsIncreasePerLevel * (Math.max(1, level) - 1);
  const critMul =
    baseStats.BaseCriticalDamageMultiplier > 10
      ? baseStats.BaseCriticalDamageMultiplier / 100
      : Math.max(1, baseStats.BaseCriticalDamageMultiplier);
  return {
    maxHp: Math.max(1, Math.floor(baseStats.BaseHP * growth)),
    maxMp: Math.max(0, Math.floor(baseStats.BaseMP * growth)),
    hpRegen: baseStats.BaseHPRegen * growth,
    mpRegen: baseStats.BaseMPRegen * growth,
    damage: Math.floor(baseStats.BaseDamage * growth),
    defense: Math.floor(baseStats.BaseDefense * growth),
    critRate: Math.min(1, Math.max(0, baseStats.BaseCriticalRate)),
    critMultiplier: critMul,
    cooldownReduction: Math.min(0.8, Math.max(0, baseStats.BaseCooldownReduction)),
    moveSpeed: Math.max(0.5, baseStats.BaseMoveSpeed),
    attackSpeed: baseStats.BaseAttackSpeed > 0 ? Math.max(0.1, baseStats.BaseAttackSpeed) : 1,
    hpLeech: Math.min(1, Math.max(0, baseStats.BaseHPLeech / 100)),
  };
}

/** What makes one pet different from another of the same species and level. */
export interface PetTraits {
  nature?: { up: string | null; down: string | null } | null;
  /** 0..31 each. */
  ivHp?: number;
  ivDamage?: number;
  ivDefense?: number;
  held?: {
    maxHp: number;
    damage: number;
    defense: number;
    moveSpeed: number;
    critRate: number;
    cooldownReduction: number;
  } | null;
  /** Stat bonuses of the passive skills it has unlocked (summed with the held item's). */
  passives?: readonly PassiveStatsDef[];
}

/**
 * Species stats at a level, then nature (± natureModifier), IVs (up to + ivMaxBonus)
 * and held item fractions. Mirrors MonsterTaming.Rules.StatRules.PetStatsFor (C#).
 */
export function petStats(
  species: SpeciesDef,
  level: number,
  t: PetTraits,
  cfg: { natureModifier: number; ivMaxBonus: number },
): PetStats {
  const base = statsAt(species, level);
  const iv = (value: number | undefined) => 1 + (Math.min(31, Math.max(0, value ?? 0)) / 31) * cfg.ivMaxBonus;
  const nat = (stat: string) =>
    !t.nature
      ? 1
      : t.nature.up === stat && t.nature.down !== stat
        ? 1 + cfg.natureModifier
        : t.nature.down === stat && t.nature.up !== stat
          ? 1 - cfg.natureModifier
          : 1;
  const heldBonus = t.held;
  const passives = t.passives ?? [];
  // Held item and passives: their fractions add up, then multiply the stat once.
  const sum = (stat: keyof PassiveStatsDef) => {
    let total = 0;
    for (const passive of passives) total += passive[stat] ?? 0;
    return total;
  };
  const held = (value: number | undefined, stat: keyof PassiveStatsDef) => 1 + (value ?? 0) + sum(stat);
  const maxHp = Math.max(
    1,
    Math.floor(base.maxHp * iv(t.ivHp) * nat("maxHp") * held(heldBonus?.maxHp, "maxHp") + 1e-9),
  );
  return {
    ...base,
    maxHp,
    maxMp: passives.length ? Math.max(0, Math.floor(base.maxMp * Math.max(0.1, held(0, "maxMp")) + 1e-9)) : base.maxMp,
    hpRegen: passives.length ? base.hpRegen + maxHp * sum("hpRegen") : base.hpRegen,
    damage: Math.max(
      0,
      Math.floor(base.damage * iv(t.ivDamage) * nat("damage") * held(heldBonus?.damage, "damage") + 1e-9),
    ),
    defense: Math.max(
      0,
      Math.floor(base.defense * iv(t.ivDefense) * nat("defense") * held(heldBonus?.defense, "defense") + 1e-9),
    ),
    moveSpeed: Math.max(0.5, base.moveSpeed * nat("moveSpeed") * held(heldBonus?.moveSpeed, "moveSpeed")),
    attackSpeed: passives.length ? Math.max(0.1, base.attackSpeed * held(0, "attackSpeed")) : base.attackSpeed,
    critRate: Math.min(1, Math.max(0, base.critRate + (heldBonus?.critRate ?? 0) + sum("critRate"))),
    cooldownReduction: Math.min(
      0.8,
      Math.max(0, base.cooldownReduction + (heldBonus?.cooldownReduction ?? 0) + sum("cooldownReduction")),
    ),
  };
}

/** Multipliers of a wild pet's stats against a tamer's pet of the same species and level. */
export interface WildStatScale {
  hp: number;
  damage: number;
  defense: number;
  moveSpeed: number;
}

/**
 * The multipliers a species uses in the wild: its own (PetData › Wild Stats) when set, else config.wild's
 * (hpMultiplier, damageMultiplier, defenseMultiplier, moveSpeedMultiplier). Mirrors PetStatRules.WildScale (C#).
 */
export function wildScaleOf(
  species: { wildStats?: WildStatScale | null },
  wild: { hpMultiplier: number; damageMultiplier: number; defenseMultiplier?: number; moveSpeedMultiplier?: number },
): WildStatScale {
  if (species.wildStats) return species.wildStats;
  return {
    hp: wild.hpMultiplier,
    damage: wild.damageMultiplier,
    defense: wild.defenseMultiplier ?? 1,
    moveSpeed: wild.moveSpeedMultiplier ?? 1,
  };
}

/**
 * A wild pet's stats: its species' stats scaled by its wild multipliers (wildScaleOf), so wild pets can be weaker
 * than a tamer's pet of the same species and level (farming pace). Captured, it gets its full stats back.
 * Mirrors PetStatRules.Wild (C#).
 */
export function wildStats(stats: PetStats, scale: WildStatScale): PetStats {
  const { hp, damage, defense, moveSpeed } = scale;
  if (hp === 1 && damage === 1 && defense === 1 && moveSpeed === 1) return stats;
  return {
    ...stats,
    maxHp: Math.max(1, Math.round(stats.maxHp * hp)),
    hpRegen: stats.hpRegen * hp,
    damage: Math.max(1, Math.round(stats.damage * damage)),
    defense: Math.max(0, Math.round(stats.defense * defense)),
    moveSpeed: Math.max(0.5, stats.moveSpeed * moveSpeed),
  };
}
