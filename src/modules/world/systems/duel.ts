import type { World } from "../world.js";
import type { PlayerSession, SummonedPet, WildPet } from "../runtime.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";

type DuelState = "countdown" | "fighting";
interface Duel {
  a: PlayerSession;
  b: PlayerSession;
  state: DuelState;
  startsAt: number;
  endsAt: number;
}

/**
 * Consensual pet duels between two tamers. Only the two duelists' pets can hit
 * each other, and only while fighting. Losing costs nothing: the beaten pet is
 * left at 1 HP instead of fainting, and no exp or loot is granted.
 */
export class DuelSystem {
  private readonly duelOf = new Map<PlayerSession, Duel>();
  private readonly requests = new Map<PlayerSession, Map<PlayerSession, number>>();

  constructor(private readonly world: World) {}

  private get cfg() {
    return this.world.cfg.duel;
  }

  private byTamer(id: unknown) {
    if (typeof id !== "string") return undefined;
    for (const session of this.world.sessions.values()) if (session.tamer.id === id) return session;
    return undefined;
  }

  /** True while the two pets belong to tamers fighting each other. */
  areOpponents(fighter: SummonedPet | WildPet, other: SummonedPet | WildPet) {
    if (fighter.kind !== "pet" || other.kind !== "pet") return false;
    const duel = this.duelOf.get(fighter.owner);
    return (
      !!duel && duel.state === "fighting" && duel === this.duelOf.get(other.owner) && fighter.owner !== other.owner
    );
  }

  isDueling(session: PlayerSession) {
    return this.duelOf.has(session);
  }

  request(session: PlayerSession, request: { targetId?: unknown }): Reply {
    const t = this.byTamer(request?.targetId);
    if (!t || t === session) return fail("INVALID_TARGET");
    if (t.profile.blocked.has(session.profile.character.id)) return fail("REQUEST_REFUSED");
    if (this.duelOf.has(session) || this.duelOf.has(t)) return fail("ALREADY_DUELING");
    if (Math.hypot(session.tamer.x - t.tamer.x, session.tamer.z - t.tamer.z) > this.cfg.maxDistance / 2)
      return fail("OUT_OF_RANGE");
    if (this.world.map.inSafeZone(session.tamer.x, session.tamer.z) || this.world.map.inSafeZone(t.tamer.x, t.tamer.z))
      return fail("SAFE_ZONE");
    let pending = this.requests.get(t);
    if (!pending) this.requests.set(t, (pending = new Map()));
    pending.set(session, this.world.now() + this.cfg.requestSeconds * 1000);
    this.world.net.send(t, S2C.DuelRequested, { from: session.tamer.id, name: session.profile.character.name });
    return ok();
  }

  respond(session: PlayerSession, request: { fromId?: unknown; accept?: unknown }): Reply {
    const from = this.byTamer(request?.fromId);
    const pending = this.requests.get(session);
    const exp = from ? pending?.get(from) : undefined;
    if (!from || exp === undefined || exp < this.world.now()) return fail("NO_REQUEST");
    pending!.delete(from);
    if (request?.accept !== true) {
      this.world.net.send(from, S2C.DuelState, {
        opponentId: session.tamer.id,
        opponentName: session.profile.character.name,
        state: "ended",
        reason: "DECLINED",
      });
      return ok();
    }
    if (this.duelOf.has(session) || this.duelOf.has(from)) return fail("ALREADY_DUELING");
    const now = this.world.now();
    const duel: Duel = {
      a: from,
      b: session,
      state: "countdown",
      startsAt: now + this.cfg.countdownSeconds * 1000,
      endsAt: 0,
    };
    this.duelOf.set(from, duel);
    this.duelOf.set(session, duel);
    this.push(duel, { state: "countdown", startsIn: this.cfg.countdownSeconds });
    return ok();
  }

  forfeit(session: PlayerSession): Reply {
    const duel = this.duelOf.get(session);
    if (!duel) return fail("NOT_DUELING");
    this.end(duel, duel.a === session ? duel.b : duel.a, "FORFEIT");
    return ok();
  }

  /** Called by the combat system before a duelist's pet would faint. Returns true when handled. */
  onPetBeaten(target: SummonedPet, attacker: SummonedPet) {
    if (!this.areOpponents(target, attacker)) return false;
    target.hp = 1;
    this.world.syncVitals(target);
    this.end(this.duelOf.get(target.owner)!, attacker.owner, "KNOCKOUT");
    return true;
  }

  onLeave(session: PlayerSession) {
    this.requests.delete(session);
    const duel = this.duelOf.get(session);
    if (duel) this.end(duel, duel.a === session ? duel.b : duel.a, "LEFT");
  }

  tick() {
    const now = this.world.now();
    for (const [t, pending] of this.requests) {
      for (const [from, exp] of pending) if (exp < now) pending.delete(from);
      if (!pending.size) this.requests.delete(t);
    }
    for (const duel of new Set(this.duelOf.values())) {
      if (Math.hypot(duel.a.tamer.x - duel.b.tamer.x, duel.a.tamer.z - duel.b.tamer.z) > this.cfg.maxDistance) {
        // The one who walked farther from the other loses... both moved: call it a draw.
        this.end(duel, null, "OUT_OF_RANGE");
        continue;
      }
      if (duel.state === "countdown" && now >= duel.startsAt) {
        duel.state = "fighting";
        duel.endsAt = now + this.cfg.maxSeconds * 1000;
        this.push(duel, { state: "fighting" });
      } else if (duel.state === "fighting" && now >= duel.endsAt) {
        this.end(duel, null, "TIME_UP");
      }
    }
  }

  private end(duel: Duel, winner: PlayerSession | null, reason: string) {
    this.duelOf.delete(duel.a);
    this.duelOf.delete(duel.b);
    if (winner) {
      const loser = winner === duel.a ? duel.b : duel.a;
      winner.profile.character.statDuelWins++;
      loser.profile.character.statDuelLosses++;
      winner.profile.markDirty();
      loser.profile.markDirty();
    }
    this.push(duel, { state: "ended", winnerId: winner ? winner.tamer.id : "", reason });
    this.world.events.emit("duelEnded", {
      winner,
      loser: winner ? (winner === duel.a ? duel.b : duel.a) : null,
      reason,
    });
  }

  private push(duel: Duel, extra: Record<string, unknown>) {
    for (const [me, other] of [
      [duel.a, duel.b],
      [duel.b, duel.a],
    ] as const) {
      if (!this.world.sessions.has(me.client.sessionId)) continue;
      this.world.net.send(me, S2C.DuelState, {
        opponentId: other.tamer.id,
        opponentName: other.profile.character.name,
        ...extra,
      });
    }
  }
}
