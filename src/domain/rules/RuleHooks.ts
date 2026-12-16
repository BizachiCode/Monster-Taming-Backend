import { computeDamage, effectiveCooldown, elementMultiplier, expReward } from "./CombatRules.js";
import { captureChance } from "./CaptureRules.js";
import { expShares, rollDrops } from "./LootRules.js";

/**
 * The formulas the simulation calls, replaceable as a whole or one by one:
 *
 *   overrideRules({ damage: (cfg, skill, a, d, mul, rng) => myFormula(...) });
 *
 * Offline play runs the C# port (MonsterTaming.Rules.RuleHooks): override the same
 * entry there so online and offline keep the same results (the parity fixture
 * only checks the default formulas).
 */
const defaults = {
  damage: computeDamage,
  elementMultiplier,
  cooldown: effectiveCooldown,
  expReward,
  captureChance,
  rollDrops,
  expShares,
};

export type RuleSet = typeof defaults;

export const Rules: RuleSet = { ...defaults };

export function overrideRules(overrides: Partial<RuleSet>) {
  Object.assign(Rules, overrides);
}

/** Back to the template's formulas (tests). */
export function resetRules() {
  Object.assign(Rules, defaults);
}
