import type { TamerLooksDef } from "../catalog/types.js";

/**
 * What a player picked at character creation besides the body (characterIndex): one index per list of the tamer
 * looks exported from Unity (GameInstance › Tamer Looks), and the height and build slider steps. Mirrors the C#
 * TamerAppearance.
 */
export interface TamerAppearance {
  skin: number;
  hair: number;
  facialHair: number;
  hairColor: number;
  outfit: number;
  outfitColor: number;
  /** Height slider step (0 .. heightSteps). */
  height: number;
  /** Build slider step (0 .. buildSteps). */
  build: number;
}

const FIELDS = ["skin", "hair", "facialHair", "hairColor", "outfit", "outfitColor", "height", "build"] as const;

/** A look with every index at 0. */
export const emptyAppearance = (): TamerAppearance => ({
  skin: 0,
  hair: 0,
  facialHair: 0,
  hairColor: 0,
  outfit: 0,
  outfitColor: 0,
  height: 0,
  build: 0,
});

/** Reads a look sent by a client: every field an integer from 0 to 255, or null. */
export function parseAppearance(raw: unknown): TamerAppearance | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  const look = emptyAppearance();
  for (const field of FIELDS) {
    const value = source[field] ?? 0;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 255) return null;
    look[field] = value;
  }
  return look;
}

/** A stored look as a complete object (fields missing from the document read as 0). */
export function normalizeAppearance(raw: unknown): TamerAppearance {
  return parseAppearance(raw) ?? emptyAppearance();
}

/** The look a body starts with (also the look of a creation request that sends none). */
export function defaultAppearance(looks: TamerLooksDef, body: number): TamerAppearance {
  return { ...emptyAppearance(), ...(looks.bodies[body]?.defaultLook ?? {}) };
}

const fits = (count: number, index: number) => (count <= 0 ? index === 0 : index >= 0 && index < count);

const offered = (parts: { bodies: number[] }[], index: number, body: number) =>
  parts.length === 0 ? index === 0 : index >= 0 && index < parts.length && parts[index].bodies.includes(body);

/**
 * True when the body and every index of the look exist and fit together. Without exported bodies any index from 0
 * to 255 is accepted. Mirrors the C# TamerLooksDef.IsValid.
 */
export function isValidAppearance(looks: TamerLooksDef, body: number, look: TamerAppearance): boolean {
  if (looks.bodies.length === 0) return body >= 0 && body <= 255;
  if (body < 0 || body >= looks.bodies.length) return false;
  if (!fits(looks.skinTones, look.skin) || !fits(looks.hairColors, look.hairColor)) return false;
  if (look.height > looks.heightSteps || look.build > looks.buildSteps) return false;
  if (!offered(looks.hairStyles, look.hair, body) || !offered(looks.facialHair, look.facialHair, body)) return false;
  if (looks.outfits.length === 0) return look.outfit === 0 && look.outfitColor === 0;
  const outfit = looks.outfits[look.outfit];
  if (!outfit || !outfit.bodies.includes(body)) return false;
  return fits(outfit.colors, look.outfitColor);
}
