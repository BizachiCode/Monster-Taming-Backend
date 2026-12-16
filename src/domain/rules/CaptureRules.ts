import type { GameConfig, Rarity } from "../catalog/types.js";

/** A capture item with this capture rate or more always catches (a master orb), whatever capture.maxChance says. */
export const MASTER_CAPTURE_RATE = 255;

/**
 * Capture chance in [minChance, maxChance]; 1 for a master orb (itemRate >= MASTER_CAPTURE_RATE).
 * Mirrors MonsterTaming.Rules.CaptureRules (C#).
 *   hpFactor = (3*maxHp - 2*hp) / (3*maxHp)   → 1/3 at full HP, 1 at 0 HP
 *   chance   = hpFactor * rarityRate * itemRate * (1 - levelPenalty * (level - 1))
 */
export function captureChance(
  cfg: GameConfig,
  rarity: Rarity,
  hp: number,
  maxHp: number,
  level: number,
  itemRate: number,
): number {
  if (itemRate >= MASTER_CAPTURE_RATE) return 1;
  const settings = cfg.capture;
  const mh = Math.max(1, maxHp);
  const hpFactor = (3 * mh - 2 * Math.max(0, Math.min(hp, mh))) / (3 * mh);
  const rarityRate = settings.rarityRates[rarity] ?? 1;
  const levelFactor = Math.max(0.1, 1 - settings.levelPenaltyPerLevel * (level - 1));
  const chance = hpFactor * rarityRate * itemRate * levelFactor;
  return Math.min(settings.maxChance, Math.max(settings.minChance, chance));
}
