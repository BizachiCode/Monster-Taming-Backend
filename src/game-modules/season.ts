import { z } from "zod";
import type { ItemStackDto } from "../domain/player/PlayerProfile.js";
import { itemProblems, rewardProblems, rewardSchema, type RewardConfig } from "../modules/extensions/module-kit.js";
import { registerModule, type WorldModule } from "../modules/extensions/world-module.js";
import { fail, ok } from "../modules/world/protocol.js";
import type { PlayerSession } from "../modules/world/runtime.js";
import type { Granted } from "../modules/world/systems/rewards.js";
import { SYSTEM_MAIL_TEXTS, systemMailText } from "../modules/mail/mail.service.js";
import { logger } from "../shared/logging/logger.js";

/*
 * Season pass (config.modules.season). Play earns season exp (xpSources: defeats, captures, mission points, quests,
 * daily claims); every xpPerLevel exp reaches a level, and each level has a reward on the free track and one on the
 * premium track (unlocked for the season by consuming one config.premiumItemId, the Season Ticket). Claims go one
 * by one or all at once. A new seasonId starts everyone over (exp, claims, premium). Once endsAt passes, the rewards
 * reached but not claimed are delivered by themselves (claimOnEnd): to the bag, the rest by mail (endMail); without a
 * mailbox (offline, config.features.mail off) they wait in the state until the bag has room. Without levels (the schema
 * defaults: no season asset exported) the pass is empty: no exp, no pushes, nothing saved.
 *
 * Requests: season.get → status (+ the end-of-season delivery `notice`, returned once) · season.claim { level, track }
 * and season.claimAll → claim result · season.unlockPremium → status. Pushes: season.xp (exp gained),
 * season.settled (rewards delivered without a request: call season.get for the notice).
 * State (character.moduleData.season):
 *   { seasonId, xp, claimedFree, claimedPremium, premium, settled?, pending?, notice? }.
 * Offline twin: Assets/MonsterTaming/Core/Modules/SeasonOfflineModule.cs + SeasonDefs.cs (same names, fields, codes).
 * Client: SeasonApi (Core/Modules/Client/SeasonApi.cs). Settings: the SeasonConfig asset (Core/Modules/Client).
 */

declare module "../modules/world/game-events.js" {
  interface GameEventMap {
    /** The season level went up (one event per level reached), after its season.xp push. */
    seasonLevelUp: { s: PlayerSession; seasonId: string; level: number };
    /** The premium track was unlocked (one config.premiumItemId consumed). */
    seasonPremium: { s: PlayerSession; seasonId: string };
  }
}

/** The reward tracks of every level, in claim order. */
export const SEASON_TRACKS = ["free", "premium"] as const;
export type SeasonTrack = (typeof SEASON_TRACKS)[number];
/** Where the season is on the calendar: before startsAt, running, after endsAt. */
export type SeasonPhase = "upcoming" | "active" | "ended";
/** Ceiling of the exp, gold and quantities a saved state keeps (fits a C# int). */
export const SEASON_CAP = 2_000_000_000;

/** Request and push names (client: SeasonApi). */
export const SeasonMsg = {
  Get: "season.get",
  Claim: "season.claim",
  ClaimAll: "season.claimAll",
  UnlockPremium: "season.unlockPremium",
  Xp: "season.xp",
  Settled: "season.settled",
} as const;

/** The season calendar's clock: the wall clock (epoch ms), not the room clock. Tests move it. */
export const seasonClock = { now: () => Date.now() };

/* ----------------------------------------- pure rules (C#: SeasonRules) ----------------------------------------- */

const ISO_TIME =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]{1,9}))?)?(Z|[+-][0-9]{2}:[0-9]{2}))?$/;

/**
 * An ISO 8601 date ("2026-12-01": midnight UTC) or date-time with its zone ("2026-12-01T18:00Z",
 * "2026-12-01T18:00:00.250+02:00") as epoch ms; null for "" (no bound); NaN for anything else, a date-time without a
 * zone included (it would depend on the machine's time zone). Years from 1970. C#: SeasonRules.TryParseTime.
 */
export function seasonTimeMs(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const match = ISO_TIME.exec(trimmed);
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const millis = Number((match[7] ?? "").slice(0, 3).padEnd(3, "0"));
  const zone = match[8] ?? "Z";
  const zoneHours = zone === "Z" ? 0 : Number(zone.slice(1, 3));
  const zoneMinutes = zone === "Z" ? 0 : Number(zone.slice(4, 6));
  if (year < 1970 || month < 1 || month > 12 || day < 1) return NaN;
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return NaN;
  if (hour > 23 || minute > 59 || second > 59 || zoneHours > 23 || zoneMinutes > 59) return NaN;
  const offset = (zone.startsWith("-") ? -1 : 1) * (zoneHours * 60 + zoneMinutes);
  return Date.UTC(year, month - 1, day, hour, minute, second, millis) - offset * 60_000;
}

/** Before startsAt: upcoming; from endsAt on: ended; else active (null = no bound). */
export function seasonPhase(startMs: number | null, endMs: number | null, now: number): SeasonPhase {
  if (startMs !== null && now < startMs) return "upcoming";
  if (endMs !== null && now >= endMs) return "ended";
  return "active";
}

/** Levels reached with this much exp: one per xpPerLevel, at most maxLevel (0 = none yet). */
export const seasonLevel = (xp: number, xpPerLevel: number, maxLevel: number) =>
  Math.max(0, Math.min(maxLevel, Math.floor(xp / Math.max(1, xpPerLevel))));

/** Exp into the next level (0 … xpPerLevel − 1); xpPerLevel once all are reached (a full bar); 0 without levels. */
export function seasonLevelXp(xp: number, xpPerLevel: number, maxLevel: number) {
  if (maxLevel <= 0) return 0;
  const per = Math.max(1, xpPerLevel);
  const level = seasonLevel(xp, per, maxLevel);
  return level >= maxLevel ? per : xp - level * per;
}

interface RewardLike {
  gold?: number;
  items?: readonly ItemStackDto[];
  tamerExp?: number;
}

/** Nothing to pay: no gold, no items, no tamer exp. */
export const isEmptyReward = (reward: RewardLike | undefined) =>
  !reward || ((reward.gold ?? 0) <= 0 && (reward.tamerExp ?? 0) <= 0 && (reward.items ?? []).length === 0);

/** Rewards added up: gold, tamer exp, items by id in the order they first appear (each sum capped at SEASON_CAP). */
export function mergeRewards(rewards: readonly RewardLike[]) {
  const items = new Map<string, number>();
  let gold = 0;
  let tamerExp = 0;
  for (const reward of rewards) {
    gold = Math.min(SEASON_CAP, gold + (reward.gold ?? 0));
    tamerExp = Math.min(SEASON_CAP, tamerExp + (reward.tamerExp ?? 0));
    for (const stack of reward.items ?? [])
      items.set(stack.itemId, Math.min(SEASON_CAP, (items.get(stack.itemId) ?? 0) + stack.quantity));
  }
  return { gold, items: [...items].map(([itemId, quantity]) => ({ itemId, quantity })), tamerExp };
}

/** A reward claimed at the end of a season, saved until it is paid (the bag was full and there was no mailbox). */
export interface SeasonPending {
  seasonId: string;
  level: number;
  track: SeasonTrack;
  gold: number;
  items: ItemStackDto[];
  tamerExp: number;
}

/** What the end-of-season delivery paid: returned once by season.get. `pending` = rewards still waiting for room. */
export interface SeasonNotice {
  seasonId: string;
  rewards: number;
  gold: number;
  items: ItemStackDto[];
  tamerExp: number;
  mailed: { gold: number; items: ItemStackDto[] } | null;
  pending: number;
}

/** character.moduleData.season. */
export interface SeasonState {
  seasonId: string;
  xp: number;
  claimedFree: number[];
  claimedPremium: number[];
  premium: boolean;
  /** The ended season's unclaimed rewards were moved to `pending` (claimOnEnd). */
  settled?: true;
  pending?: SeasonPending[];
  notice?: SeasonNotice;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isWhole = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= SEASON_CAP;
const amount = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(SEASON_CAP, Math.max(0, Math.floor(value))) : 0;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const levelList = (value: unknown) =>
  [...new Set((Array.isArray(value) ? value : []).filter(entry => isWhole(entry, 1)) as number[])].sort(
    (left, right) => left - right,
  );
const itemList = (value: unknown): ItemStackDto[] =>
  (Array.isArray(value) ? value : []).flatMap(entry =>
    isRecord(entry) && typeof entry.itemId === "string" && entry.itemId && isWhole(entry.quantity, 1)
      ? [{ itemId: entry.itemId, quantity: entry.quantity }]
      : [],
  );

function pendingOf(value: unknown): SeasonPending | null {
  if (!isRecord(value) || !isWhole(value.level, 1) || (value.track !== "free" && value.track !== "premium"))
    return null;
  const entry: SeasonPending = {
    seasonId: text(value.seasonId),
    level: value.level,
    track: value.track,
    gold: amount(value.gold),
    items: itemList(value.items),
    tamerExp: amount(value.tamerExp),
  };
  return isEmptyReward(entry) ? null : entry;
}

function noticeOf(value: unknown): SeasonNotice | null {
  if (!isRecord(value) || !isWhole(value.rewards, 1)) return null;
  const mailed = isRecord(value.mailed)
    ? { gold: amount(value.mailed.gold), items: itemList(value.mailed.items) }
    : null;
  return {
    seasonId: text(value.seasonId),
    rewards: value.rewards,
    gold: amount(value.gold),
    items: itemList(value.items),
    tamerExp: amount(value.tamerExp),
    mailed: mailed && !isEmptyReward(mailed) ? mailed : null,
    pending: amount(value.pending),
  };
}

/** A saved state as read back (any JSON): wrong or missing fields get their empty values. C#: SeasonState.Load. */
export function normalizeSeasonState(raw: Record<string, unknown>): SeasonState {
  const state: SeasonState = {
    seasonId: text(raw.seasonId),
    xp: amount(raw.xp),
    claimedFree: levelList(raw.claimedFree),
    claimedPremium: levelList(raw.claimedPremium),
    premium: raw.premium === true,
  };
  if (raw.settled === true) state.settled = true;
  const pending = (Array.isArray(raw.pending) ? raw.pending : []).map(pendingOf).filter(entry => entry !== null);
  if (pending.length) state.pending = pending;
  const notice = noticeOf(raw.notice);
  if (notice) state.notice = notice;
  return state;
}

/** The claimable rewards in claim order (level by level, free then premium): reached, not claimed, not empty. */
export function seasonClaimable(
  state: SeasonState,
  levels: readonly Record<SeasonTrack, RewardLike>[],
  reachedLevel: number,
): { level: number; track: SeasonTrack }[] {
  const list: { level: number; track: SeasonTrack }[] = [];
  for (let level = 1; level <= Math.min(reachedLevel, levels.length); level++)
    for (const track of SEASON_TRACKS) {
      if (track === "premium" && !state.premium) continue;
      if ((track === "free" ? state.claimedFree : state.claimedPremium).includes(level)) continue;
      if (isEmptyReward(levels[level - 1][track])) continue;
      list.push({ level, track });
    }
  return list;
}

/** Problems of a season window for WorldModule.validate. */
export function seasonWindowProblems(startsAt: string, endsAt: string): string[] {
  const start = seasonTimeMs(startsAt);
  const end = seasonTimeMs(endsAt);
  return start !== null && end !== null && end <= start
    ? [`endsAt (${endsAt}) must be after startsAt (${startsAt})`]
    : [];
}

/* --------------------------------------------------- config --------------------------------------------------- */

const isoBound = z
  .string()
  .refine(value => !Number.isNaN(seasonTimeMs(value) ?? 0), {
    message: 'an ISO 8601 date ("2026-12-01") or date-time with its zone ("2026-12-01T18:00:00Z"), or "" for none',
  })
  .default("");
const trackReward = () => rewardSchema.default(() => ({ gold: 0, items: [], tamerExp: 0 }));
const xpAmount = (fallback: number) => z.number().int().min(0).default(fallback);

/** config.modules.season (same field names and defaults as SeasonConfigDef in Core/Modules/SeasonDefs.cs). */
const SeasonConfig = z.object({
  /** Another id starts a new season: everyone's exp, claims and premium start over. */
  seasonId: z.string().min(1).default("s1"),
  name: z.string().default("Season 1"),
  /** ISO 8601 bounds of the season ("" = none): exp and the premium unlock only count in between. */
  startsAt: isoBound,
  endsAt: isoBound,
  xpPerLevel: z.number().int().min(1).default(1000),
  /** levels[i] = the rewards of level i + 1 (an empty reward is nothing to claim). */
  levels: z.array(z.object({ free: trackReward(), premium: trackReward() })).default([]),
  /** Consumed (1) by season.unlockPremium; "" = the premium track cannot be unlocked. */
  premiumItemId: z.string().default(""),
  /** Season exp per defeat that paid the player, capture, mission point, quest turned in, daily reward claimed. */
  xpSources: z
    .object({
      defeat: xpAmount(10),
      capture: xpAmount(50),
      missionPoint: xpAmount(10),
      questComplete: xpAmount(100),
      dailyClaim: xpAmount(50),
    })
    .prefault({}),
  /** Once endsAt passes, deliver the rewards reached but not claimed (else claimable until the next season). */
  claimOnEnd: z.boolean().default(true),
  /**
   * The system mail that carries what does not fit in the bag at the end. Left at these defaults it is the
   * "season_end" system mail, shown in each player's language; your own texts are shown as written.
   */
  endMail: z
    .object({
      from: z.string().default(SYSTEM_MAIL_TEXTS.season_end.from),
      subject: z.string().default(SYSTEM_MAIL_TEXTS.season_end.subject()),
      body: z.string().default(SYSTEM_MAIL_TEXTS.season_end.body()),
    })
    .prefault({}),
});
export type SeasonConfig = z.infer<typeof SeasonConfig>;

/** The overflow mail of the end of a season: the translated "season_end" system mail while its texts are the
 * defaults. */
function endMailOf(cfg: SeasonConfig) {
  const text = systemMailText("season_end");
  const mail = cfg.endMail;
  const standard = mail.subject === text.subject && mail.body === text.body;
  return { ...mail, template: standard ? text.template : null };
}

/* --------------------------------------------------- module --------------------------------------------------- */

interface Claimed {
  level: number;
  track: SeasonTrack;
}

export const seasonModule: WorldModule<SeasonConfig> = {
  name: "season",
  config: SeasonConfig,
  validate: (config, gd) => [
    ...config.levels.flatMap((level, i) => [
      ...rewardProblems(gd, level.free, `levels[${i}].free`),
      ...rewardProblems(gd, level.premium, `levels[${i}].premium`),
    ]),
    ...(config.premiumItemId ? itemProblems(gd, [config.premiumItemId], "premiumItemId") : []),
    ...seasonWindowProblems(config.startsAt, config.endsAt),
  ],
  setup(ctx) {
    const cfg = ctx.config;
    const startMs = seasonTimeMs(cfg.startsAt);
    const endMs = seasonTimeMs(cfg.endsAt);
    const maxLevel = cfg.levels.length;
    // A season without levels has nothing to play: no exp, no pushes, no saved state; requests answer an empty pass.
    const empty = maxLevel === 0;
    const phaseAt = (now: number) => seasonPhase(startMs, endMs, now);
    const levelOf = (xp: number) => seasonLevel(xp, cfg.xpPerLevel, maxLevel);
    const rewardOf = (level: number, track: SeasonTrack): RewardConfig => cfg.levels[level - 1][track];
    const claimedOf = (state: SeasonState, track: SeasonTrack) =>
      track === "free" ? state.claimedFree : state.claimedPremium;
    const claimable = (state: SeasonState) => seasonClaimable(state, cfg.levels, levelOf(state.xp));
    const markClaimed = (state: SeasonState, { level, track }: Claimed) => {
      const list = claimedOf(state, track);
      if (list.includes(level)) return;
      list.push(level);
      list.sort((left, right) => left - right);
    };

    /** The saved state, normalized in place (ctx.state is the object that is saved). */
    const stateOf = (session: PlayerSession): SeasonState => {
      const raw = ctx.state(session);
      const state = normalizeSeasonState(raw);
      for (const key of Object.keys(raw)) delete raw[key];
      return Object.assign(raw, state) as SeasonState;
    };

    /** A new season for this player: exp, claims and premium start over (rewards still being delivered stay). */
    const startSeason = (state: SeasonState) => {
      state.seasonId = cfg.seasonId;
      state.xp = 0;
      state.claimedFree = [];
      state.claimedPremium = [];
      state.premium = false;
      delete state.settled;
    };

    /** The ended season: every claimable reward is marked claimed and queued for delivery. */
    const settle = (state: SeasonState) => {
      const entries = claimable(state).map(({ level, track }): SeasonPending => {
        markClaimed(state, { level, track });
        const reward = rewardOf(level, track);
        const items = reward.items.map(stack => ({ itemId: stack.itemId, quantity: stack.quantity }));
        return { seasonId: state.seasonId, level, track, gold: reward.gold, items, tamerExp: reward.tamerExp };
      });
      state.settled = true;
      if (entries.length) state.pending = [...(state.pending ?? []), ...entries];
    };

    /** Items the catalog no longer has cannot be paid: they leave the queue (logged). */
    const knownItems = (session: PlayerSession, entry: SeasonPending): SeasonPending => {
      const items = entry.items.filter(stack => ctx.world.gd.items.has(stack.itemId));
      if (items.length === entry.items.length) return entry;
      logger.warn(`season: unknown items dropped from character ${session.profile.character.id}'s ${entry.seasonId}`);
      return { ...entry, items };
    };

    /**
     * Pays the queued end-of-season rewards: all at once (what does not fit is mailed), else, without a mailbox, one
     * reward at a time while they fit (the rest waits). Adds what was paid to the notice and pushes season.settled.
     * True when the queue changed.
     */
    const deliver = (session: PlayerSession, state: SeasonState): boolean => {
      const queued = state.pending ?? [];
      const entries = queued.map(entry => knownItems(session, entry)).filter(entry => !isEmptyReward(entry));
      const dropped = entries.length !== queued.length || entries.some((entry, i) => entry !== queued[i]);
      const delivered: SeasonPending[] = [];
      const paid: Granted[] = [];
      const left: SeasonPending[] = [];
      if (entries.length) {
        const all = ctx.world.rewards.grant(session, mergeRewards(entries), {
          source: `season:${entries[0].seasonId}:end`,
          overflow: "mail",
          mail: endMailOf(cfg),
        });
        if (!("error" in all)) {
          delivered.push(...entries);
          paid.push(all);
        } else
          for (const entry of entries) {
            const one = ctx.world.rewards.grant(session, entry, { source: `season:${entry.level}:${entry.track}` });
            if ("error" in one) left.push(entry);
            else {
              delivered.push(entry);
              paid.push(one);
            }
          }
      }
      if (left.length) state.pending = left;
      else delete state.pending;
      if (!delivered.length) return dropped;
      const before = state.notice;
      const got = mergeRewards([...(before ? [before] : []), ...paid]);
      const mailedParts = [...(before?.mailed ? [before.mailed] : []), ...paid.flatMap(one => one.mailed ?? [])];
      const mailed = mailedParts.length ? mergeRewards(mailedParts) : null;
      state.notice = {
        seasonId: delivered[0].seasonId,
        rewards: (before?.rewards ?? 0) + delivered.length,
        gold: got.gold,
        items: got.items,
        tamerExp: got.tamerExp,
        mailed: mailed ? { gold: mailed.gold, items: mailed.items } : null,
        pending: left.length,
      };
      ctx.send(session, SeasonMsg.Settled, {
        seasonId: delivered[0].seasonId,
        rewards: delivered.length,
        pending: left.length,
      });
      return true;
    };

    /**
     * Every look at a player's season goes through here: the current season starts for them (a new seasonId resets
     * it), an ended season is settled (claimOnEnd), rewards waiting for room are delivered.
     */
    const touch = (session: PlayerSession, now: number) => {
      const state = stateOf(session);
      let changed = false;
      if (state.seasonId !== cfg.seasonId) {
        startSeason(state);
        changed = true;
      }
      const phase = phaseAt(now);
      if (phase !== "ended" && state.settled) {
        // endsAt moved later: the season runs again and will be settled again at its new end.
        delete state.settled;
        changed = true;
      }
      if (phase === "ended" && cfg.claimOnEnd && !state.settled) {
        settle(state);
        changed = true;
      }
      if (state.pending && deliver(session, state)) changed = true;
      if (changed) ctx.saveLater(session);
      return { state, changed };
    };

    const status = (state: SeasonState, now: number, notice: SeasonNotice | null) => ({
      seasonId: cfg.seasonId,
      name: cfg.name,
      phase: phaseAt(now),
      startsAtMs: startMs ?? 0,
      endsAtMs: endMs ?? 0,
      now,
      xp: state.xp,
      level: levelOf(state.xp),
      maxLevel,
      xpPerLevel: cfg.xpPerLevel,
      levelXp: seasonLevelXp(state.xp, cfg.xpPerLevel, maxLevel),
      premium: state.premium,
      premiumItemId: cfg.premiumItemId,
      claimedFree: [...state.claimedFree],
      claimedPremium: [...state.claimedPremium],
      claimable: claimable(state).length,
      pending: state.pending?.length ?? 0,
      claimOnEnd: cfg.claimOnEnd,
      xpSources: cfg.xpSources,
      levels: cfg.levels,
      notice,
    });

    const claimResult = (
      session: PlayerSession,
      state: SeasonState,
      claimed: Claimed[],
      paid: Granted[],
      blocked = "",
    ) => {
      const total = mergeRewards(paid);
      return {
        claimed,
        gold: total.gold,
        items: total.items,
        tamerExp: total.tamerExp,
        tamerLevel: session.profile.character.level,
        tamerLevelUp: paid.some(one => one.tamerLevelUp),
        blocked,
        claimable: claimable(state).length,
        claimedFree: [...state.claimedFree],
        claimedPremium: [...state.claimedPremium],
      };
    };

    /** Season exp from play (only while the season runs): pushes season.xp, then seasonLevelUp per level reached. */
    const gain = (session: PlayerSession, value: number, source: string) => {
      const amountIn = Math.floor(value);
      if (empty || !(amountIn > 0)) return;
      const now = seasonClock.now();
      const { state } = touch(session, now);
      if (phaseAt(now) !== "active") return;
      const fromXp = state.xp;
      const fromLevel = levelOf(fromXp);
      state.xp = Math.min(SEASON_CAP, fromXp + amountIn);
      if (state.xp === fromXp) return;
      const level = levelOf(state.xp);
      ctx.saveLater(session);
      ctx.send(session, SeasonMsg.Xp, {
        seasonId: state.seasonId,
        gained: state.xp - fromXp,
        source,
        xp: state.xp,
        level,
        levelUp: level > fromLevel,
        claimable: claimable(state).length,
      });
      for (let reached = fromLevel + 1; reached <= level; reached++)
        ctx.world.events.emit("seasonLevelUp", { s: session, seasonId: state.seasonId, level: reached });
    };

    ctx.on("rewarded", ({ s: session }) => gain(session, cfg.xpSources.defeat, "defeat"));
    ctx.on("captured", ({ s: session }) => gain(session, cfg.xpSources.capture, "capture"));
    // Announced by the missions module (if there is one): each point is worth xpSources.missionPoint.
    ctx.on("missionPoints", ({ s: session, points }) =>
      gain(session, Math.floor(Number(points)) * cfg.xpSources.missionPoint, "missionPoint"),
    );
    ctx.on("questCompleted", ({ s: session }) => gain(session, cfg.xpSources.questComplete, "questComplete"));
    ctx.on("dailyClaimed", ({ s: session }) => gain(session, cfg.xpSources.dailyClaim, "dailyClaim"));
    ctx.on("playerJoined", ({ s: session }) => {
      if (!empty) touch(session, seasonClock.now());
    });

    // The moment the season ends, the players in this room are settled (the others when they come back).
    if (endMs !== null && !empty) {
      let ended = phaseAt(seasonClock.now()) === "ended";
      ctx.tick(() => {
        const now = seasonClock.now();
        const isEnded = phaseAt(now) === "ended";
        if (isEnded && !ended) for (const session of ctx.world.sessions.values()) touch(session, now);
        ended = isEnded;
      });
    }

    ctx.request(SeasonMsg.Get, session => {
      const now = seasonClock.now();
      const { state, changed } = empty
        ? { state: { ...normalizeSeasonState({}), seasonId: cfg.seasonId }, changed: false }
        : touch(session, now);
      const notice = state.notice ?? null;
      if (notice) {
        delete state.notice;
        ctx.saveLater(session);
      }
      return ok({ ...status(state, now, notice), ...(changed || notice ? { saveNow: true } : {}) });
    });

    ctx.request(SeasonMsg.Claim, (session, payload) => {
      const level = payload.level;
      const track = payload.track;
      if (!isWhole(level, 1) || level > maxLevel || (track !== "free" && track !== "premium")) return fail("INVALID");
      const { state } = touch(session, seasonClock.now());
      if (claimedOf(state, track).includes(level)) return fail("ALREADY_CLAIMED");
      if (track === "premium" && !state.premium) return fail("PREMIUM_LOCKED");
      if (level > levelOf(state.xp)) return fail("NOT_REACHED");
      const reward = rewardOf(level, track);
      if (isEmptyReward(reward)) return fail("NO_REWARD");
      const paid = ctx.world.rewards.grant(session, reward, { source: `season:${level}:${track}` });
      if ("error" in paid) return fail(paid.error);
      markClaimed(state, { level, track });
      ctx.saveLater(session);
      return ok({ ...claimResult(session, state, [{ level, track }], [paid]), saveNow: true });
    });

    ctx.request(SeasonMsg.ClaimAll, session => {
      if (empty) return fail("NO_REWARD");
      const { state } = touch(session, seasonClock.now());
      const todo = claimable(state);
      if (!todo.length) return fail("NO_REWARD");
      const claimed: Claimed[] = [];
      const paid: Granted[] = [];
      let blocked = "";
      for (const entry of todo) {
        const one = ctx.world.rewards.grant(session, rewardOf(entry.level, entry.track), {
          source: `season:${entry.level}:${entry.track}`,
        });
        if ("error" in one) {
          blocked ||= one.error;
          continue;
        }
        markClaimed(state, entry);
        claimed.push(entry);
        paid.push(one);
      }
      if (!claimed.length) return fail(blocked);
      ctx.saveLater(session);
      return ok({ ...claimResult(session, state, claimed, paid, blocked), saveNow: true });
    });

    ctx.request(SeasonMsg.UnlockPremium, session => {
      const now = seasonClock.now();
      if (!cfg.premiumItemId) return fail("NO_PREMIUM");
      if (empty) return fail("NOT_ACTIVE");
      const { state } = touch(session, now);
      if (state.premium) return fail("ALREADY_UNLOCKED");
      if (phaseAt(now) !== "active") return fail("NOT_ACTIVE");
      if (!session.profile.removeItem("bag", cfg.premiumItemId, 1)) return fail("NO_ITEM");
      state.premium = true;
      ctx.profileChanged(session);
      ctx.saveLater(session);
      ctx.world.events.emit("seasonPremium", { s: session, seasonId: state.seasonId });
      return ok({ ...status(state, now, null), saveNow: true });
    });
  },
};

registerModule(seasonModule);
