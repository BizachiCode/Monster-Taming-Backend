import { z } from "zod";
import { Rarity, type SpeciesDef } from "../domain/catalog/types.js";
import type { GameData } from "../domain/catalog/GameData.js";
import { dayIndex, dayStartMs, weekIndex, weekStartMs } from "../domain/rules/ProgressRules.js";
import { hashSeed, seededRng, weightedPick, type Rng } from "../domain/rules/Rng.js";
import { itemProblems, rewardProblems, rewardSchema, type RewardConfig } from "../modules/extensions/module-kit.js";
import { registerModule, type WorldModule } from "../modules/extensions/world-module.js";
import { fail, ok } from "../modules/world/protocol.js";
import type { PlayerSession } from "../modules/world/runtime.js";

/*
 * Daily and weekly missions (config.modules.missions). Every day (at config.daily.resetHourUtc) a tamer gets
 * `dailyCount` missions picked from the `daily` pool, every week (starting on `weekStartsOn`, same hour) `weeklyCount`
 * from the `weekly` pool: weighted picks without repeats, seeded by the day / week and the character id, so they are
 * the same all day for that tamer (and the same in the offline twin, MissionsOfflineModule.cs). Game events count the
 * progress; a completed mission is claimed for its activity points (plus an optional reward), the period's points open
 * the activity chests (`dailyMilestones` / `weeklyMilestones`). Unclaimed missions and chests expire at the reset.
 *
 * Requests (replies are { ok: true, ... } or { ok: false, reason }):
 *   missions.get                                → MissionsStatus (full)
 *   missions.claim          { id }              → { id, period, points, gold, items, tamerExp, status }
 *   missions.claimMilestone { index, period? }  → { index, period, gold, items, tamerExp, status }
 *                                                 (period "daily", the default, or "weekly")
 * Push missions.progress: a MissionsStatus; `full: false` lists only the missions that changed (progress, claim),
 * `full: true` (a new day or week, or the first look) lists all of them.
 * Event: every claimed mission emits `missionPoints { s, points, source: "missions:<id>" }` (the season pass turns it
 * into season exp). Errors: INVALID, UNKNOWN_MISSION, ALREADY_CLAIMED, NOT_REACHED, and the reward ones (GOLD_CAP,
 * CONTAINER_FULL, UNKNOWN_ITEM).
 * Unity: MissionsConfig asset (Core/Modules/Client), client API MissionsApi, shared DTOs MissionsDefs.cs.
 */

/** What a mission counts; each kind follows one game event (CONTENT_SPEC). Same list as MissionRules.Kinds (C#). */
export const MISSION_KINDS = [
  "defeat",
  "capture",
  "castSkills",
  "heal",
  "claimDaily",
  "completeQuest",
  "evolve",
  "shopBuy",
  "useItem",
  "dexNew",
] as const;
export type MissionKind = (typeof MISSION_KINDS)[number];

/** Kinds about a species (filters `element` and `rarity`). */
const SPECIES_KINDS: ReadonlySet<string> = new Set(["defeat", "capture", "evolve", "dexNew"]);
/** Kinds the `element` filter applies to: the species' elements, or the skill's element for castSkills. */
const ELEMENT_KINDS: ReadonlySet<string> = new Set([...SPECIES_KINDS, "castSkills"]);
/** Kinds about an item (filter `itemId`). */
const ITEM_KINDS: ReadonlySet<string> = new Set(["shopBuy", "useItem"]);

export type MissionPeriod = "daily" | "weekly";
const PERIODS: readonly MissionPeriod[] = ["daily", "weekly"];

export const MISSIONS_PROGRESS = "missions.progress";

const emptyReward = (): RewardConfig => ({ gold: 0, items: [], tamerExp: 0 });

const MissionDef = z.object({
  /** Unique among the daily and weekly missions (missions.claim { id }). */
  id: z.string().regex(/^[A-Za-z0-9_.-]{1,48}$/, "1 to 48 letters, digits, _ . or -"),
  kind: z.enum(MISSION_KINDS),
  /** How many times the counted thing must happen. */
  target: z.number().int().min(1).max(1_000_000).default(1),
  /** Activity points the claim gives (and season exp through the missionPoints event). */
  points: z.number().int().min(0).max(100_000).default(10),
  /** Relative chance to be among a day's (week's) picks; 0 = never picked. */
  weight: z.number().min(0).max(1_000_000).default(1),
  /** Only offered to tamers of at least this level (when the day / week is picked). */
  minLevel: z.number().int().min(1).default(1),
  /** Filter (empty = any): an element of the species (defeat, capture, evolve, dexNew) or of the skill (castSkills). */
  element: z.string().default(""),
  /** Filter (empty = any): the species' rarity (defeat, capture, evolve, dexNew). */
  rarity: z.string().default(""),
  /** Filter (empty = any): the item bought (shopBuy) or used (useItem). */
  itemId: z.string().default(""),
  /** Text of the mission ("Defeat {target} wild monsters"); empty = the client's text for the kind. */
  title: z.string().max(200).default(""),
  /** Paid on claim besides the points (optional). */
  reward: rewardSchema.default(emptyReward),
});
export type MissionDef = z.infer<typeof MissionDef>;

const MilestoneDef = z.object({
  /** Activity points of the day (week) that open this chest. */
  points: z.number().int().min(1).max(1_000_000),
  reward: rewardSchema.default(emptyReward),
});

/** config.modules.missions (same field names and defaults as MissionsConfigDef in Core/Modules/MissionsDefs.cs). */
const MissionsConfig = z.object({
  /** Missions picked each day from `daily`. */
  dailyCount: z.number().int().min(0).max(50).default(5),
  /** Missions picked each week from `weekly`. */
  weeklyCount: z.number().int().min(0).max(50).default(3),
  /** Day the weeks start on, 0 Sunday … 6 Saturday (at config.daily.resetHourUtc, like the days). */
  weekStartsOn: z.number().int().min(0).max(6).default(1),
  daily: z
    .array(MissionDef)
    .max(500)
    .default(() => []),
  weekly: z
    .array(MissionDef)
    .max(500)
    .default(() => []),
  /** Chests opened by the day's activity points. */
  dailyMilestones: z
    .array(MilestoneDef)
    .max(50)
    .default(() => []),
  /** Chests opened by the week's activity points (weekly missions). */
  weeklyMilestones: z
    .array(MilestoneDef)
    .max(50)
    .default(() => []),
});
export type MissionsConfig = z.infer<typeof MissionsConfig>;

/** Wall clock and reset polling of the module. Tests replace them (before the room is set up). */
export const missionsRuntime = { now: () => Date.now(), resetCheckMs: 15_000 };

/* ------------------------------------ rules (C#: MissionRules) ------------------------------------ */

/**
 * A day's (week's) missions: up to `count` weighted picks without repeats among the pool entries the tamer's level
 * allows, in id order (ordinal) so the result does not depend on the pool's order. Same as MissionRules.Pick.
 */
export function pickMissions<T extends { id: string; weight: number; minLevel: number }>(
  pool: readonly T[],
  count: number,
  level: number,
  rng: Rng,
): T[] {
  const left = pool
    .filter(mission => level >= mission.minLevel)
    .sort((first, second) => (first.id < second.id ? -1 : first.id > second.id ? 1 : 0));
  const picked: T[] = [];
  while (picked.length < count && left.length > 0) {
    const entry = weightedPick(rng, left);
    if (!entry) break;
    picked.push(entry);
    left.splice(left.indexOf(entry), 1);
  }
  return picked;
}

/** Seed text of a period's picks (MissionRules.SeedText): the same picks all day (week) for this tamer. */
export const missionSeed = (period: MissionPeriod, index: number, characterId: number) =>
  `missions:${period}:${index}:${characterId}`;

/** What an event was about, for the mission filters. */
export interface MissionSubject {
  species?: SpeciesDef | null;
  /** castSkills: the skill's element. */
  skillElement?: string | null;
  itemId?: string | null;
}

const sameId = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/**
 * Whether an event fits a mission's filters (element ids compare without case; a filter the kind does not use is
 * ignored). Same as MissionRules.Matches.
 */
export function missionMatches(
  mission: Pick<MissionDef, "kind" | "element" | "rarity" | "itemId">,
  subject: MissionSubject,
): boolean {
  if (mission.element && ELEMENT_KINDS.has(mission.kind)) {
    const elements = mission.kind === "castSkills" ? [subject.skillElement ?? ""] : (subject.species?.elements ?? []);
    if (!elements.some(id => sameId(id, mission.element))) return false;
  }
  if (mission.rarity && SPECIES_KINDS.has(mission.kind) && subject.species?.rarity !== mission.rarity) return false;
  if (mission.itemId && ITEM_KINDS.has(mission.kind) && subject.itemId !== mission.itemId) return false;
  return true;
}

/** Problems of a config against the catalog (boot check; the Unity asset's Validate shows the same ones). */
export function missionsProblems(config: MissionsConfig, gd: GameData): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const elements = [...gd.elements.keys()];
  for (const period of PERIODS)
    config[period].forEach((mission, i) => {
      const where = `${period}[${i}] '${mission.id}'`;
      if (ids.has(mission.id)) problems.push(`${where}: duplicate mission id`);
      ids.add(mission.id);
      if (mission.element) {
        if (!ELEMENT_KINDS.has(mission.kind)) problems.push(`${where}: kind ${mission.kind} has no element filter`);
        else if (!elements.some(id => sameId(id, mission.element)))
          problems.push(`${where}: unknown element '${mission.element}'`);
      }
      if (mission.rarity) {
        if (!SPECIES_KINDS.has(mission.kind)) problems.push(`${where}: kind ${mission.kind} has no rarity filter`);
        else if (!Rarity.safeParse(mission.rarity).success)
          problems.push(`${where}: unknown rarity '${mission.rarity}'`);
      }
      if (mission.itemId) {
        if (!ITEM_KINDS.has(mission.kind)) problems.push(`${where}: kind ${mission.kind} has no item filter`);
        else problems.push(...itemProblems(gd, [mission.itemId], where));
      }
      problems.push(...rewardProblems(gd, mission.reward, where));
    });
  config.dailyMilestones.forEach((entry, i) =>
    problems.push(...rewardProblems(gd, entry.reward, `dailyMilestones[${i}]`)),
  );
  config.weeklyMilestones.forEach((entry, i) =>
    problems.push(...rewardProblems(gd, entry.reward, `weeklyMilestones[${i}]`)),
  );
  return problems;
}

/* ----------------------------------------- saved state ----------------------------------------- */

/** character.moduleData.missions = { daily: PeriodState, weekly: PeriodState } (MissionsSave in C#). */
interface MissionProgress {
  id: string;
  progress: number;
  claimed: boolean;
}

interface PeriodState {
  /** dayIndex (daily) or weekIndex (weekly) these missions belong to. */
  index: number;
  points: number;
  /** Indexes of the chests claimed. */
  milestones: number[];
  missions: MissionProgress[];
}

type MissionsState = Record<MissionPeriod, PeriodState>;

const positive = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : 0);

/** A saved period read defensively (moduleData is plain JSON an operator may edit): null when it is not one. */
function readPeriod(raw: unknown): PeriodState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const saved = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(saved.index)) return null;
  const missions: MissionProgress[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(saved.missions) ? saved.missions : []) {
    if (!entry || typeof entry !== "object") continue;
    const { id, progress, claimed } = entry as Record<string, unknown>;
    if (typeof id !== "string" || seen.has(id)) continue;
    seen.add(id);
    missions.push({ id, progress: positive(progress), claimed: claimed === true });
  }
  const milestones = Array.isArray(saved.milestones)
    ? [...new Set(saved.milestones.filter((index): index is number => Number.isSafeInteger(index) && index >= 0))]
    : [];
  return { index: saved.index as number, points: positive(saved.points), milestones, missions };
}

/** The `period` of a claimMilestone payload ("daily" when absent), or null when it is not one. */
const periodOf = (value: unknown): MissionPeriod | null =>
  value === undefined || value === null || value === "daily" ? "daily" : value === "weekly" ? "weekly" : null;

const isEmptyReward = (reward: RewardConfig) => !reward.gold && !reward.tamerExp && reward.items.length === 0;

/* -------------------------------------------- module -------------------------------------------- */

export const missionsModule: WorldModule<MissionsConfig> = {
  name: "missions",
  config: MissionsConfig,
  validate: (config, gd) => missionsProblems(config, gd),
  setup(ctx) {
    const cfg = ctx.config;
    const world = ctx.world;
    // Mission ids are unique (validate); the first one wins if a config changed at runtime repeats one.
    const defs = new Map<string, { mission: MissionDef; period: MissionPeriod }>();
    for (const period of PERIODS)
      for (const mission of cfg[period]) if (!defs.has(mission.id)) defs.set(mission.id, { mission, period });
    const counted = new Set<string>([...defs.values()].map(entry => entry.mission.kind));
    /** Saved states already read (and repaired) once. */
    const checked = new WeakSet<object>();

    const resetHour = () => world.cfg.daily.resetHourUtc;
    const countOf = (period: MissionPeriod) => (period === "daily" ? cfg.dailyCount : cfg.weeklyCount);
    const chestsOf = (period: MissionPeriod) => (period === "daily" ? cfg.dailyMilestones : cfg.weeklyMilestones);
    const indexOf = (period: MissionPeriod, now: number) =>
      period === "daily" ? dayIndex(now, resetHour()) : weekIndex(now, resetHour(), cfg.weekStartsOn);
    const resetsAt = (period: MissionPeriod, index: number) =>
      period === "daily" ? dayStartMs(index + 1, resetHour()) : weekStartMs(index + 1, resetHour(), cfg.weekStartsOn);

    const fresh = (session: PlayerSession, period: MissionPeriod, index: number): PeriodState => {
      const character = session.profile.character;
      const rng = seededRng(hashSeed(missionSeed(period, index, character.id)));
      const picked = pickMissions(cfg[period], countOf(period), character.level, rng);
      return {
        index,
        points: 0,
        milestones: [],
        missions: picked.map(mission => ({ id: mission.id, progress: 0, claimed: false })),
      };
    };

    /** The tamer's missions now: a new day (week) picks new missions and clears its points and chests. */
    const refresh = (session: PlayerSession) => {
      const saved = ctx.state(session);
      const now = missionsRuntime.now();
      const state = {} as MissionsState;
      let reset = false;
      for (const period of PERIODS) {
        const index = indexOf(period, now);
        let current = checked.has(saved) ? (saved[period] as PeriodState) : readPeriod(saved[period]);
        // A clock that went back keeps the newer period.
        if (!current || current.index < index) {
          current = fresh(session, period, index);
          reset = true;
        }
        saved[period] = state[period] = current;
      }
      checked.add(saved);
      return { state, reset, now };
    };

    const missionInfo = (period: MissionPeriod, entry: MissionProgress, mission: MissionDef) => ({
      id: mission.id,
      period,
      kind: mission.kind,
      title: mission.title,
      target: mission.target,
      progress: Math.min(entry.progress, mission.target),
      points: mission.points,
      element: mission.element,
      rarity: mission.rarity,
      itemId: mission.itemId,
      reward: mission.reward,
      completed: entry.progress >= mission.target,
      claimed: entry.claimed,
    });
    type MissionInfo = ReturnType<typeof missionInfo>;

    /** The period's missions that still exist in the config, in pick order. */
    const missionsOf = (period: MissionPeriod, current: PeriodState) =>
      current.missions.flatMap(entry => {
        const def = defs.get(entry.id);
        return def && def.period === period ? [missionInfo(period, entry, def.mission)] : [];
      });

    const periodStatus = (period: MissionPeriod, current: PeriodState, missions: MissionInfo[]) => ({
      index: current.index,
      resetsAt: resetsAt(period, current.index),
      points: current.points,
      missions,
      milestones: chestsOf(period).map((chest, index) => ({
        index,
        points: chest.points,
        reward: chest.reward,
        reached: current.points >= chest.points,
        claimed: current.milestones.includes(index),
      })),
    });

    /** Missions and chests ready to claim (the menu's red dot). */
    const claimableOf = (state: MissionsState) => {
      let ready = 0;
      for (const period of PERIODS) {
        for (const info of missionsOf(period, state[period])) if (info.completed && !info.claimed) ready++;
        chestsOf(period).forEach((chest, index) => {
          if (state[period].points >= chest.points && !state[period].milestones.includes(index)) ready++;
        });
      }
      return ready;
    };

    /** MissionsStatus: every mission (full), or only `changed` ones (a push after progress or a claim). */
    const statusOf = (state: MissionsState, now: number, changed?: MissionInfo[]) => ({
      full: !changed,
      now,
      daily: periodStatus(
        "daily",
        state.daily,
        changed ? changed.filter(info => info.period === "daily") : missionsOf("daily", state.daily),
      ),
      weekly: periodStatus(
        "weekly",
        state.weekly,
        changed ? changed.filter(info => info.period === "weekly") : missionsOf("weekly", state.weekly),
      ),
      claimable: claimableOf(state),
    });

    /** After a reset: saved later, and the whole new state pushed (HUD red dot, an open missions window). */
    const announce = (session: PlayerSession, state: MissionsState, now: number) => {
      ctx.saveLater(session);
      ctx.send(session, MISSIONS_PROGRESS, statusOf(state, now));
    };

    /** Counts `amount` for the tamer's unclaimed missions of this kind whose filters fit. */
    const track = (session: PlayerSession, kind: MissionKind, amount: number, subject: MissionSubject = {}) => {
      if (!counted.has(kind) || !(amount > 0)) return;
      const { state, reset, now } = refresh(session);
      const changed: MissionInfo[] = [];
      for (const period of PERIODS)
        for (const entry of state[period].missions) {
          const def = defs.get(entry.id);
          if (!def || def.period !== period || def.mission.kind !== kind) continue;
          const mission = def.mission;
          if (entry.claimed || entry.progress >= mission.target || !missionMatches(mission, subject)) continue;
          entry.progress = Math.min(mission.target, entry.progress + amount);
          changed.push(missionInfo(period, entry, mission));
        }
      if (reset) announce(session, state, now);
      else if (changed.length) {
        ctx.saveLater(session);
        ctx.send(session, MISSIONS_PROGRESS, statusOf(state, now, changed));
      }
    };

    /** Pays a claim's reward (all or nothing); an empty reward pays nothing. */
    const pay = (session: PlayerSession, reward: RewardConfig, source: string) => {
      if (isEmptyReward(reward)) return { gold: 0, items: [] as RewardConfig["items"], tamerExp: 0 };
      const paid = world.rewards.grant(session, reward, { source });
      return "error" in paid ? paid : { gold: paid.gold, items: paid.items, tamerExp: paid.tamerExp };
    };

    // The events each kind counts (only the kinds some mission uses are listened to).
    if (counted.has("defeat"))
      ctx.on("rewarded", ({ s: session, wild }) => track(session, "defeat", 1, { species: wild.species }));
    if (counted.has("capture"))
      ctx.on("captured", ({ s: session, wild }) => track(session, "capture", 1, { species: wild.species }));
    if (counted.has("castSkills"))
      ctx.on("skillCast", ({ caster, skillId }) => {
        if (caster.kind !== "pet") return;
        const skill = world.gd.skills.get(skillId);
        if (!skill || skill.category === "basic") return;
        track(caster.owner, "castSkills", 1, { skillElement: skill.elementId });
      });
    if (counted.has("heal")) ctx.on("healed", ({ s: session }) => track(session, "heal", 1));
    if (counted.has("claimDaily")) ctx.on("dailyClaimed", ({ s: session }) => track(session, "claimDaily", 1));
    if (counted.has("completeQuest")) ctx.on("questCompleted", ({ s: session }) => track(session, "completeQuest", 1));
    if (counted.has("evolve"))
      ctx.on("evolved", ({ s: session, toSpeciesId }) =>
        track(session, "evolve", 1, { species: world.gd.species.get(toSpeciesId) }),
      );
    if (counted.has("shopBuy"))
      ctx.on("shopBought", ({ s: session, itemId, quantity }) => track(session, "shopBuy", quantity, { itemId }));
    if (counted.has("useItem"))
      ctx.on("itemUsed", ({ s: session, itemId }) => track(session, "useItem", 1, { itemId }));
    if (counted.has("dexNew"))
      ctx.on("dexNew", ({ s: session, speciesId }) =>
        track(session, "dexNew", 1, { species: world.gd.species.get(speciesId) }),
      );

    // A tamer online at the reset gets the new missions pushed (only tamers who already have missions saved).
    if (defs.size > 0)
      ctx.every(missionsRuntime.resetCheckMs, () => {
        const now = missionsRuntime.now();
        for (const session of world.sessions.values()) {
          const saved = session.profile.character.moduleData.missions;
          if (!saved) continue;
          const due = PERIODS.some(period => {
            const index = (saved[period] as { index?: unknown } | undefined)?.index;
            return typeof index !== "number" || index < indexOf(period, now);
          });
          if (!due) continue;
          const next = refresh(session);
          if (next.reset) announce(session, next.state, next.now);
        }
      });

    ctx.request("missions.get", session => {
      const { state, reset, now } = refresh(session);
      if (reset) announce(session, state, now);
      return ok(statusOf(state, now));
    });

    ctx.request("missions.claim", (session, payload) => {
      const id = payload.id;
      if (typeof id !== "string" || !id) return fail("INVALID");
      const { state, reset, now } = refresh(session);
      if (reset) announce(session, state, now);
      const def = defs.get(id);
      const entry = def && state[def.period].missions.find(mission => mission.id === id);
      if (!def || !entry) return fail("UNKNOWN_MISSION");
      const mission = def.mission;
      if (entry.claimed) return fail("ALREADY_CLAIMED");
      if (entry.progress < mission.target) return fail("NOT_REACHED");
      const paid = pay(session, mission.reward, `missions:${id}`);
      if ("error" in paid) return fail(paid.error);
      entry.claimed = true;
      state[def.period].points += mission.points;
      ctx.saveLater(session);
      if (mission.points > 0)
        world.events.emit("missionPoints", { s: session, points: mission.points, source: `missions:${id}` });
      ctx.send(session, MISSIONS_PROGRESS, statusOf(state, now, [missionInfo(def.period, entry, mission)]));
      return ok({
        id,
        period: def.period,
        points: mission.points,
        ...paid,
        status: statusOf(state, now),
        saveNow: true,
      });
    });

    ctx.request("missions.claimMilestone", (session, payload) => {
      const index = Number.isSafeInteger(payload.index) ? (payload.index as number) : -1;
      const period = periodOf(payload.period);
      const chest = period ? chestsOf(period)[index] : undefined;
      if (!period || !chest) return fail("INVALID");
      const { state, reset, now } = refresh(session);
      if (reset) announce(session, state, now);
      const current = state[period];
      if (current.milestones.includes(index)) return fail("ALREADY_CLAIMED");
      if (current.points < chest.points) return fail("NOT_REACHED");
      const paid = pay(session, chest.reward, `missions:${period}:${index}`);
      if ("error" in paid) return fail(paid.error);
      current.milestones.push(index);
      ctx.saveLater(session);
      ctx.send(session, MISSIONS_PROGRESS, statusOf(state, now, []));
      return ok({ index, period, ...paid, status: statusOf(state, now), saveNow: true });
    });
  },
};

registerModule(missionsModule);
