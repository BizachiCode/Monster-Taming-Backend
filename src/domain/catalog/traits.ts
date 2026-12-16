import type { GameData } from "./GameData.js";
import type { SpeciesDef } from "./types.js";
import { petStats, type PetStats, type PetTraits } from "../rules/StatRules.js";
import { randomInt, type Rng } from "../rules/Rng.js";

/** Born with the pet (wild spawn, starter) and kept for life: capture, evolution, trade. */
export interface Individuality {
  nature: string;
  ivHp: number;
  ivDamage: number;
  ivDefense: number;
  shiny: boolean;
}

export const NEUTRAL: Individuality = { nature: "", ivHp: 15, ivDamage: 15, ivDefense: 15, shiny: false };

export function rollIndividuality(gd: GameData, rng: Rng): Individuality {
  const petConfig = gd.config.pets;
  return {
    nature: petConfig.natures.length ? petConfig.natures[randomInt(rng, 0, petConfig.natures.length - 1)].id : "",
    ivHp: randomInt(rng, 0, 31),
    ivDamage: randomInt(rng, 0, 31),
    ivDefense: randomInt(rng, 0, 31),
    shiny: rng() < petConfig.shinyChance,
  };
}

export function traitsOf(gd: GameData, ind: Individuality & { heldItemId?: string | null }): PetTraits {
  const nature = gd.config.pets.natures.find(nature => nature.id === ind.nature) ?? null;
  const held = ind.heldItemId ? (gd.items.get(ind.heldItemId)?.held ?? null) : null;
  return { nature, ivHp: ind.ivHp, ivDamage: ind.ivDamage, ivDefense: ind.ivDefense, held };
}

/** Stats of one particular pet: species + level + nature + IVs + held item + the passives unlocked at its level. */
export function statsOf(
  gd: GameData,
  species: SpeciesDef,
  level: number,
  ind: Individuality & { heldItemId?: string | null },
): PetStats {
  const traits = traitsOf(gd, ind);
  const passives = gd.passivesOf(species, level);
  if (passives.length) traits.passives = passives.map(skill => skill.passive?.stats).filter(stats => !!stats);
  return petStats(species, level, traits, gd.config.pets);
}
