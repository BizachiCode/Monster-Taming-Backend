import type { ItemDef } from "../catalog/types.js";

/**
 * Recovery item rules. Mirrors MonsterTaming.Rules.ItemRules (C#).
 */

/**
 * Cooldown group of an item: its own group, else its type (every Heal item shares one cooldown, every Mana item
 * another).
 */
export function itemCooldownGroup(item: Pick<ItemDef, "cooldownGroup" | "type">): string {
  return item.cooldownGroup || item.type;
}

/** HP (Heal) or MP (Mana) an item restores to a pet with that maximum: its flat power plus its share of the maximum. */
export function itemRestore(item: Pick<ItemDef, "power" | "restorePercent">, max: number): number {
  return item.power + item.restorePercent * Math.max(0, max);
}
