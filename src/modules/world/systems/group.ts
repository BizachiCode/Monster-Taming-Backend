import type { World } from "../world.js";
import type { PlayerSession } from "../runtime.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";
import type { ExpShareMode, LootMode } from "../../../domain/catalog/types.js";

export interface Group {
  leader: PlayerSession;
  members: PlayerSession[];
  /** Chosen by the leader among config.group.allowedExpModes / allowedLootModes. */
  expMode: ExpShareMode;
  lootMode: LootMode;
  /** Round-robin loot: index of the next member. */
  nextLoot: number;
}

/**
 * Groups of tamers in the same map channel. Rewards of a defeated wild pet are
 * shared by the members standing near it (see CombatSystem.reward), and so is
 * the quest progress.
 */
export class GroupSystem {
  private readonly groupOf = new Map<PlayerSession, Group>();
  private readonly invites = new Map<PlayerSession, Map<PlayerSession, number>>();

  constructor(private readonly world: World) {}

  private get cfg() {
    return this.world.cfg.group;
  }

  members(session: PlayerSession): PlayerSession[] {
    return this.groupOf.get(session)?.members ?? [session];
  }

  of(session: PlayerSession): Group | undefined {
    return this.groupOf.get(session);
  }

  /** Leader only: { expMode?, lootMode? } within the modes the game allows. */
  settings(session: PlayerSession, request: { expMode?: unknown; lootMode?: unknown }): Reply {
    const group = this.groupOf.get(session);
    if (!group) return fail("NOT_GROUPED");
    if (group.leader !== session) return fail("NOT_LEADER");
    if (request?.expMode !== undefined) {
      if (!this.cfg.allowedExpModes.includes(request.expMode as ExpShareMode)) return fail("MODE_NOT_ALLOWED");
      group.expMode = request.expMode as ExpShareMode;
    }
    if (request?.lootMode !== undefined) {
      if (!this.cfg.allowedLootModes.includes(request.lootMode as LootMode)) return fail("MODE_NOT_ALLOWED");
      group.lootMode = request.lootMode as LootMode;
    }
    this.push(group);
    return ok({ expMode: group.expMode, lootMode: group.lootMode });
  }

  sameGroup(session: PlayerSession, other: PlayerSession) {
    const group = this.groupOf.get(session);
    return !!group && group === this.groupOf.get(other);
  }

  private byTamer(id: unknown) {
    if (typeof id !== "string") return undefined;
    for (const session of this.world.sessions.values()) if (session.tamer.id === id) return session;
    return undefined;
  }

  invite(session: PlayerSession, request: { targetId?: unknown }): Reply {
    const t = this.byTamer(request?.targetId);
    if (!t || t === session) return fail("INVALID_TARGET");
    if (t.profile.blocked.has(session.profile.character.id)) return fail("REQUEST_REFUSED");
    const group = this.groupOf.get(session);
    if (group && group.leader !== session) return fail("NOT_LEADER");
    if (group && group.members.length >= this.cfg.maxMembers) return fail("GROUP_FULL");
    if (this.groupOf.has(t)) return fail("ALREADY_GROUPED");
    let pending = this.invites.get(t);
    if (!pending) this.invites.set(t, (pending = new Map()));
    pending.set(session, this.world.now() + this.cfg.inviteSeconds * 1000);
    this.world.net.send(t, S2C.GroupInvited, { from: session.tamer.id, name: session.profile.character.name });
    return ok();
  }

  respond(session: PlayerSession, request: { fromId?: unknown; accept?: unknown }): Reply {
    const from = this.byTamer(request?.fromId);
    const pending = this.invites.get(session);
    const exp = from ? pending?.get(from) : undefined;
    if (!from || exp === undefined || exp < this.world.now()) return fail("NO_REQUEST");
    pending!.delete(from);
    if (request?.accept !== true) return ok();
    if (this.groupOf.has(session)) return fail("ALREADY_GROUPED");
    let group = this.groupOf.get(from);
    if (group && group.leader !== from) return fail("NOT_LEADER");
    if (!group) {
      group = { leader: from, members: [from], expMode: this.cfg.expMode, lootMode: this.cfg.lootMode, nextLoot: 0 };
      this.groupOf.set(from, group);
    }
    if (group.members.length >= this.cfg.maxMembers) return fail("GROUP_FULL");
    group.members.push(session);
    this.groupOf.set(session, group);
    this.push(group);
    return ok();
  }

  leave(session: PlayerSession): Reply {
    const group = this.groupOf.get(session);
    if (!group) return fail("NOT_GROUPED");
    this.remove(group, session);
    return ok();
  }

  kick(session: PlayerSession, request: { targetId?: unknown }): Reply {
    const group = this.groupOf.get(session);
    const t = this.byTamer(request?.targetId);
    if (!group || group.leader !== session) return fail("NOT_LEADER");
    if (!t || !group.members.includes(t) || t === session) return fail("INVALID_TARGET");
    this.remove(group, t);
    return ok();
  }

  onLeave(session: PlayerSession) {
    this.invites.delete(session);
    const group = this.groupOf.get(session);
    if (group) this.remove(group, session);
  }

  private remove(group: Group, session: PlayerSession) {
    group.members = group.members.filter(x => x !== session);
    this.groupOf.delete(session);
    if (this.world.sessions.has(session.client.sessionId))
      this.world.net.send(session, S2C.GroupState, { leaderId: "", members: [] });
    if (group.members.length <= 1) {
      // A group of one is no group.
      for (const x of group.members) {
        this.groupOf.delete(x);
        this.world.net.send(x, S2C.GroupState, { leaderId: "", members: [] });
      }
      return;
    }
    if (group.leader === session) group.leader = group.members[0];
    this.push(group);
  }

  private push(group: Group) {
    const view = {
      leaderId: group.leader.tamer.id,
      expMode: group.expMode,
      lootMode: group.lootMode,
      members: group.members.map(x => ({
        tamerId: x.tamer.id,
        name: x.profile.character.name,
        level: x.profile.character.level,
      })),
    };
    for (const x of group.members) this.world.net.send(x, S2C.GroupState, view);
  }

  tick() {
    const now = this.world.now();
    for (const [t, pending] of this.invites) {
      for (const [from, exp] of pending) if (exp < now) pending.delete(from);
      if (!pending.size) this.invites.delete(t);
    }
  }
}
