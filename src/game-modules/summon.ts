import { z } from "zod";
import { registerModule, type WorldModule } from "../modules/extensions/world-module.js";
import { itemProblems, speciesProblems } from "../modules/extensions/module-kit.js";
import { fail, ok } from "../modules/world/protocol.js";
import { rollIndividuality } from "../domain/catalog/traits.js";
import { Rarity } from "../domain/catalog/types.js";
import type { GameData } from "../domain/catalog/GameData.js";
import type { PetDto, PetModel } from "../domain/player/PlayerProfile.js";
import type { Rng } from "../domain/rules/Rng.js";
import type { PlayerSession } from "../modules/world/runtime.js";
import { logger } from "../shared/logging/logger.js";

/*
 * Summon (egg hatchery): banners sell pulls for an egg item or gold, x1 or x10 (config.pullCounts). A pull picks a
 * rarity by the banner's weights (rarities without species are left out, so the others share their odds), then a
 * species of that rarity (featured species weigh `featuredMultiplier` times more), and hatches it the way a capture
 * places a pet (world.rewards.grantPet: party if there is room, else storage; Monsterdex caught; nature, IVs and
 * shiny rolled). Pity: the pull that would make `every` pulls in a row below `pity.rarity` is at least that rarity.
 * Room and funds are checked before anything is spent.
 *
 * Config: config.modules.summon (SummonConfigDef in Assets/MonsterTaming/Core/Modules/SummonDefs.cs; authored with the
 * SummonConfig asset, Core/Modules/Client). Saved state: character.moduleData.summon =
 * { pity: { <bannerId>: pulls in a row below the pity rarity }, pulls: { <bannerId>: pets hatched } }.
 * Offline twin: SummonOfflineModule.cs (same requests, replies, codes; rules in SummonRules.cs). Client: SummonApi.cs.
 *
 *   summon.get  → { banners: BannerView[], pullCounts, serverTime }
 *   summon.pull { bannerId, count?: one of pullCounts (1), pay?: "item" | "gold" (item when the banner has an egg) } →
 *               { results: [{ pet: PetDto, rarity, isNew, shiny, featured, guaranteed }], gold, spent: { gold, items },
 *                 banner: BannerView }
 *               UNKNOWN_BANNER, INVALID, NOT_ACTIVE, STORAGE_FULL, NO_ITEM, NOT_ENOUGH_GOLD
 *   push summon.announce { name, characterId, bannerId, pets: [{ speciesId, rarity, shiny }] } — to the other players
 *               of the map when someone hatches a pet of announce.minRarity or above, or a shiny one (announce.shiny).
 *   event summonPulled { s, bannerId, pay, results: [{ pet, rarity, isNew, featured, guaranteed }] } — after the pets
 *               were given (missions, season pass, achievements can count hatches).
 */

/** Request and push names (client: SummonApi). */
export const SUMMON = { get: "summon.get", pull: "summon.pull", announce: "summon.announce" } as const;

const RARITIES = Rarity.options;
/** Position of a rarity from Common (0) to Legendary (4); -1 when it is not one. */
export const rarityRank = (rarity: string) => RARITIES.indexOf(rarity as Rarity);

/* ----------------------------------------------- config ----------------------------------------------- */

const weight = z.number().min(0).default(0);
/** Relative odds of each rarity, on any scale (70 / 27 / 3 or 0.7 / 0.27 / 0.03). */
const RarityWeights = z.object({ Common: weight, Uncommon: weight, Rare: weight, Epic: weight, Legendary: weight });

/**
 * "2026-12-01T00:00:00Z" / "2026-12-01T09:30+02:00": an ISO date with a time zone (without one, JS reads local time).
 * Read field by field, the same way as SummonRules.DateMs in C# (Date.parse would roll Feb 30 over to March).
 */
const ISO_DATE =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]{1,3}))?)?(?:Z|([+-])([0-9]{2}):([0-9]{2}))$/;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** An ISO date of the config as epoch ms; null for "" (no limit) or text that is not a valid one with a time zone. */
export function bannerDateMs(text: string): number | null {
  const match = ISO_DATE.exec(text);
  if (!match) return null;
  const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map(group => Number(match[group]));
  const second = Number(match[6] ?? "0");
  const millis = Number((match[7] ?? "0").padEnd(3, "0"));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = month === 2 && leap ? 29 : MONTH_DAYS[month - 1];
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > days || hour > 23 || minute > 59 || second > 59)
    return null;
  let offset = 0;
  if (match[8]) {
    const offsetHours = Number(match[9]);
    const offsetMinutes = Number(match[10]);
    if (offsetHours > 23 || offsetMinutes > 59) return null;
    offset = (match[8] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  }
  return Date.UTC(year, month - 1, day, hour, minute, second, millis) - offset;
}

const BannerDate = z
  .string()
  .refine(
    text => text === "" || bannerDateMs(text) !== null,
    "expected an ISO date with a time zone (2026-12-01T00:00:00Z), or empty for no limit",
  )
  .default("");

/** One banner (SummonConfigDef.Banner in C#: same field names and defaults). */
export const SummonBanner = z.object({
  /** Unique id: the pull's bannerId and the key of the player's pity counter. */
  id: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, "1-40 letters, digits, _ or -, starting with a letter or digit"),
  name: z.string().default(""),
  description: z.string().default(""),
  /** Item a pull consumes `eggCost` of; null: the banner takes gold only. */
  eggItemId: z.string().nullable().default(null),
  eggCost: z.number().int().min(1).max(999).default(1),
  /** Gold a pull costs; 0: the banner takes eggs only. */
  goldCost: z.number().int().min(0).max(999_999_999).default(0),
  rarityWeights: RarityWeights.default({ Common: 0, Uncommon: 0, Rare: 0, Epic: 0, Legendary: 0 }),
  /** After `every - 1` pulls in a row below `rarity`, the next one is `rarity` or better. null: no pity. */
  pity: z
    .object({ rarity: Rarity.default("Rare"), every: z.number().int().min(1).max(1000).default(10) })
    .nullable()
    .default(null),
  /** Species that weigh `featuredMultiplier` times more than the others of their rarity. */
  featured: z.array(z.number().int()).default([]),
  featuredMultiplier: z.number().min(1).max(1000).default(3),
  /** Only these species, catchable or not (egg exclusives); empty: every catchable species. */
  pool: z.array(z.number().int()).default([]),
  /** Level the pets hatch at (capped by their species' max level). */
  petLevel: z.number().int().min(1).default(5),
  /** Open from / until ("" = no limit). A banner not open yet is listed as upcoming; an ended one is hidden. */
  startsAt: BannerDate,
  endsAt: BannerDate,
});
export type SummonBanner = z.infer<typeof SummonBanner>;

/** config.modules.summon (SummonConfigDef in C#: same field names and defaults). */
export const SummonConfig = z.object({
  banners: z.array(SummonBanner).default([]),
  /** Pull sizes the client may ask for (x1, x10); a pull of `count` costs count times the banner's price. */
  pullCounts: z.array(z.number().int().min(1).max(100)).min(1).default([1, 10]),
  /** Who hatches a pet of `minRarity` or above (null: never), or a shiny one (`shiny`), is told to the map. */
  announce: z
    .object({ minRarity: Rarity.nullable().default("Rare"), shiny: z.boolean().default(true) })
    .default({ minRarity: "Rare", shiny: true }),
});
export type SummonConfig = z.infer<typeof SummonConfig>;

/* ------------------------------------- rules (C# twin: SummonRules.cs) ------------------------------------- */

export interface PoolSpecies {
  speciesId: number;
  weight: number;
  featured: boolean;
}

export interface PoolTier {
  rarity: Rarity;
  weight: number;
  species: PoolSpecies[];
}

/**
 * What a banner hatches: its rarities in order (Common first) with the banner's weight, each with its species sorted
 * by id (weight 1, featured ones featuredMultiplier). Rarities without species are left out.
 */
export function bannerPool(gd: GameData, banner: SummonBanner): PoolTier[] {
  const featured = new Set(banner.featured);
  const only = new Set(banner.pool);
  const tiers: PoolTier[] = RARITIES.map(rarity => ({ rarity, weight: banner.rarityWeights[rarity], species: [] }));
  const catalog = [...gd.species.values()].sort((left, right) => left.id - right.id);
  for (const species of catalog) {
    if (only.size > 0 ? !only.has(species.id) : !species.catchable) continue;
    const rank = rarityRank(species.rarity);
    if (rank < 0) continue;
    const isFeatured = featured.has(species.id);
    tiers[rank].species.push({
      speciesId: species.id,
      weight: isFeatured ? banner.featuredMultiplier : 1,
      featured: isFeatured,
    });
  }
  return tiers.filter(tier => tier.species.length > 0);
}

/** Weighted pick; entries without a positive weight are never picked; null when none has one. */
export function pickWeighted<T extends { weight: number }>(rng: Rng, entries: readonly T[]): T | null {
  let total = 0;
  for (const entry of entries) if (entry.weight > 0) total += entry.weight;
  if (!(total > 0)) return null;
  let roll = rng() * total;
  let last: T | null = null;
  for (const entry of entries) {
    if (!(entry.weight > 0)) continue;
    last = entry;
    roll -= entry.weight;
    if (roll < 0) return entry;
  }
  return last;
}

export interface SummonPick {
  speciesId: number;
  rarity: Rarity;
  featured: boolean;
  /** Forced by pity. */
  guaranteed: boolean;
  /** The pity counter after this pull (0 without pity). */
  pityCount: number;
}

/**
 * Rolls `count` pulls: a rarity by weight, then one of its species by weight (one rng call each). With pity, a pull
 * that would make `every` in a row below `pity.rarity` picks among that rarity and the ones above it (by weight, or
 * the lowest when none has weight). Returns the picks and the pity counter afterwards.
 */
export function rollPulls(
  pool: readonly PoolTier[],
  pity: SummonBanner["pity"],
  pityCount: number,
  count: number,
  rng: Rng,
): { picks: SummonPick[]; pityCount: number } {
  const picks: SummonPick[] = [];
  const pityRank = pity ? rarityRank(pity.rarity) : -1;
  const guaranteedTiers = pity ? pool.filter(tier => rarityRank(tier.rarity) >= pityRank) : [];
  let counter = pity ? Math.max(0, pityCount) : 0;
  for (let i = 0; i < count; i++) {
    const forced = pity !== null && guaranteedTiers.length > 0 && counter + 1 >= pity.every;
    const tier = forced ? (pickWeighted(rng, guaranteedTiers) ?? guaranteedTiers[0]) : pickWeighted(rng, pool);
    if (!tier) break;
    const species = pickWeighted(rng, tier.species);
    if (!species) break;
    if (pity) counter = rarityRank(tier.rarity) >= pityRank ? 0 : counter + 1;
    picks.push({
      speciesId: species.speciesId,
      rarity: tier.rarity,
      featured: species.featured,
      guaranteed: forced,
      pityCount: counter,
    });
  }
  return { picks, pityCount: counter };
}

export interface SummonRate {
  rarity: Rarity;
  chance: number;
  species: { speciesId: number; chance: number; featured: boolean }[];
}

/** The odds a pull shows (pity aside): each rarity with weight, then each of its species (chances sum to 1). */
export function bannerRates(pool: readonly PoolTier[]): SummonRate[] {
  let total = 0;
  for (const tier of pool) if (tier.weight > 0) total += tier.weight;
  const rates: SummonRate[] = [];
  if (!(total > 0)) return rates;
  for (const tier of pool) {
    if (!(tier.weight > 0)) continue;
    const chance = tier.weight / total;
    let speciesTotal = 0;
    for (const entry of tier.species) speciesTotal += entry.weight;
    rates.push({
      rarity: tier.rarity,
      chance,
      species: tier.species.map(entry => ({
        speciesId: entry.speciesId,
        chance: (chance * entry.weight) / speciesTotal,
        featured: entry.featured,
      })),
    });
  }
  return rates;
}

/** Whether a banner takes pulls at `at` (wall clock ms). */
export function bannerOpen(banner: SummonBanner, at: number) {
  const starts = bannerDateMs(banner.startsAt);
  const ends = bannerDateMs(banner.endsAt);
  return (starts === null || at >= starts) && (ends === null || at < ends);
}

const bannerEnded = (banner: SummonBanner, at: number) => {
  const ends = bannerDateMs(banner.endsAt);
  return ends !== null && at >= ends;
};

/** Why a banner cannot be offered with this catalog ([] when it can); `where` names it. Same texts in C#. */
export function bannerProblems(gd: GameData, banner: SummonBanner, where: string): string[] {
  const problems: string[] = [];
  if (banner.eggItemId) problems.push(...itemProblems(gd, [banner.eggItemId], where));
  problems.push(...speciesProblems(gd, banner.featured, where), ...speciesProblems(gd, banner.pool, where));
  if (!banner.eggItemId && banner.goldCost <= 0) problems.push(`${where}: costs nothing (set eggItemId or goldCost)`);
  const pool = bannerPool(gd, banner);
  if (!pool.some(tier => tier.weight > 0))
    problems.push(`${where}: nothing to hatch (no species in a rarity with a weight)`);
  const pity = banner.pity;
  if (pity && !pool.some(tier => rarityRank(tier.rarity) >= rarityRank(pity.rarity)))
    problems.push(`${where}: no species of the pity rarity (${pity.rarity}) or above`);
  for (const id of new Set(banner.featured))
    if (gd.species.has(id) && !pool.some(tier => tier.species.some(entry => entry.speciesId === id)))
      problems.push(`${where}: featured species ${id} is not in the banner's pool`);
  const starts = bannerDateMs(banner.startsAt);
  const ends = bannerDateMs(banner.endsAt);
  if (starts !== null && ends !== null && ends <= starts) problems.push(`${where}: endsAt is not after startsAt`);
  return problems;
}

/**
 * The banners that can be offered (the first of each id, without problems), and the problems of the others.
 * The boot check refuses a config with problems; a room set up with one anyway leaves those banners out.
 */
export function usableBanners(gd: GameData, config: SummonConfig): { banners: SummonBanner[]; problems: string[] } {
  const banners: SummonBanner[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  config.banners.forEach((banner, i) => {
    const where = `banners[${i}] (${banner.id})`;
    const found = seen.has(banner.id) ? [`${where}: duplicate id`] : bannerProblems(gd, banner, where);
    seen.add(banner.id);
    if (found.length) problems.push(...found);
    else banners.push(banner);
  });
  return { banners, problems };
}

/* ----------------------------------------------- module ----------------------------------------------- */

/** Test hooks (null: the room's rng, Date.now): the randomness and wall clock of every room's summon module. */
export const summonHooks: { rng: Rng | null; now: (() => number) | null } = { rng: null, now: null };

/** A pet hatched by a pull (the summonPulled event). */
export interface SummonHatch {
  pet: PetModel;
  rarity: Rarity;
  isNew: boolean;
  featured: boolean;
  guaranteed: boolean;
}

declare module "../modules/world/game-events.js" {
  interface GameEventMap {
    /** Pets hatched on a summon banner (summon module), after they were given: one event per pull request. */
    summonPulled: { s: PlayerSession; bannerId: string; pay: "item" | "gold"; results: SummonHatch[] };
  }
}

type Counters = Record<string, number>;
const countersIn = (value: unknown): Counters =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Counters) : {};
const counterOf = (counters: Counters, id: string) => {
  const value = Object.hasOwn(counters, id) ? counters[id] : 0;
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
};
const isAbsent = (value: unknown) => value === undefined || value === null;

export const summonModule: WorldModule<SummonConfig> = {
  name: "summon",
  config: SummonConfig,
  validate: (config, gd) => usableBanners(gd, config).problems,
  setup(ctx) {
    const gd = ctx.world.gd;
    const usable = usableBanners(gd, ctx.config);
    for (const problem of usable.problems) logger.warn(`config.modules.summon: ${problem} (banner left out)`);
    const byId = new Map(usable.banners.map(banner => [banner.id, banner]));
    const pools = new Map(usable.banners.map(banner => [banner.id, bannerPool(gd, banner)]));
    const now = () => (summonHooks.now ?? Date.now)();

    const view = (session: PlayerSession, banner: SummonBanner, at: number) => {
      const state = ctx.state(session);
      const pity = banner.pity;
      const count = pity ? counterOf(countersIn(state.pity), banner.id) : 0;
      const eggItemId = banner.eggItemId || null;
      return {
        id: banner.id,
        name: banner.name,
        description: banner.description,
        eggItemId,
        eggCost: banner.eggCost,
        goldCost: banner.goldCost,
        eggsOwned: eggItemId ? session.profile.count("bag", eggItemId) : 0,
        petLevel: banner.petLevel,
        featured: [...banner.featured],
        featuredMultiplier: banner.featuredMultiplier,
        pity: pity ? { rarity: pity.rarity, every: pity.every, count, left: Math.max(1, pity.every - count) } : null,
        pulls: counterOf(countersIn(state.pulls), banner.id),
        active: bannerOpen(banner, at),
        startsAt: bannerDateMs(banner.startsAt) ?? 0,
        endsAt: bannerDateMs(banner.endsAt) ?? 0,
        rates: bannerRates(pools.get(banner.id) ?? []),
      };
    };

    const announce = (session: PlayerSession, bannerId: string, pets: { pet: PetDto; rarity: Rarity }[]) => {
      const rule = ctx.config.announce;
      const minRank = rule.minRarity ? rarityRank(rule.minRarity) : Number.POSITIVE_INFINITY;
      const told = pets
        .filter(entry => rarityRank(entry.rarity) >= minRank || (rule.shiny && entry.pet.shiny))
        .map(entry => ({ speciesId: entry.pet.speciesId, rarity: entry.rarity, shiny: entry.pet.shiny }));
      if (!told.length) return;
      const character = session.profile.character;
      const message = { name: character.name, characterId: character.id, bannerId, pets: told };
      for (const other of ctx.world.sessions.values())
        if (other !== session && !other.profile.blocked.has(character.id)) ctx.send(other, SUMMON.announce, message);
    };

    ctx.request(SUMMON.get, session => {
      const at = now();
      return ok({
        banners: usable.banners.filter(banner => !bannerEnded(banner, at)).map(banner => view(session, banner, at)),
        pullCounts: [...ctx.config.pullCounts],
        serverTime: at,
      });
    });

    ctx.request(
      SUMMON.pull,
      (session, payload) => {
        const banner = byId.get(typeof payload.bannerId === "string" ? payload.bannerId : "");
        if (!banner) return fail("UNKNOWN_BANNER");
        const count = isAbsent(payload.count) ? 1 : payload.count;
        if (typeof count !== "number" || !Number.isInteger(count) || !ctx.config.pullCounts.includes(count))
          return fail("INVALID");
        const eggItemId = banner.eggItemId || null;
        const pay = isAbsent(payload.pay) ? (eggItemId ? "item" : "gold") : payload.pay;
        if (pay !== "item" && pay !== "gold") return fail("INVALID");
        if (pay === "item" ? !eggItemId : banner.goldCost <= 0) return fail("INVALID");
        const at = now();
        if (!bannerOpen(banner, at)) return fail("NOT_ACTIVE");
        // Every check before anything is spent: room for all the pets, then the price.
        if (ctx.world.rewards.petRoom(session) < count) return fail("STORAGE_FULL");
        const profile = session.profile;
        const character = profile.character;
        const eggs = pay === "item" ? banner.eggCost * count : 0;
        const gold = pay === "gold" ? banner.goldCost * count : 0;
        if (eggItemId && eggs > 0 && profile.count("bag", eggItemId) < eggs) return fail("NO_ITEM");
        if (character.gold < gold) return fail("NOT_ENOUGH_GOLD");

        if (eggItemId && eggs > 0) profile.removeItem("bag", eggItemId, eggs);
        character.gold -= gold;
        profile.markDirty();
        const rng = summonHooks.rng ?? ctx.world.rng;
        const saved = ctx.state(session);
        const pity = countersIn(saved.pity);
        const pulls = countersIn(saved.pulls);
        const rolled = rollPulls(pools.get(banner.id) ?? [], banner.pity, counterOf(pity, banner.id), count, rng);
        const hatched: { pick: SummonPick; pet: PetModel; dto: PetDto; isNew: boolean }[] = [];
        let failure = "STORAGE_FULL";
        for (const pick of rolled.picks) {
          const ind = rollIndividuality(gd, rng);
          const granted = ctx.world.rewards.grantPet(session, pick.speciesId, banner.petLevel, {
            source: `summon:${banner.id}`,
            ind,
          });
          if ("error" in granted) {
            failure = granted.error;
            break;
          }
          hatched.push({ pick, pet: granted.pet, dto: granted.dto, isNew: granted.newEntry });
        }
        // Room and species were checked, so every pull hatches; should one not, its price goes back.
        const missing = count - hatched.length;
        if (missing > 0) {
          logger.error(`summon: ${missing} of ${count} pulls on '${banner.id}' did not hatch (${failure}): refunded`);
          if (eggItemId && eggs > 0) profile.addItem(gd, "bag", eggItemId, banner.eggCost * missing);
          if (gold > 0) character.gold += banner.goldCost * missing;
        }
        ctx.profileChanged(session);
        if (!hatched.length) return fail(failure);

        const last = hatched[hatched.length - 1];
        if (banner.pity) saved.pity = { ...pity, [banner.id]: last.pick.pityCount };
        saved.pulls = { ...pulls, [banner.id]: counterOf(pulls, banner.id) + hatched.length };
        ctx.saveLater(session);
        const spentEggs = eggs > 0 ? banner.eggCost * hatched.length : 0;
        const spentGold = gold > 0 ? banner.goldCost * hatched.length : 0;
        ctx.world.events.emit("summonPulled", {
          s: session,
          bannerId: banner.id,
          pay,
          results: hatched.map(entry => ({
            pet: entry.pet,
            rarity: entry.pick.rarity,
            isNew: entry.isNew,
            featured: entry.pick.featured,
            guaranteed: entry.pick.guaranteed,
          })),
        });
        announce(
          session,
          banner.id,
          hatched.map(entry => ({ pet: entry.dto, rarity: entry.pick.rarity })),
        );
        return ok({
          results: hatched.map(entry => ({
            pet: entry.dto,
            rarity: entry.pick.rarity,
            isNew: entry.isNew,
            shiny: entry.pet.shiny,
            featured: entry.pick.featured,
            guaranteed: entry.pick.guaranteed,
          })),
          gold: character.gold,
          spent: {
            gold: spentGold,
            items: spentEggs > 0 && eggItemId ? [{ itemId: eggItemId, quantity: spentEggs }] : [],
          },
          banner: view(session, banner, at),
          saveNow: true,
        });
      },
      "action",
    );
  },
};

registerModule(summonModule);
