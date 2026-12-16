/** Random source used by the rules. Server code passes Math.random; tests pass a seeded one. */
export type Rng = () => number;

export const defaultRng: Rng = Math.random;

/** Mulberry32 — tiny deterministic PRNG for tests and per-pet seeds. */
export function seededRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomInt(rng: Rng, min: number, maxInclusive: number) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

export function weightedPick<T extends { weight: number }>(rng: Rng, entries: readonly T[]): T | null {
  let total = 0;
  for (const entry of entries) total += Math.max(0, entry.weight);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const entry of entries) {
    roll -= Math.max(0, entry.weight);
    if (roll < 0) return entry;
  }
  return entries[entries.length - 1] ?? null;
}

/**
 * 32-bit FNV-1a hash of a text (UTF-16 code units): a stable seed for seededRng, e.g. hashSeed(`missions:${day}:${id}`)
 * picks the same "random" content for a player all day, online and offline (C#: Rng.HashSeed).
 */
export function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash >>> 0;
}
