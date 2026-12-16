import type { Rng } from "./Rng.js";
import { randomInt } from "./Rng.js";

/**
 * Drops and party shares. Pure, mirrored by MonsterTaming.Rules.LootRules (C#) and
 * checked by the parity fixture with a scripted random sequence, so the call order
 * of rng() is part of the contract.
 */
export interface DropLike {
  itemId: string;
  chance: number;
  min: number;
  max: number;
  minLevel: number;
  maxLevel: number;
}
export interface PoolLike {
  itemId: string;
  weight: number;
  min: number;
  max: number;
  minLevel: number;
  maxLevel: number;
}
export interface TableLike {
  drops: DropLike[];
  rolls: number;
  pool: PoolLike[];
}
export interface RolledItem {
  itemId: string;
  quantity: number;
}

const inLevel = (entry: { minLevel: number; maxLevel: number }, level: number) =>
  level >= entry.minLevel && level <= entry.maxLevel;

/**
 * Species drops, then each table: its drops, then `rolls` weighted picks from its pool
 * (entries of the wild pet's level; itemId "" = nothing). Same items are merged.
 */
export function rollDrops(
  drops: readonly DropLike[],
  tables: readonly TableLike[],
  level: number,
  rng: Rng,
  dropRate: number,
): RolledItem[] {
  const out: RolledItem[] = [];
  const add = (itemId: string, quantity: number) => {
    const existing = out.find(x => x.itemId === itemId);
    if (existing) existing.quantity += quantity;
    else out.push({ itemId, quantity });
  };
  const each = (drop: DropLike) => {
    if (!inLevel(drop, level)) return;
    if (rng() >= Math.min(1, drop.chance * dropRate)) return;
    add(drop.itemId, randomInt(rng, drop.min, Math.max(drop.min, drop.max)));
  };
  for (const drop of drops) each(drop);
  for (const t of tables) {
    for (const drop of t.drops) each(drop);
    const pool = t.pool.filter(pool => pool.weight > 0 && inLevel(pool, level));
    const total = pool.reduce((total, pool) => total + pool.weight, 0);
    for (let i = 0; i < t.rolls && total > 0; i++) {
      let roll = rng() * total;
      let pick = pool[pool.length - 1];
      for (const candidate of pool) {
        if (roll < candidate.weight) {
          pick = candidate;
          break;
        }
        roll -= candidate.weight;
      }
      if (pick.itemId) add(pick.itemId, randomInt(rng, pick.min, Math.max(pick.min, pick.max)));
    }
  }
  return out;
}

/**
 * Exp fraction of each sharing member: the pool grows by bonusPerMember per extra member
 * and is split by weight (all weights 0 = equal split).
 */
export function expShares(weights: readonly number[], bonusPerMember: number): number[] {
  const count = weights.length;
  if (!count) return [];
  const pool = 1 + bonusPerMember * (count - 1);
  const sum = weights.reduce((total, weight) => total + Math.max(0, weight), 0);
  return weights.map(weight => (sum > 0 ? (pool * Math.max(0, weight)) / sum : pool / count));
}
