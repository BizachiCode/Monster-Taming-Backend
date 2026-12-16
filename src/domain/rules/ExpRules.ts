import type { LevelCurve } from "../catalog/types.js";

/**
 * Exp needed to go from `level` to `level + 1`.
 * Mirrors MonsterTaming.Rules.ExpRules (C#) — keep both in sync.
 */
export function expToNext(curve: LevelCurve, level: number): number {
  if (level >= curve.maxLevel) return 0;
  const table = curve.expPerLevel;
  if (table.length >= curve.maxLevel - 1 && table.length > 0)
    return Math.max(1, table[level - 1] ?? table[table.length - 1]);

  // Level 1 costs initialExp, the last level-up (maxLevel-1 → maxLevel) costs finalExp.
  const steps = Math.max(1, curve.maxLevel - 2);
  const t = Math.min(1, (level - 1) / steps);
  const initial = Math.max(1, curve.initialExp);
  const final = Math.max(initial, curve.finalExp);
  let value: number;
  switch (curve.calculationMethod) {
    case "Exponential":
      value = initial * Math.pow(final / initial, t);
      break;
    case "Quadratic":
      value = initial + (final - initial) * t * t;
      break;
    default:
      value = initial + (final - initial) * t;
      break;
  }
  return Math.max(1, Math.round(value));
}

export interface LevelState {
  level: number;
  exp: number;
}

/** Adds exp and applies level-ups. Returns how many levels were gained. */
export function addExp(curve: LevelCurve, state: LevelState, amount: number): number {
  if (amount <= 0 || state.level >= curve.maxLevel) return 0;
  let gained = 0;
  state.exp += Math.floor(amount);
  while (state.level < curve.maxLevel) {
    const need = expToNext(curve, state.level);
    if (state.exp < need) break;
    state.exp -= need;
    state.level++;
    gained++;
  }
  if (state.level >= curve.maxLevel) state.exp = 0;
  return gained;
}
