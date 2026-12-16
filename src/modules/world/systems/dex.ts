import type { World } from "../world.js";
import type { PlayerSession } from "../runtime.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";

/**
 * Monsterdex: species a tamer has seen (fought or tried to capture) and caught
 * (owned at least once: capture, starter, evolution, trade). Entries are recorded
 * by the systems that cause them; milestones pay out once enough species are caught.
 */
export class DexSystem {
  constructor(private readonly world: World) {}

  seen(session: PlayerSession, speciesId: number) {
    if (session.profile.see(speciesId)) this.push(session, speciesId, false);
  }

  /** Records a species as owned; the first time it pushes the dex entry and announces `dexNew`. */
  caught(session: PlayerSession, speciesId: number) {
    if (!session.profile.registerCaught(speciesId)) return;
    this.push(session, speciesId, true);
    this.world.events.emit("dexNew", { s: session, speciesId });
  }

  claim(session: PlayerSession): Reply {
    const milestones = this.world.cfg.dex.milestones;
    const profile = session.profile;
    const character = profile.character;
    const milestone = milestones[character.dexRewardsClaimed];
    if (!milestone) return fail("NO_REWARD");
    if (profile.dexCaught.size < milestone.caught) return fail("NOT_ENOUGH_CAUGHT");
    // Gold and items all or nothing (GOLD_CAP / CONTAINER_FULL).
    const index = character.dexRewardsClaimed;
    const paid = this.world.rewards.grant(session, milestone, { source: `dex:${index}` });
    if ("error" in paid) return fail(paid.error);
    character.dexRewardsClaimed++;
    profile.markDirty();
    this.world.events.emit("dexClaimed", {
      s: session,
      milestone: index,
      gold: milestone.gold,
      items: milestone.items,
    });
    return ok({
      milestone: index,
      gold: milestone.gold,
      items: milestone.items,
      saveNow: true,
    });
  }

  private push(session: PlayerSession, speciesId: number, caught: boolean) {
    this.world.net.send(session, S2C.Dex, {
      speciesId,
      caught,
      seenCount: session.profile.dexSeen.size,
      caughtCount: session.profile.dexCaught.size,
    });
  }
}
