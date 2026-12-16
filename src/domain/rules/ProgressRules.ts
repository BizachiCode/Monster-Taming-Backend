import type { AchievementStat } from "../catalog/types.js";

/** Values an achievement can track (same as ProgressRules in C#). */
export interface ProgressValues {
  level: number;
  captures: number;
  defeats: number;
  duelWins: number;
  dexSeen: number;
  dexCaught: number;
  questsCompleted: number;
}

export const statValue = (stat: AchievementStat, values: ProgressValues): number => values[stat] ?? 0;

/** Day number (days since 1970) where a day starts at `resetHourUtc`. */
export const dayIndex = (nowMs: number, resetHourUtc: number) =>
  Math.floor((nowMs - resetHourUtc * 3600_000) / 86400_000);

/**
 * Daily reward state for `today`: available when not claimed yet today; streak is
 * the streak after claiming (a missed day restarts at 1 when breakOnMiss, else keeps going).
 */
export function dailyNext(lastDay: number, streak: number, today: number, breakOnMiss: boolean) {
  if (lastDay >= today) return { available: false, streak };
  const continues = lastDay === today - 1 || (!breakOnMiss && lastDay >= 0);
  return { available: true, streak: continues ? streak + 1 : 1 };
}

/** Which reward (0-based) a streak day gets; the list loops. -1 when there are none. */
export const dailyRewardIndex = (streak: number, count: number) =>
  count <= 0 ? -1 : (Math.max(1, streak) - 1) % count;

/** When day `day` (a dayIndex) starts, in epoch ms. */
export const dayStartMs = (day: number, resetHourUtc: number) => day * 86400_000 + resetHourUtc * 3600_000;

/**
 * Week number (weeks since 1970) where a week starts on `weekStartsOn` (0 Sunday … 6 Saturday) at `resetHourUtc`.
 * Day 0 (1970-01-01) was a Thursday.
 */
export const weekIndex = (nowMs: number, resetHourUtc: number, weekStartsOn: number) =>
  Math.floor((dayIndex(nowMs, resetHourUtc) + 4 - weekStartsOn) / 7);

/** When week `week` (a weekIndex) starts, in epoch ms. */
export const weekStartMs = (week: number, resetHourUtc: number, weekStartsOn: number) =>
  dayStartMs(week * 7 - 4 + weekStartsOn, resetHourUtc);
