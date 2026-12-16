import type { World } from "../world.js";
import type { PlayerSession } from "../runtime.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";
import type { PlayerProfile } from "../../../domain/player/PlayerProfile.js";
import {
  dailyNext,
  dailyRewardIndex,
  dayIndex,
  statValue,
  type ProgressValues,
} from "../../../domain/rules/ProgressRules.js";

export function progressValues(profile: PlayerProfile): ProgressValues {
  const character = profile.character;
  let quests = 0;
  for (const quest of profile.quests.values()) if (quest.completions > 0) quests++;
  return {
    level: character.level,
    captures: character.statCaptures,
    defeats: character.statDefeats,
    duelWins: character.statDuelWins,
    dexSeen: profile.dexSeen.size,
    dexCaught: profile.dexCaught.size,
    questsCompleted: quests,
  };
}

/**
 * Achievements (goals on the tamer's stats, each claimed once) and the daily
 * login reward with its streak. Progress is computed from the stats, so only
 * the claimed ids and the daily state are stored.
 */
export class ProgressSystem {
  /** Achievements already announced to each player (reached at join count as announced). */
  private readonly announced = new WeakMap<PlayerSession, Set<string>>();

  constructor(private readonly world: World) {}

  private reached(profile: PlayerProfile) {
    const values = progressValues(profile);
    return this.world.cfg.achievements
      .filter(achievement => statValue(achievement.stat, values) >= achievement.target)
      .map(achievement => achievement.id);
  }

  /** Call after the profile changed: tells the player about newly reached achievements. */
  check(session: PlayerSession) {
    if (!this.world.cfg.features.achievements || !this.world.cfg.achievements.length) return;
    const seen = this.announced.get(session);
    const now = this.reached(session.profile);
    if (!seen) {
      this.announced.set(session, new Set(now));
      return;
    }
    const claimed = new Set(session.profile.character.achievementsClaimed);
    for (const id of now) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (!claimed.has(id)) this.world.net.send(session, S2C.Achievement, { id });
    }
  }

  claimAchievement(session: PlayerSession, request: { id?: unknown }): Reply {
    const achievement = this.world.cfg.achievements.find(x => x.id === request?.id);
    if (!achievement) return fail("UNKNOWN_ACHIEVEMENT");
    const character = session.profile.character;
    if (character.achievementsClaimed.includes(achievement.id)) return fail("ALREADY_CLAIMED");
    if (statValue(achievement.stat, progressValues(session.profile)) < achievement.target) return fail("NOT_REACHED");
    const paid = this.world.rewards.grant(session, achievement, { source: `achievement:${achievement.id}` });
    if ("error" in paid) return fail(paid.error);
    character.achievementsClaimed.push(achievement.id);
    this.world.events.emit("achievementClaimed", {
      s: session,
      achievementId: achievement.id,
      gold: achievement.gold,
      items: achievement.items,
    });
    return ok({ id: achievement.id, gold: achievement.gold, items: achievement.items, saveNow: true });
  }

  dailyStatus(session: PlayerSession): Reply {
    const daily = this.world.cfg.daily;
    const character = session.profile.character;
    const today = dayIndex(Date.now(), daily.resetHourUtc);
    const next = dailyNext(character.dailyLastDay, character.dailyStreak, today, daily.breakStreakOnMiss);
    const idx = dailyRewardIndex(next.available ? next.streak : character.dailyStreak + 1, daily.rewards.length);
    return ok({
      available: next.available && daily.rewards.length > 0,
      streak: character.dailyStreak,
      nextStreak: next.streak,
      reward: idx >= 0 ? daily.rewards[idx] : null,
      nextResetAt: (today + 1) * 86400_000 + daily.resetHourUtc * 3600_000,
    });
  }

  claimDaily(session: PlayerSession): Reply {
    const daily = this.world.cfg.daily;
    const character = session.profile.character;
    const today = dayIndex(Date.now(), daily.resetHourUtc);
    const next = dailyNext(character.dailyLastDay, character.dailyStreak, today, daily.breakStreakOnMiss);
    if (!next.available) return fail("ALREADY_CLAIMED");
    const idx = dailyRewardIndex(next.streak, daily.rewards.length);
    if (idx < 0) return fail("NO_REWARD");
    const reward = daily.rewards[idx];
    const paid = this.world.rewards.grant(session, reward, { source: "daily" });
    if ("error" in paid) return fail(paid.error);
    character.dailyLastDay = today;
    character.dailyStreak = next.streak;
    this.world.events.emit("dailyClaimed", {
      s: session,
      streak: character.dailyStreak,
      gold: reward.gold,
      items: reward.items,
    });
    return ok({ streak: character.dailyStreak, gold: reward.gold, items: reward.items, saveNow: true });
  }
}
