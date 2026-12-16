import type { GameConfig, SkillDef, ElementDef } from "../catalog/types.js";
import type { PetStats } from "./StatRules.js";
import type { Rng } from "./Rng.js";

export interface DamageResult {
  amount: number;
  crit: boolean;
  multiplier: number;
}

/** Element multiplier of an attack element against the defender's element list. */
export function elementMultiplier(
  cfg: GameConfig,
  attack: ElementDef | undefined,
  defenderElements: readonly string[],
): number {
  if (!attack) return 1;
  let multiplier = 1;
  for (const defenderElement of defenderElements) {
    if (attack.strengths.includes(defenderElement)) multiplier *= cfg.combat.elementStrongMultiplier;
    if (attack.weaknesses.includes(defenderElement)) multiplier *= cfg.combat.elementWeakMultiplier;
  }
  return multiplier;
}

/**
 * Damage of one skill hit. Mirrors MonsterTaming.Rules.CombatRules (C#).
 *   raw  = skill.baseDamage + attacker.damage * skill.percentPetDamage
 *   mitig= defenseConstant / (defenseConstant + defender.defense)
 *   crit = rng < attacker.critRate → * critMultiplier
 */
export function computeDamage(
  cfg: GameConfig,
  skill: SkillDef,
  attacker: PetStats,
  defender: PetStats,
  elementMul: number,
  rng: Rng,
): DamageResult {
  const raw = skill.baseDamage + attacker.damage * skill.percentPetDamage;
  const mitigation = cfg.combat.defenseConstant / (cfg.combat.defenseConstant + Math.max(0, defender.defense));
  const crit = rng() < attacker.critRate;
  let dmg = raw * mitigation * elementMul;
  if (crit) dmg *= attacker.critMultiplier;
  const amount = Math.max(cfg.combat.minDamage, Math.round(dmg));
  return { amount, crit, multiplier: elementMul };
}

/** Mana a cast costs: a basic attack never costs any. Mirrors CombatRules.ManaCost (C#). */
export function manaCost(skill: SkillDef) {
  return skill.category === "basic" ? 0 : Math.max(0, skill.mpCost);
}

/** Skills: cooldown − cooldown reduction. Basic attacks: cooldown ÷ attack speed (no cooldown reduction). */
export function effectiveCooldown(skill: SkillDef, stats: PetStats) {
  return skill.category === "basic"
    ? skill.cooldown / Math.max(0.1, stats.attackSpeed)
    : skill.cooldown * (1 - stats.cooldownReduction);
}

/** Effectiveness shown to players ("super effective!"): 1 = strong, 2 = weak, 0 = neutral. */
export function effectiveness(multiplier: number) {
  return multiplier > 1.0001 ? 1 : multiplier < 0.9999 ? 2 : 0;
}

/** Exp a defeated wild pet gives. */
export function expReward(expYield: number, defeatedLevel: number, winnerLevel: number) {
  const diff = Math.max(0.5, Math.min(1.5, 1 + (defeatedLevel - winnerLevel) * 0.05));
  return Math.max(1, Math.floor((expYield * defeatedLevel * diff) / 5));
}

export type Delivery = "target" | "projectile" | "area" | "self";

/** Heals and buffs aim at allies; damage and debuffs at enemies. */
export function isSupport(skill: SkillDef) {
  return skill.kind === "heal" || skill.kind === "buff";
}

/** How a skill reaches its targets ("auto" = picked from the skill: projectile when it has a speed, else target). */
export function deliveryOf(skill: SkillDef): Delivery {
  const support = isSupport(skill);
  if (skill.delivery !== "auto") return support && skill.delivery === "projectile" ? "target" : skill.delivery;
  if (support) return "target";
  return skill.speed > 0 ? "projectile" : "target";
}

/** Radius (m) of a fighter's body for the hit tests of projectiles and zones. */
export const BODY_RADIUS = 0.5;

export type AreaShape = "circle" | "cone" | "line";

/** Shape of an area skill's zone (circle for every other delivery). */
export function areaShapeOf(skill: SkillDef): AreaShape {
  return deliveryOf(skill) === "area" ? (skill.areaShape ?? "circle") : "circle";
}

/** Cones and lines start at the caster; circles sit on the caster or the aimed point (areaCenter). */
export function areaOnCaster(skill: SkillDef) {
  return areaShapeOf(skill) !== "circle" || skill.areaCenter === "caster";
}

/**
 * How close the caster must be to its target: area skills around the caster reach their radius, cones and lines
 * their length.
 */
export function castRange(skill: SkillDef) {
  const delivery = deliveryOf(skill);
  if (delivery === "self") return 0;
  if (delivery === "area") {
    if (areaShapeOf(skill) !== "circle") return skill.distance;
    if (skill.areaCenter === "caster") return skill.aoeRadius;
  }
  return skill.distance;
}

/** A passive skill: never cast, always on once unlocked. */
export function isPassive(skill: SkillDef) {
  return skill.category === "passive";
}

/** Share of its speed a caster keeps while its cast time runs: 0 rooted, castMoveSpeed slowed, 1 free. */
export function castMoveFactor(skill: SkillDef) {
  const move = skill.castMove ?? "rooted";
  if (move === "free") return 1;
  if (move === "slowed") return Math.min(1, Math.max(0, skill.castMoveSpeed ?? 0.4));
  return 0;
}

/**
 * Is a body at (tx, tz) inside a cone from (cx, cz) along the unit direction (dx, dz), `range` long and `angle`
 * degrees wide? The body's radius counts: its edge only has to reach the cone.
 */
export function inCone(
  cx: number,
  cz: number,
  dx: number,
  dz: number,
  range: number,
  angle: number,
  tx: number,
  tz: number,
  bodyRadius = BODY_RADIUS,
) {
  const ox = tx - cx;
  const oz = tz - cz;
  const dist = Math.hypot(ox, oz);
  if (dist > range + bodyRadius) return false;
  if (angle >= 360 || dist <= bodyRadius) return true;
  const cos = Math.min(1, Math.max(-1, (ox * dx + oz * dz) / dist));
  const off = (Math.acos(cos) * 180) / Math.PI;
  const slack = (Math.asin(Math.min(1, bodyRadius / dist)) * 180) / Math.PI;
  return off <= angle / 2 + slack;
}

/**
 * Is a body at (tx, tz) inside a line (a rectangle) from (cx, cz) along the unit direction (dx, dz), `length` long
 * and `width` wide? The body's radius counts.
 */
export function inLine(
  cx: number,
  cz: number,
  dx: number,
  dz: number,
  length: number,
  width: number,
  tx: number,
  tz: number,
  bodyRadius = BODY_RADIUS,
) {
  const ox = tx - cx;
  const oz = tz - cz;
  const along = ox * dx + oz * dz;
  if (along < -bodyRadius || along > length + bodyRadius) return false;
  const across = Math.abs(ox * dz - oz * dx);
  return across <= width / 2 + bodyRadius;
}

/** Directions of a projectile fan: `count` shots spread evenly over `spreadDeg` degrees around (dx, dz). */
export function fanDirections(dx: number, dz: number, count: number, spreadDeg: number) {
  const shots = Math.max(1, Math.floor(count));
  if (shots === 1 || spreadDeg <= 0) return Array.from({ length: shots }, () => ({ dx, dz }));
  const full = spreadDeg >= 360;
  const step = ((full ? 360 / shots : spreadDeg / (shots - 1)) * Math.PI) / 180;
  const start = full ? 0 : -((spreadDeg * Math.PI) / 180) / 2;
  const base = Math.atan2(dx, dz);
  return Array.from({ length: shots }, (_, i) => {
    const angle = base + start + step * i;
    return { dx: Math.sin(angle), dz: Math.cos(angle) };
  });
}
