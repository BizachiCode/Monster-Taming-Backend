import { NetEntity, NetLook, EntityFlags, EntityKind, TAG_OWNER, type WorldState } from "./schema/WorldState.js";
import type { GameData, MapData } from "../../domain/catalog/GameData.js";
import type { ViolationKind } from "../../domain/anticheat/ViolationTracker.js";
import { SpatialGrid } from "../../domain/world/SpatialGrid.js";
import type { Body, Fighter, PlayerSession, SummonedPet, WildPet } from "./runtime.js";
import { MOVE_MODE_MAX, MoveMode } from "./protocol.js";
import { validateMove, tamerSpeeds, petSpeeds, scaleSpeeds, type MoveClaim } from "./systems/movement.js";
import { CombatSystem } from "./systems/combat.js";
import { WildSystem } from "./systems/wild.js";
import { TradeSystem } from "./systems/trade.js";
import { QuestSystem } from "./systems/quests.js";
import { DexSystem } from "./systems/dex.js";
import { EffectSystem } from "./systems/effects.js";
import { MailSystem } from "./systems/mail.js";
import { MarketSystem } from "./systems/market.js";
import { ProgressSystem } from "./systems/progress.js";
import { RewardSystem } from "./systems/rewards.js";
import { ChatSystem } from "./systems/chat.js";
import { GroupSystem } from "./systems/group.js";
import { DuelSystem } from "./systems/duel.js";
import type { PlayerProfile } from "../../domain/player/PlayerProfile.js";
import { statsOf } from "../../domain/catalog/traits.js";
import { followSlot, followStep, newFollowState } from "../../domain/rules/FollowRules.js";
import type { Rng } from "../../domain/rules/Rng.js";
import { logger } from "../../shared/logging/logger.js";
import { NetStream } from "./net-stream.js";
import { GameEvents } from "./game-events.js";
import { ActionId, CUSTOM_ACTION_BASE, EventType, type StreamEvent } from "../../domain/net/StreamProtocol.js";

/** Outbound side effects. The Colyseus room implements it; tests use a fake. */
export interface WorldNet {
  send(session: PlayerSession, type: string | number, message: unknown): void;
  violation(session: PlayerSession, kind: ViolationKind, points: number): void;
  profileChanged(session: PlayerSession): void;
  /**
   * Persists several profiles atomically (trades), plus the `extra` writes in the same transaction (the repository
   * calls made inside it join it).
   */
  saveTogether(profiles: PlayerProfile[], extra?: () => Promise<void>): Promise<void>;
}

export const toCm = (metres: number) => Math.round(metres * 100);
export const toYawByte = (deg: number) => Math.round(((((deg % 360) + 360) % 360) / 360) * 256) & 255;
export const fromYawByte = (byte: number) => ((byte & 255) * 360) / 256;

/**
 * Authoritative simulation of one map channel. No networking in here:
 * everything leaves through `WorldNet` and the replicated `WorldState`.
 */
export class World {
  readonly grid: SpatialGrid;
  readonly sessions = new Map<string, PlayerSession>();
  /** All bodies by entity id (tamers, pets, wild pets). */
  readonly bodies = new Map<string, Body>();
  readonly fighters = new Map<string, SummonedPet | WildPet>();
  readonly combat: CombatSystem;
  readonly wild: WildSystem;
  readonly trade: TradeSystem;
  readonly quests: QuestSystem;
  readonly dex: DexSystem;
  readonly effects: EffectSystem;
  readonly chat: ChatSystem;
  readonly mail: MailSystem;
  readonly market: MarketSystem;
  readonly progress: ProgressSystem;
  /** Pays rewards (gold, items, tamer exp) and gives pets with the shared rules: daily, achievements, dex, modules. */
  readonly rewards: RewardSystem;
  readonly group: GroupSystem;
  readonly duel: DuelSystem;
  /** Binary stream of poses, actions and combat events (one frame per client per patch). */
  readonly stream: NetStream;
  /** Announcements of the simulation (captures, defeats, level ups…) for modules. */
  readonly events = new GameEvents();
  /** Skill ids by stream index (the client gets this list once, at join). */
  readonly skillIds: string[];
  private readonly skillIndex = new Map<string, number>();
  private seq = 0;
  private readonly tickers: ((dtMs: number, now: number) => void)[] = [];
  private timers: { at: number; fn: () => void }[] = [];

  constructor(
    readonly gd: GameData,
    readonly map: MapData,
    readonly state: WorldState,
    readonly net: WorldNet,
    readonly rng: Rng,
    readonly now: () => number,
  ) {
    state.mapId = map.id;
    this.grid = new SpatialGrid(gd.config.aoi.cellSize, gd.config.aoi.viewCells);
    this.combat = new CombatSystem(this);
    this.wild = new WildSystem(this);
    this.trade = new TradeSystem(this);
    this.quests = new QuestSystem(this);
    this.dex = new DexSystem(this);
    this.effects = new EffectSystem(this);
    this.chat = new ChatSystem(this);
    this.mail = new MailSystem(this);
    this.market = new MarketSystem(this);
    this.progress = new ProgressSystem(this);
    this.rewards = new RewardSystem(this);
    this.group = new GroupSystem(this);
    this.duel = new DuelSystem(this);
    this.stream = new NetStream(() => this.cfg, now());
    this.skillIds = [...gd.skills.keys()];
    this.skillIds.forEach((id, i) => this.skillIndex.set(id, i));
  }

  get cfg() {
    return this.gd.config;
  }

  /** Runs `fn` on every simulation tick (modules). */
  addTicker(fn: (dtMs: number, now: number) => void) {
    this.tickers.push(fn);
  }

  /** Runs `fn` on the first tick after `ms` (simulation time, not wall clock). */
  schedule(ms: number, fn: () => void) {
    this.timers.push({ at: this.now() + ms, fn });
  }

  nextId(prefix: string) {
    return `${prefix}${(++this.seq).toString(36)}`;
  }

  /* ------------------------------------------------------------------ */
  /* Entities                                                             */
  /* ------------------------------------------------------------------ */

  spawnEntity(body: Body) {
    if (!body.net.nid) body.net.nid = this.stream.allocNid(this.now());
    this.writeTransform(body);
    this.state.entities.set(body.id, body.net);
    this.bodies.set(body.id, body);
    this.grid.upsertEntity(body.id, body.x, body.z);
  }

  despawnEntity(id: string) {
    const body = this.bodies.get(id);
    this.grid.removeEntity(id);
    if (body) this.stream.despawned(body, this.now());
    this.bodies.delete(id);
    this.fighters.delete(id);
    this.state.entities.delete(id);
  }

  /** Writes the quantized transform only when it changed (no patch for idle entities). */
  writeTransform(body: Body) {
    const entity = body.net;
    const x = toCm(body.x);
    const y = toCm(body.y);
    const z = toCm(body.z);
    const rot = toYawByte(body.yaw);
    if (entity.x !== x) entity.x = x;
    if (entity.y !== y) entity.y = y;
    if (entity.z !== z) entity.z = z;
    if (entity.rot !== rot) entity.rot = rot;
  }

  /** After a server-side move: quantize, re-bucket in the grid. */
  moved(body: Body) {
    this.writeTransform(body);
    this.grid.upsertEntity(body.id, body.x, body.z);
  }

  setFlag(net: NetEntity, flag: number, on: boolean) {
    const value = on ? net.flags | flag : net.flags & ~flag;
    if (value !== net.flags) net.flags = value;
  }

  /** nid of an entity id ("" / unknown → 0). */
  nidOf(id: string | null | undefined) {
    return id ? (this.bodies.get(id)?.net.nid ?? 0) : 0;
  }

  /** Queues a stream event for every player whose area of interest contains (x, z). */
  emit(x: number, z: number, event: StreamEvent) {
    const obs = this.grid.observersAt(x, z);
    if (!obs) return;
    for (const observer of obs) this.stream.event(observer as PlayerSession, event);
  }

  /**
   * A hit landed. `info`: effectiveness (0 neutral, 1 strong, 2 weak), which hit of a multi-hit skill, and
   * dot = 0 for a skill or (status bit index + 1) for a damage-over-time tick.
   */
  emitHit(
    target: Body,
    src: Body | null | undefined,
    amount: number,
    hpAfter: number,
    crit: boolean,
    absorbed: number,
    info: { eff: number; hit: number; hits: number; dot: number } = { eff: 0, hit: 0, hits: 1, dot: 0 },
  ) {
    this.emit(target.x, target.z, {
      type: EventType.Hit,
      at: this.now(),
      target: target.net.nid,
      src: src?.net.nid ?? 0,
      amount: Math.max(0, Math.round(amount)),
      hpAfter: Math.max(0, Math.round(hpAfter)),
      crit,
      absorbed: Math.max(0, Math.round(absorbed)),
      eff: info.eff,
      hit: info.hit,
      hits: info.hits,
      dot: info.dot,
    });
  }

  /** A status started (or gained a stack) / ended on a fighter: battle texts and status icons. */
  emitStatus(target: Body, srcId: string, statusId: string, on: boolean, stacks: number) {
    const bit = this.gd.statusBits.get(statusId);
    if (!bit) return;
    this.emit(target.x, target.z, {
      type: EventType.Status,
      at: this.now(),
      target: target.net.nid,
      src: this.nidOf(srcId),
      status: Math.log2(bit),
      on,
      stacks,
    });
  }

  emitHealed(target: Body, srcId: string, amount: number, hpAfter: number) {
    this.emit(target.x, target.z, {
      type: EventType.Healed,
      at: this.now(),
      target: target.net.nid,
      src: this.nidOf(srcId),
      amount: Math.max(0, Math.round(amount)),
      hpAfter: Math.max(0, Math.round(hpAfter)),
    });
  }

  /** `downed`: a wild pet that stays on the ground, ready to be captured. */
  emitDied(target: Body, killer: Body | null | undefined, downed = false) {
    this.emit(target.x, target.z, {
      type: EventType.Died,
      at: this.now(),
      target: target.net.nid,
      killer: killer?.net.nid ?? 0,
      downed,
    });
  }

  emitCapture(target: Body, success: boolean) {
    this.emit(target.x, target.z, { type: EventType.Capture, at: this.now(), target: target.net.nid, success });
  }

  emitCast(
    caster: Body,
    skillId: string,
    targetId: string | null,
    dx: number,
    dz: number,
    speed: number,
    dist: number,
    delay: number,
  ) {
    this.emit(caster.x, caster.z, {
      type: EventType.Cast,
      at: this.now(),
      src: caster.net.nid,
      skill: this.skillIndex.get(skillId) ?? 0,
      target: this.nidOf(targetId),
      x: toCm(caster.x),
      z: toCm(caster.z),
      dirX: dx,
      dirZ: dz,
      speed: Math.round(speed * 100),
      dist: Math.round(dist * 100),
      delay: Math.round(delay * 1000),
    });
  }

  /**
   * Starts a one-shot animation on an entity (cast, emote, throw). Replicated in
   * the stream with its start time, so players who see the entity later (or
   * whose frame arrives late) play it from the right moment.
   */
  setAction(body: Body, id: number, param = 0) {
    body.action = { id, seq: ((body.action?.seq ?? 0) + 1) & 15, param, startedAt: this.now() };
  }

  skillAction(body: Body, skillId: string) {
    this.setAction(body, ActionId.Cast, this.skillIndex.get(skillId) ?? 0);
  }

  /** Plays one of config.actions on an entity (param: anything 0..4095 the client may use). */
  setCustomAction(body: Body, name: string, param = 0) {
    const i = this.cfg.actions.indexOf(name);
    if (i < 0) throw new Error(`unknown action '${name}': add it to config.actions`);
    this.setAction(body, CUSTOM_ACTION_BASE + i, param & 4095);
  }

  /** Sends to every player whose area of interest contains (x, z). */
  sendNear(x: number, z: number, type: string | number, msg: unknown) {
    const obs = this.grid.observersAt(x, z);
    if (!obs) return;
    for (const observer of obs) this.net.send(observer as PlayerSession, type, msg);
  }

  fighter(id: string | null | undefined) {
    return id ? this.fighters.get(id) : undefined;
  }

  /* ------------------------------------------------------------------ */
  /* Players                                                              */
  /* ------------------------------------------------------------------ */

  addPlayer(session: PlayerSession) {
    const character = session.profile.character;
    const net = new NetEntity();
    net.kind = EntityKind.Tamer;
    net.name = character.name;
    net.level = character.level;
    net.characterIndex = character.characterIndex;
    net.look = new NetLook().assign(character.appearance);
    net.guildName = session.profile.guildName;
    net.guildTag = session.profile.guildTag;
    session.tamer.net = net;
    this.sessions.set(session.client.sessionId, session);
    this.stream.join(session);

    this.spawnEntity(session.tamer);
    this.stream.see(session, session.tamer);
    // Own entity: owner-only fields too. Area of interest drives the rest.
    session.client.view?.add(net);
    session.client.view?.add(net, TAG_OWNER);
    this.grid.setObserver(session, session.tamer.x, session.tamer.z);
    this.setFlag(net, EntityFlags.SafeZone, this.map.inSafeZone(session.tamer.x, session.tamer.z));
    this.events.emit("playerJoined", { s: session });
  }

  /** The tamer's nameplate follows a guild change (join, leave, kick, disband). */
  syncGuild(session: PlayerSession) {
    const net = session.tamer.net;
    if (!net) return;
    net.guildName = session.profile.guildName;
    net.guildTag = session.profile.guildTag;
  }

  removePlayer(session: PlayerSession) {
    this.events.emit("playerLeft", { s: session });
    this.trade.onLeave(session);
    this.duel.onLeave(session);
    this.group.onLeave(session);
    this.recall(session);
    this.grid.removeObserver(session);
    this.despawnEntity(session.tamer.id);
    this.stream.leave(session);
    this.sessions.delete(session.client.sessionId);
    const character = session.profile.character;
    if (!session.transferring) {
      character.posX = session.tamer.x;
      character.posY = session.tamer.y;
      character.posZ = session.tamer.z;
      character.rotY = session.tamer.yaw;
      session.profile.markDirty();
    }
  }

  /** AOI callbacks bound per session (see WorldRoom.createSession). */
  viewEnter(session: PlayerSession, id: string) {
    const entity = this.state.entities.get(id);
    if (entity) session.client.view?.add(entity);
    const body = this.bodies.get(id);
    if (body) this.stream.see(session, body);
  }

  viewLeave(session: PlayerSession, id: string) {
    if (id === session.tamer.id || id === session.pet?.id) return; // own entities are always visible
    const entity = this.state.entities.get(id);
    if (entity) session.client.view?.remove(entity);
    const body = this.bodies.get(id);
    if (body) this.stream.unsee(session, body);
  }

  /* ------------------------------------------------------------------ */
  /* Movement                                                             */
  /* ------------------------------------------------------------------ */

  /** msgpack array form [seq, target, xCm, yCm, zCm, yaw byte, mode] (debug tools, tests). */
  handleMove(session: PlayerSession, raw: unknown) {
    if (!Array.isArray(raw) || raw.length < 7) {
      this.net.violation(session, "invalid", 2);
      return;
    }
    const [seq, target, x, y, z, rot, mode] = raw as number[];
    this.handleMoveInput(session, seq, target, x, y, z, rot, mode);
  }

  /** Binary form (net/StreamProtocol.ts readMove), what the game client sends. */
  handleMoveInput(
    session: PlayerSession,
    seq: number,
    target: number,
    x: number,
    y: number,
    z: number,
    rot: number,
    mode: number,
  ) {
    if (!Number.isInteger(seq) || !Number.isInteger(mode) || mode < 0 || mode > MOVE_MODE_MAX) {
      this.net.violation(session, "invalid", 2);
      return;
    }
    const claim: MoveClaim = { seq, x: x / 100, y: y / 100, z: z / 100, yaw: fromYawByte(rot | 0), mode };
    const now = this.now();

    if (target === 1) {
      const pet = session.pet;
      if (!pet || !pet.manual || pet.dead) return;
      const res = validateMove(
        this.cfg,
        this.map,
        pet,
        session.petMove,
        claim,
        scaleSpeeds(petSpeeds(this.cfg, this.effects.stats(pet).moveSpeed), this.combat.moveFactor(pet, now)),
        now,
        now < pet.rootedUntil,
      );
      if (!res.applied) return;
      // Leash: a manually driven pet cannot wander away from its tamer.
      const max = this.cfg.pets.maxTamerDistance;
      const dist = Math.hypot(pet.x - session.tamer.x, pet.z - session.tamer.z);
      if (dist > max) {
        const scale = max / dist;
        pet.x = session.tamer.x + (pet.x - session.tamer.x) * scale;
        pet.z = session.tamer.z + (pet.z - session.tamer.z) * scale;
        res.corrected = true;
      }
      this.afterMove(session, pet, res, 1);
      if (pet.net.anim !== session.petMove.mode) pet.net.anim = session.petMove.mode;
      return;
    }

    const res = validateMove(
      this.cfg,
      this.map,
      session.tamer,
      session.tamerMove,
      claim,
      tamerSpeeds(this.cfg),
      now,
      false,
      true, // tamers swim
    );
    if (!res.applied) return;
    this.afterMove(session, session.tamer, res, 0);
    if (session.tamer.net.anim !== session.tamerMove.mode) session.tamer.net.anim = session.tamerMove.mode;
    this.grid.setObserver(session, session.tamer.x, session.tamer.z);
    this.setFlag(session.tamer.net, EntityFlags.SafeZone, this.map.inSafeZone(session.tamer.x, session.tamer.z));
  }

  /** Applies an accepted move (its seq travels in the owner's stream header: MoveState.lastSeq). */
  private afterMove(session: PlayerSession, body: Body, res: ReturnType<typeof validateMove>, target: 0 | 1) {
    this.moved(body);
    if (res.violation) this.net.violation(session, res.violation.kind, res.violation.points);
    if (res.corrected) this.correct(session, target, body);
  }

  /**
   * Tells the player where its tamer / driven pet really is, as of its last accepted move (seq): the client
   * keeps what it predicted after that move on top of the corrected position (reconciliation).
   */
  correct(session: PlayerSession, target: 0 | 1, body: Body) {
    this.stream.event(session, {
      type: EventType.Correction,
      at: this.now(),
      target,
      seq: (target === 1 ? session.petMove : session.tamerMove).lastSeq & 0xffff,
      x: toCm(body.x),
      y: toCm(body.y),
      z: toCm(body.z),
    });
  }

  /* ------------------------------------------------------------------ */
  /* Summon / recall                                                      */
  /* ------------------------------------------------------------------ */

  /**
   * Is the player's fight still going on? Their pet (or the last one out) hit or was hit within combat.regenDelay.
   */
  inCombat(session: PlayerSession, now = this.now()) {
    const last = Math.max(session.pet?.lastHitAt ?? 0, session.lastFightAt ?? 0);
    return last > 0 && now - last < this.cfg.combat.regenDelay * 1000;
  }

  /** Seconds before the player may change pets again (combat.swapCooldown; 0 = now). */
  swapCooldownLeft(session: PlayerSession, now = this.now()) {
    return Math.max(0, ((session.swapReadyAt ?? 0) - now) / 1000);
  }

  /**
   * Summons a party pet, recalling the one out. In combat a change follows combat.swapInCombat and
   * combat.swapCooldown, except right after a faint (combat.swapAfterFaint).
   */
  summon(session: PlayerSession, petUid: string): string | null {
    const model = session.profile.pets.get(petUid);
    if (!model || model.location !== "party") return "PET_NOT_IN_PARTY";
    if (model.hp <= 0) return "PET_FAINTED";
    const species = this.gd.species.get(model.speciesId);
    if (!species) return "UNKNOWN_SPECIES";
    if (session.pet?.model.id === petUid) return null;
    const now = this.now();
    const combat = this.cfg.combat;
    const free = session.swapFree === true && combat.swapAfterFaint;
    const fighting = !free && this.inCombat(session, now);
    if (fighting) {
      if (!combat.swapInCombat) return "SWAP_IN_COMBAT";
      if (now < (session.swapReadyAt ?? 0)) return "SWAP_COOLDOWN";
    }
    if (session.pet) this.recall(session);
    session.swapFree = false;
    if (fighting && combat.swapCooldown > 0) session.swapReadyAt = now + combat.swapCooldown * 1000;
    const stats = statsOf(this.gd, species, model.level, model);
    model.hp = Math.min(model.hp, stats.maxHp);
    model.mp = Math.min(model.mp, stats.maxMp);

    const net = new NetEntity();
    net.kind = EntityKind.Pet;
    net.speciesId = species.id;
    net.level = model.level;
    net.name = model.nickname;
    net.link = session.tamer.id;
    if (model.shiny) net.flags |= EntityFlags.Shiny;
    net.maxHp = stats.maxHp;
    net.hp = model.hp;
    net.maxMp = stats.maxMp;
    net.mp = model.mp;

    const walkable = (x: number, z: number) => this.map.isWalkable(x, z);
    const { tamer } = session;
    const slot = followSlot(
      tamer.x,
      tamer.z,
      tamer.yaw,
      this.cfg.pets.followingDistance,
      walkable,
      this.cfg.pets.follow.slotAngles,
    );
    const pet: SummonedPet = {
      kind: "pet",
      id: this.nextId("p"),
      net,
      owner: session,
      model,
      manual: false,
      order: null,
      follow: newFollowState(),
      focusId: null,
      focusUntil: 0,
      x: slot ? slot.x : session.tamer.x,
      y: session.tamer.y,
      z: slot ? slot.z : session.tamer.z,
      yaw: session.tamer.yaw,
      species,
      level: model.level,
      stats,
      hp: model.hp,
      mp: model.mp,
      cooldowns: new Map(),
      gcdUntil: 0,
      rootedUntil: 0,
      lastHitAt: 0,
      dead: false,
      effects: [],
      immunities: new Map(),
      castingUntil: 0,
    };
    session.pet = pet;
    this.spawnEntity(pet);
    this.fighters.set(pet.id, pet);
    this.stream.see(session, pet);
    session.client.view?.add(net);
    session.client.view?.add(net, TAG_OWNER);
    session.tamer.net.link = pet.id;
    session.petMove.lastAt = this.now();
    session.petMove.budget = 0;
    return null;
  }

  /** Tells the player where their manually driven pet really is (knockback, leash). */
  correctPet(session: PlayerSession) {
    const pet = session.pet;
    if (!pet) return;
    session.petMove.budget = 0;
    this.correct(session, 1, pet);
  }

  recall(session: PlayerSession) {
    const pet = session.pet;
    if (!pet) return;
    this.effects.clear(pet);
    // The fight goes on without it: the next pet still counts as a change in combat (combat.swapInCombat).
    session.lastFightAt = Math.max(session.lastFightAt ?? 0, pet.lastHitAt);
    // Recalling the pet mid-duel gives the duel up.
    if (this.duel.isDueling(session)) this.duel.forfeit(session);
    pet.model.hp = Math.max(0, Math.round(pet.hp));
    pet.model.mp = Math.max(0, Math.round(pet.mp));
    session.profile.markDirty();
    session.pet = null;
    session.tamer.net.link = "";
    this.despawnEntity(pet.id);
    session.client.view?.remove(pet.net);
  }

  setManual(session: PlayerSession, manual: boolean) {
    if (!session.pet) return "NO_PET";
    session.pet.manual = manual;
    session.pet.order = null;
    session.petMove.lastAt = this.now();
    session.petMove.budget = 0;
    this.setFlag(session.pet.net, EntityFlags.ManualControl, manual);
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Tick                                                                 */
  /* ------------------------------------------------------------------ */

  tick(dtMs: number) {
    const dt = dtMs / 1000;
    const now = this.now();
    if (this.timers.length) {
      const due = this.timers.filter(t => t.at <= now);
      if (due.length) {
        this.timers = this.timers.filter(t => t.at > now);
        for (const t of due) t.fn();
      }
    }
    for (const session of this.sessions.values()) if (session.pet) this.updatePet(session, session.pet, dt, now);
    this.wild.tick(dt, now);
    this.combat.tick(dt, now);
    this.effects.tick(now);
    this.trade.tick();
    this.group.tick();
    this.duel.tick();
    for (const t of this.tickers) {
      try {
        t(dtMs, now);
      } catch (error) {
        logger.error("module tick failed", error);
      }
    }
  }

  private updatePet(session: PlayerSession, pet: SummonedPet, dt: number, now: number) {
    if (pet.dead) return;
    this.combat.regen(pet, dt, now);
    if (pet.manual) return;
    // Ordered to attack (follow mode): walk into range and fight, then come back.
    if (pet.order && this.combat.driveOrder(pet, dt, now)) return;
    if (now < pet.rootedUntil) return;
    // Follow mode: the server walks the pet beside its tamer (FollowRules).
    const tamer = session.tamer;
    const dx = tamer.x - pet.x;
    const dz = tamer.z - pet.z;
    const dist = Math.hypot(dx, dz);
    const follow = this.cfg.pets.followingDistance;
    if (dist > this.cfg.pets.maxTamerDistance) {
      pet.x = tamer.x - (dx / dist) * follow;
      pet.z = tamer.z - (dz / dist) * follow;
      pet.y = tamer.y;
      pet.follow.speed = 0;
      this.moved(pet);
      return;
    }
    // Slows / speed-ups scale the follow speed too; far behind, it runs faster to catch up.
    const speedMul = (this.effects.stats(pet).moveSpeed / pet.stats.moveSpeed) * this.combat.moveFactor(pet, now);
    const maxSpeed =
      Math.max(pet.stats.moveSpeed, this.cfg.movement.runSpeed * (dist > follow * 3 ? 1.5 : 1)) * speedMul;
    const step = followStep(pet.follow, {
      petX: pet.x,
      petZ: pet.z,
      petYaw: pet.yaw,
      tamerX: tamer.x,
      tamerZ: tamer.z,
      tamerYaw: tamer.yaw,
      followDistance: follow,
      maxSpeed,
      walkSpeed: this.cfg.movement.walkSpeed,
      dt,
      walkable: (x, z) => this.map.isWalkable(x, z),
      config: this.cfg.pets.follow,
      focus: this.combatFocus(pet, now),
    });
    const anim = step.anim === "run" ? MoveMode.Run : step.anim === "walk" ? MoveMode.Walk : MoveMode.Idle;
    if (pet.net.anim !== anim) pet.net.anim = anim;
    if (!step.moved) return;
    if (step.x !== pet.x || step.z !== pet.z) pet.y += (tamer.y - pet.y) * Math.min(1, dt * 5);
    pet.x = step.x;
    pet.z = step.z;
    pet.yaw = step.yaw;
    this.moved(pet);
  }

  /**
   * The enemy a tamer's pet is still facing: the last one it cast at or was hit by, for combat.awarenessSeconds,
   * while that enemy lives. Null = nothing going on.
   */
  private combatFocus(pet: SummonedPet, now: number): { x: number; z: number } | null {
    if (!pet.focusId || now >= pet.focusUntil) return null;
    const enemy = this.fighter(pet.focusId);
    if (!enemy || enemy.dead) {
      pet.focusId = null;
      return null;
    }
    return { x: enemy.x, z: enemy.z };
  }

  /** Remembers who a tamer's pet is fighting (it keeps facing them for combat.awarenessSeconds). */
  noteFight(pet: SummonedPet, enemyId: string, now: number) {
    pet.focusId = enemyId;
    pet.focusUntil = now + this.cfg.combat.awarenessSeconds * 1000;
  }

  /** Syncs hp/mp of a fighter into its replicated entity (only when changed). */
  syncVitals(fighter: Fighter) {
    const hp = Math.max(0, Math.round(fighter.hp));
    const mp = Math.max(0, Math.round(fighter.mp));
    if (fighter.net.hp !== hp) fighter.net.hp = hp;
    if (fighter.net.mp !== mp) fighter.net.mp = mp;
  }
}
