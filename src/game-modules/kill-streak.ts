import { PlayerRepository } from "../modules/player/player.repository.js";
import { registerHttpModule, type HttpModule } from "../modules/extensions/http-module.js";
import { registerModule, type WorldModule } from "../modules/extensions/world-module.js";
import type { PlayerSession } from "../modules/world/runtime.js";

/**
 * Example module (copy it to start your own): counts wild pets a player defeats in
 * a row without their pet fainting, pays a gold bonus every `every` kills and tells
 * the player; the best streak is saved with the character (ctx.state). Nothing in the
 * core knows about it.
 *
 * config.modules.killStreak = { enabled: true, every: 10, goldBonus: 50, top: 10 }
 * Client: world.Subscribe("killStreak", …) and world.RequestAsync("killStreak.get" / "killStreak.top"), or the
 * typed KillStreakApi (Assets/MonsterTaming/Core/Modules/Client/KillStreakApi.cs). Offline twin:
 * Assets/MonsterTaming/Core/Modules/KillStreakOfflineModule.cs. Its UI (the reference example of a module's
 * HUD + popup): UIKillStreakChip / UIKillStreakTopPopup in Assets/MonsterTaming/Core/UI/Runtime/Screens/Modules.
 */

/** The best streaks of every tamer (saved ones; players online count as of their last save). */
async function topStreaks(limit: number) {
  const rows = await PlayerRepository.moduleTop("killStreak", "best", limit);
  return rows.map((row, i) => ({ rank: i + 1, name: row.name, characterIndex: row.characterIndex, best: row.value }));
}

const topLimit = (config: Record<string, unknown>) => Math.max(1, Math.min(50, Math.floor(Number(config.top ?? 10))));
export const killStreakModule: WorldModule = {
  name: "killStreak",
  setup(ctx) {
    const every = Math.max(1, Number(ctx.config.every ?? 10));
    const goldBonus = Math.max(0, Math.floor(Number(ctx.config.goldBonus ?? 0)));
    // Current streak: this session only. Best: saved (character.moduleData.killStreak.best).
    const streaks = new WeakMap<PlayerSession, { current: number; best: number }>();
    const of = (session: PlayerSession) => {
      let streak = streaks.get(session);
      if (!streak) streaks.set(session, (streak = { current: 0, best: Number(ctx.state(session).best ?? 0) }));
      return streak;
    };

    ctx.on("wildDefeated", ({ killer }) => {
      const session = killer.owner;
      const streak = of(session);
      streak.current++;
      if (streak.current > streak.best) {
        streak.best = streak.current;
        ctx.state(session).best = streak.best;
        ctx.saveLater(session);
      }
      if (streak.current % every !== 0) return;
      const character = session.profile.character;
      if (goldBonus > 0) {
        character.gold = Math.min(ctx.world.cfg.economy.maxGold, character.gold + goldBonus);
        session.profile.markDirty();
        ctx.profileChanged(session);
      }
      ctx.send(session, "killStreak", { streak: streak.current, gold: goldBonus });
    });

    ctx.on("fainted", ({ target }) => {
      if (target.kind === "pet") of(target.owner).current = 0;
    });

    ctx.request("killStreak.get", session => ({ ok: true, ...of(session) }));
    // The best streaks list (the same as GET /api/m/killStreak/top), for the in-game "Best streaks" popup.
    ctx.request("killStreak.top", async session => ({
      ok: true,
      entries: await topStreaks(topLimit(ctx.config)),
      best: of(session).best,
    }));
  },
};

/**
 * REST side of the same module (saved state, readable while offline from the world):
 * GET /api/m/killStreak/me → { best }; GET /api/m/killStreak/top → { entries: [{ rank, name, characterIndex, best }] }.
 */
export const killStreakHttp: HttpModule = {
  name: "killStreak",
  setup(router, ctx) {
    router.get(
      "/me",
      ctx.json(async req => {
        const saved = await PlayerRepository.moduleStateOf(ctx.accountId(req), "killStreak");
        return { best: Number(saved.best ?? 0) };
      }),
    );
    router.get(
      "/top",
      ctx.json(async () => ({ entries: await topStreaks(topLimit(ctx.config())) })),
    );
  },
};

registerModule(killStreakModule);
registerHttpModule(killStreakHttp);
