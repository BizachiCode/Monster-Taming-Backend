import { z } from "zod";
import type { GameData } from "../../domain/catalog/GameData.js";

/*
 * Building blocks for game modules' config schemas (WorldModule.config) and their catalog checks
 * (WorldModule.validate). The C# twins of these shapes are StarterItemDef and RewardDef
 * (Assets/MonsterTaming/Core/Backend/Data/GameDataDefs.cs, OfflineWorld.Rewards.cs): Unity exports them with these
 * field names (ModuleConfigAsset), the offline modules read them back with OfflineModuleContext.ConfigAs<T>().
 */

/** { itemId, quantity } (StarterItemDef in C#). */
export const itemStackSchema = z.object({
  itemId: z.string().min(1),
  quantity: z.number().int().min(1).default(1),
});
export type ItemStackConfig = z.infer<typeof itemStackSchema>;

/** A reward: { gold, items, tamerExp }, every part optional (RewardDef in C#). Pay it with world.rewards.grant. */
export const rewardSchema = z.object({
  gold: z.number().int().min(0).default(0),
  items: z.array(itemStackSchema).default([]),
  tamerExp: z.number().int().min(0).default(0),
});
export type RewardConfig = z.infer<typeof rewardSchema>;

/** The schema's defaults: what a module gets when the game has no config for it. */
export const defaultsOf = <T>(schema: z.ZodType<T>): T => schema.parse({});

/** Problems for WorldModule.validate: item ids missing from the catalog. `where` names the config entry. */
export function itemProblems(gd: GameData, itemIds: Iterable<string>, where: string): string[] {
  const problems: string[] = [];
  for (const id of itemIds) if (!gd.items.has(id)) problems.push(`${where}: unknown item '${id}'`);
  return problems;
}

/** Problems for WorldModule.validate: species ids missing from the catalog. */
export function speciesProblems(gd: GameData, speciesIds: Iterable<number>, where: string): string[] {
  const problems: string[] = [];
  for (const id of speciesIds) if (!gd.species.has(id)) problems.push(`${where}: unknown species ${id}`);
  return problems;
}

/** Problems for WorldModule.validate: the unknown items of a reward. */
export const rewardProblems = (gd: GameData, reward: { items?: readonly { itemId: string }[] }, where: string) =>
  itemProblems(
    gd,
    (reward.items ?? []).map(item => item.itemId),
    where,
  );

/** An ISO date ("2026-12-01T00:00:00Z") as epoch ms; NaN when it is not one. For season windows and events. */
export const isoMs = (text: string) => Date.parse(text);
