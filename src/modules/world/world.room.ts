import { Room, type Client, type AuthContext, ServerError } from "@colyseus/core";
import { StateView } from "@colyseus/schema";
import { WorldState } from "./schema/WorldState.js";
import { World, type WorldNet } from "./world.js";
import { ActionSystem } from "./systems/actions.js";
import { FriendService } from "../social/friend.service.js";
import { GuildService } from "../social/guild.service.js";
import { newMoveState } from "./systems/movement.js";
import { C2S, Req, S2C, fail, type Reply, type RequestPayload } from "./protocol.js";
import type { PlayerSession } from "./runtime.js";
import { OnlineRegistry, type Control } from "../presence/online-registry.js";
import { applyLiveGmOp } from "./systems/gm-live.js";
import type { GmOp } from "../player/gm-ops.js";
import { verifyAccessToken, type AccessClaims } from "../account/tokens.js";
import { AuthService } from "../account/auth.service.js";
import { AppError, isAppError } from "../../shared/errors/app-error.js";
import { Revocation } from "../account/revocation.js";
import { PlayerRepository } from "../player/player.repository.js";
import { SessionLimiter, type LimitKind } from "../../domain/anticheat/TokenBucket.js";
import { ViolationTracker, type ViolationKind } from "../../domain/anticheat/ViolationTracker.js";
import { ReportRepository } from "../moderation/report.repository.js";
import { env } from "../../config/env.js";
import { logger } from "../../shared/logging/logger.js";
import { FEATURE_OF } from "./features.js";
import { moduleEnabled, parseModuleConfig, registeredModules, type ModuleContext } from "../extensions/world-module.js";
import { defaultRng } from "../../domain/rules/Rng.js";
import { ActionId, readMove } from "../../domain/net/StreamProtocol.js";
import { gameData } from "../../config/catalog.js";

export const CloseCodes = { Kicked: 4003, DuplicateLogin: 4004, WrongMap: 4005 } as const;

interface JoinOptions {
  mapId?: string;
}

/**
 * One channel of one map. Filtered by `mapId` (see app.config.ts), so the
 * matchmaker opens a new channel when this one is full.
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  private world!: World;
  private actions!: ActionSystem;
  private readonly byClient = new Map<string, PlayerSession>();
  private readonly requestTypes = new Set<string>();
  private stopGrants: (() => void) | null = null;
  private stopControls: (() => void) | null = null;

  static override async onAuth(token: string, _options: JoinOptions, _ctx: AuthContext): Promise<AccessClaims> {
    const claims = verifyAccessToken(token);
    if (!claims || (await Revocation.isRevoked(claims))) throw new ServerError(401, "INVALID_TOKEN");
    return claims;
  }

  override onCreate(options: JoinOptions) {
    const gd = gameData();
    const map = gd.maps.get(String(options?.mapId ?? ""));
    if (!map) throw new ServerError(404, "UNKNOWN_MAP");

    this.maxClients = env.WORLD_MAX_CLIENTS;
    this.maxMessagesPerSecond = env.MAX_MESSAGES_PER_SECOND;
    this.patchRate = env.WORLD_PATCH_MS;
    this.autoDispose = true;
    this.setState(new WorldState());
    this.setMetadata({ mapId: map.id });

    const net: WorldNet = {
      send: (session, type, msg) => session.client.send(type, msg),
      violation: (session, kind, points) => this.onViolation(session, kind, points),
      profileChanged: session => this.queueProfilePush(session),
      saveTogether: (profiles, extra) => PlayerRepository.saveMany(profiles, extra),
    };
    this.world = new World(gd, map, this.state, net, defaultRng, () => this.clock.currentTime);
    this.actions = new ActionSystem(this.world);

    this.setSimulationInterval(dt => this.world.tick(dt), env.WORLD_TICK_MS);
    this.clock.setInterval(() => {
      void this.flushDirty();
    }, env.SAVE_INTERVAL_SECONDS * 1000);

    this.registerMessages();
    this.setupModules();
    // Admin grants for players of this room (sent through presence, see OnlineRegistry.grant).
    this.stopControls = OnlineRegistry.onControl(control => {
      for (const session of this.byClient.values()) {
        if (session.accountId !== control.accountId) continue;
        if (control.kind === "guild") {
          const id = Number(control.data?.guildId ?? 0);
          const name = String(control.data?.name ?? "");
          const tag = String(control.data?.tag ?? "");
          session.profile.setGuild(id > 0 ? { id, name, tag } : null);
          this.world.syncGuild(session);
          this.queueProfilePush(session);
        }
        if (control.kind === "session-revoked" && session.sid === Number(control.data?.sid))
          this.kick(session, "SESSION_REVOKED");
        if (control.kind === "mute") {
          session.mutedUntil = Number(control.data?.until ?? 0);
          session.muteReason = String(control.data?.reason ?? "");
          session.client.send(S2C.Muted, { until: session.mutedUntil, reason: session.muteReason });
        }
        if (control.kind === "gm") void this.applyGm(session, control);
      }
    });
    this.stopGrants = OnlineRegistry.onGrant(grant => {
      for (const session of this.byClient.values()) {
        if (session.accountId !== grant.accountId) continue;
        const character = session.profile.character;
        if (grant.gold) character.gold = Math.min(this.world.cfg.economy.maxGold, character.gold + grant.gold);
        for (const it of grant.items ?? [])
          session.profile.container("bag").set(it.itemId, session.profile.count("bag", it.itemId) + it.quantity);
        session.profile.markDirty();
        this.queueProfilePush(session);
      }
    });
    logger.info(`world room ${this.roomId} created for map '${map.id}'`);
  }

  /* ------------------------------ messages ------------------------------ */

  private registerMessages() {
    this.onMessage(C2S.Move, (client, msg) => {
      const session = this.session(client, "move");
      if (session) this.world.handleMove(session, msg);
    });
    this.onMessage(C2S.StreamReady, client => {
      const session = this.byClient.get(client.sessionId);
      if (session) this.world.stream.ready(session, this.clock.currentTime);
    });
    this.onMessageBytes(C2S.MoveBytes, (client, bytes: Uint8Array) => {
      const session = this.session(client, "move");
      if (!session) return;
      const move = readMove(bytes);
      if (!move) {
        this.onViolation(session, "invalid", 2);
        return;
      }
      this.world.handleMoveInput(session, move.seq, move.target, move.x, move.y, move.z, move.yaw, move.mode);
    });

    const req = (
      type: string,
      kind: LimitKind,
      fn: (session: PlayerSession, msg: RequestPayload) => Reply | Promise<Reply>,
    ) => this.registerRequest(type, kind, fn);
    const world = this.world;
    const actions = this.actions;

    req(Req.Profile, "request", session => ({ ok: true, profile: session.profile.toDto(world.gd) }));
    req(Req.Summon, "action", (session, msg) => {
      const error = world.summon(session, String(msg.petUid ?? ""));
      if (!error) this.queueProfilePush(session);
      return error
        ? fail(error)
        : {
            ok: true,
            entityId: session.pet?.id,
            swapCooldown: Math.round(world.swapCooldownLeft(session) * 100) / 100,
          };
    });
    req(Req.Recall, "action", session => {
      world.recall(session);
      this.queueProfilePush(session);
      return { ok: true };
    });
    req(Req.PetControl, "action", (session, msg) => {
      const error = world.setManual(session, msg.manual === true);
      return error ? fail(error) : { ok: true };
    });
    req(Req.Cast, "action", (session, msg) => {
      const { error, queued } = world.combat.playerCast(session, {
        skillId: msg.skillId,
        targetId: typeof msg.targetId === "string" ? msg.targetId : undefined,
        dx: msg.dx,
        dz: msg.dz,
        x: msg.x,
        z: msg.z,
        auto: msg.auto,
      });
      // A malformed request is suspicious. An out-of-range cast is not: the target moved, or the pet lags the
      // player's view by the ping, and the refusal already denies it. A stream of them is the rate limit's job.
      if (error === "INVALID" || error === "INVALID_DIRECTION") this.onViolation(session, "invalid", 1);
      return error ? fail(error) : { ok: true, queued };
    });
    req(Req.PetStop, "action", session => {
      world.combat.stopOrder(session);
      return { ok: true };
    });
    req(Req.Capture, "action", (session, msg) => actions.capture(session, msg));
    req(Req.UseItem, "action", (session, msg) => actions.useItem(session, msg));
    req(Req.PartySwap, "request", (session, msg) => actions.partySwap(session, msg));
    req(Req.PartyDeposit, "request", (session, msg) => actions.deposit(session, msg));
    req(Req.PartyWithdraw, "request", (session, msg) => actions.withdraw(session, msg));
    req(Req.PetRename, "request", (session, msg) => actions.rename(session, msg));
    req(Req.PetRelease, "request", (session, msg) => actions.release(session, msg));
    req(Req.ItemToWarehouse, "request", (session, msg) => actions.moveItem(session, "bag", msg));
    req(Req.ItemToBag, "request", (session, msg) => actions.moveItem(session, "warehouse", msg));
    req(Req.ItemDrop, "request", (session, msg) => actions.dropItem(session, msg));
    req(Req.Heal, "request", (session, msg) => actions.heal(session, msg));
    req(Req.Portal, "request", (session, msg) => actions.portal(session, msg));
    req(Req.Chat, "chat", (session, msg) => world.chat.send(session, msg));
    req(Req.ShopBuy, "request", (session, msg) => actions.shopBuy(session, msg));
    req(Req.ShopSell, "request", (session, msg) => actions.shopSell(session, msg));
    const t = world.trade;
    req(Req.TradeRequest, "request", (session, msg) => t.request(session, msg));
    req(Req.TradeRespond, "request", (session, msg) => t.respond(session, msg));
    req(Req.TradeOffer, "request", (session, msg) => t.offer(session, msg));
    req(Req.TradeConfirm, "request", (session, msg) => t.confirm(session, msg));
    req(Req.TradeCancel, "request", session => t.cancel(session));
    req(Req.PetEvolve, "request", (session, msg) => actions.evolve(session, msg));
    const quests = world.quests;
    req(Req.QuestAccept, "request", (session, msg) => quests.accept(session, msg));
    req(Req.QuestAbandon, "request", (session, msg) => quests.abandon(session, msg));
    req(Req.QuestTurnIn, "request", (session, msg) => quests.turnIn(session, msg));
    req(Req.NpcTalk, "request", (session, msg) => quests.talk(session, msg));
    req(Req.GroupInvite, "request", (session, msg) => world.group.invite(session, msg));
    req(Req.GroupRespond, "request", (session, msg) => world.group.respond(session, msg));
    req(Req.GroupLeave, "request", session => world.group.leave(session));
    req(Req.GroupKick, "request", (session, msg) => world.group.kick(session, msg));
    req(Req.GroupSettings, "request", (session, msg) => world.group.settings(session, msg));
    req(Req.DuelRequest, "request", (session, msg) => world.duel.request(session, msg));
    req(Req.DuelRespond, "request", (session, msg) => world.duel.respond(session, msg));
    req(Req.DuelForfeit, "request", session => world.duel.forfeit(session));
    req(Req.DexClaim, "request", session => world.dex.claim(session));
    req(Req.PetEquip, "request", (session, msg) => actions.equip(session, msg));
    req(Req.PetUnequip, "request", (session, msg) => actions.unequip(session, msg));

    // Friends and whispers: database + presence, not the profile.
    const social =
      (
        fn: (
          session: PlayerSession,
          me: { id: number; name: string },
          msg: RequestPayload,
        ) => Promise<Record<string, unknown> | void>,
      ) =>
      async (session: PlayerSession, msg: RequestPayload): Promise<Reply> => {
        try {
          const extra = await fn(
            session,
            { id: session.profile.character.id, name: session.profile.character.name },
            msg,
          );
          return { ok: true, ...(extra ?? {}) };
        } catch (error) {
          if (error instanceof AppError) return fail(error.code);
          throw error;
        }
      };
    req(
      Req.FriendList,
      "request",
      social(async (_s, me) => ({ friends: await FriendService.list(me) })),
    );
    req(
      Req.FriendRequest,
      "request",
      social((_s, me, msg) => FriendService.request(me, msg.name)),
    );
    req(
      Req.FriendRespond,
      "request",
      social((_s, me, msg) => FriendService.respond(me, msg.characterId, msg.accept)),
    );
    req(
      Req.FriendRemove,
      "request",
      social((_s, me, msg) => FriendService.remove(me, msg.characterId)),
    );
    const gs = (session: PlayerSession) => ({
      id: session.profile.character.id,
      name: session.profile.character.name,
      level: session.profile.character.level,
      accountId: session.accountId,
      profile: session.profile,
    });
    req(
      Req.GuildInfo,
      "request",
      social(async (_s, me) => ({ guild: await GuildService.view(me), invites: await GuildService.invitesFor(me) })),
    );
    req(
      Req.GuildCreate,
      "request",
      social((session, _me, msg) => GuildService.create(gs(session), msg)),
    );
    req(
      Req.GuildInvite,
      "request",
      social((session, _me, msg) => GuildService.invite(gs(session), msg.name)),
    );
    req(
      Req.GuildRespond,
      "request",
      social((session, _me, msg) => GuildService.respond(gs(session), msg.guildId, msg.accept)),
    );
    req(
      Req.GuildLeave,
      "request",
      social(session => GuildService.leave(gs(session))),
    );
    req(
      Req.GuildKick,
      "request",
      social((session, _me, msg) => GuildService.kick(gs(session), msg.characterId)),
    );
    req(
      Req.GuildSetRank,
      "request",
      social((session, _me, msg) => GuildService.setRank(gs(session), msg.characterId, msg.rank)),
    );
    req(
      Req.GuildTransfer,
      "request",
      social((session, _me, msg) => GuildService.transfer(gs(session), msg.characterId)),
    );
    req(
      Req.GuildMotd,
      "request",
      social((session, _me, msg) => GuildService.setMotd(gs(session), msg.text)),
    );
    req(
      Req.GuildDisband,
      "request",
      social(session => GuildService.disband(gs(session))),
    );
    req(Req.MailList, "request", session => world.mail.list(session));
    req(Req.MailRead, "request", (session, msg) => world.mail.read(session, msg));
    req(Req.MailClaim, "request", (session, msg) => world.mail.claim(session, msg));
    req(Req.MailDelete, "request", (session, msg) => world.mail.remove(session, msg));
    req(Req.MailSend, "request", (session, msg) => world.mail.send(session, msg));
    req(Req.MarketSearch, "request", (session, msg) => world.market.search(session, msg));
    req(Req.MarketMine, "request", session => world.market.mine(session));
    req(Req.MarketCreate, "request", (session, msg) => world.market.create(session, msg));
    req(Req.MarketBuy, "request", (session, msg) => world.market.buy(session, msg));
    req(Req.MarketCancel, "request", (session, msg) => world.market.cancel(session, msg));
    req(Req.AchievementClaim, "request", (session, msg) => world.progress.claimAchievement(session, msg));
    req(Req.DailyStatus, "request", session => world.progress.dailyStatus(session));
    req(Req.DailyClaim, "request", session => world.progress.claimDaily(session));
    req(Req.Emote, "action", (session, msg) => {
      const i = world.cfg.emotes.indexOf(String(msg.emote ?? ""));
      if (i < 0) return fail("UNKNOWN_EMOTE");
      world.setAction(session.tamer, ActionId.Emote, i);
      return { ok: true };
    });
    req(Req.Whisper, "chat", (session, msg) => world.chat.whisper(session, msg));
    req(Req.Block, "request", (session, msg) => world.chat.block(session, msg));
    req(Req.Unblock, "request", (session, msg) => world.chat.unblock(session, msg));
    req(Req.BlockList, "request", session => world.chat.blockedList(session));
    req(Req.Report, "request", (session, msg) => world.chat.report(session, msg));

    this.onMessage("*", (client, type) => {
      const session = this.byClient.get(client.sessionId);
      if (session) this.onViolation(session, "invalid", 1);
      logger.debug(`unknown message '${String(type)}' from ${client.sessionId}`);
    });
  }

  /** Session lookup + per-category rate limiting. */
  /**
   * Registers a request handler (core systems and modules alike): rate limit
   * category, feature flag (FEATURE_OF), plain-object payload, errors logged and
   * answered SERVER_ERROR, `saveNow` saves the player before replying.
   */
  registerRequest(
    type: string,
    kind: LimitKind,
    fn: (session: PlayerSession, msg: RequestPayload) => Reply | Promise<Reply>,
  ) {
    if (this.requestTypes.has(type)) throw new Error(`request '${type}' is registered twice`);
    this.requestTypes.add(type);
    const feature = FEATURE_OF[type];
    this.onMessage(type, async (client, msg) => {
      const session = this.session(client, kind);
      if (!session) return fail("RATE_LIMITED");
      if (feature && !this.world.cfg.features[feature]) return fail("FEATURE_DISABLED");
      // Payloads are plain objects; anything else (arrays, primitives) reads as empty.
      const payload = msg !== null && typeof msg === "object" && !Array.isArray(msg) ? msg : {};
      try {
        const reply = await fn(session, payload);
        if (reply.saveNow) {
          delete reply.saveNow;
          await this.save(session);
        }
        return reply;
      } catch (error) {
        // Never leak internals (stack, SQL) to the client.
        logger.error(`request '${type}' failed for account ${session.accountId}`, error);
        return fail("SERVER_ERROR");
      }
    });
  }

  /** Runs the setup of every registered module enabled in config.modules (its config parsed by its schema). */
  private setupModules() {
    for (const module of registeredModules()) {
      const world = this.world;
      if (!moduleEnabled(world.gd, module.name)) continue;
      const parsed = parseModuleConfig(module, world.gd);
      if (!parsed.ok) {
        // Checked at boot (checkModuleConfigs): only a config changed at runtime gets here. The module stays off.
        logger.error(`module '${module.name}' is off in room ${this.roomId}: ${parsed.problems.join("; ")}`);
        continue;
      }
      const ctx: ModuleContext<unknown> = {
        world: world,
        config: parsed.config,
        request: (type, handler, kind = "request") => this.registerRequest(type, kind, handler),
        on: (name, handler) => {
          world.events.on(name, handler);
        },
        tick: fn => world.addTicker(fn),
        every: (ms, fn) => {
          this.clock.setInterval(fn, ms);
        },
        send: (session, type, message) => session.client.send(type, message),
        profileChanged: session => this.queueProfilePush(session),
        state: session => session.profile.moduleState(module.name),
        saveLater: session => session.profile.markDirty(),
      };
      try {
        module.setup(ctx);
      } catch (error) {
        logger.error(`module '${module.name}' failed to set up`, error);
        throw error;
      }
    }
  }

  private session(client: Client, kind: LimitKind): PlayerSession | null {
    const session = this.byClient.get(client.sessionId);
    if (!session) return null;
    if (!session.limiter.allow(kind, this.clock.currentTime)) {
      this.onViolation(session, "rate", kind === "move" ? 0.5 : 1);
      return null;
    }
    return session;
  }

  /* ------------------------------ lifecycle ------------------------------ */

  override async onJoin(client: Client, options: JoinOptions, auth: AccessClaims) {
    const gd = this.world.gd;
    let account: Awaited<ReturnType<typeof AuthService.loadForSession>>;
    try {
      account = await AuthService.loadForSession(auth.sub, auth.ver);
    } catch (error) {
      const code = error instanceof AppError ? error.code : "INVALID_TOKEN";
      throw new ServerError(code === "ACCOUNT_BANNED" ? 403 : 401, code);
    }
    await OnlineRegistry.takeOver(auth.sub);
    await OnlineRegistry.claim(auth.sub, client.sessionId);

    let profile: Awaited<ReturnType<typeof PlayerRepository.loadByAccount>>;
    try {
      profile = await PlayerRepository.loadByAccount(auth.sub);
      if (!profile) throw new ServerError(404, "NO_CHARACTER");
      // The client must join the room of its character's current map.
      if (profile.character.mapId !== this.world.map.id)
        throw new ServerError(409, `WRONG_MAP:${profile.character.mapId}`);
      // A concurrent login of the same account won while we were loading.
      if (!(await OnlineRegistry.owns(auth.sub, client.sessionId))) throw new ServerError(409, "DUPLICATE_LOGIN");
    } catch (error) {
      await OnlineRegistry.unclaim(auth.sub, client.sessionId);
      throw error;
    }
    const character = profile.character;
    if (character.pendingSpawnId || !this.world.map.isWalkable(character.posX, character.posZ)) {
      const sp = this.world.map.spawnPoint(character.pendingSpawnId ?? undefined);
      character.posX = sp.x;
      character.posY = sp.y;
      character.posZ = sp.z;
      character.rotY = sp.rot;
      character.pendingSpawnId = null;
      profile.markDirty();
    }

    const now = this.clock.currentTime;
    client.view = new StateView();
    const session: PlayerSession = {
      client,
      accountId: auth.sub,
      sid: auth.sid ?? 0,
      profile,
      tamer: {
        id: `t${character.id}`,
        net: null as never,
        x: character.posX,
        y: character.posY,
        z: character.posZ,
        yaw: character.rotY,
      },
      tamerMove: newMoveState(now),
      petMove: newMoveState(now),
      pet: null,
      limiter: new SessionLimiter(now),
      violations: new ViolationTracker(now),
      lastChatAt: 0,
      chatAt: new Map(),
      heard: [],
      reportTimes: [],
      mutedUntil: account.mutedUntil ? account.mutedUntil.getTime() : 0,
      muteReason: account.muteReason ?? "",
      transferring: false,
      kicked: false,
      profilePushQueued: false,
      savedX: character.posX,
      savedZ: character.posZ,
      onEnterView: id => this.world.viewEnter(session, id),
      onLeaveView: id => this.world.viewLeave(session, id),
    };
    this.byClient.set(client.sessionId, session);
    await OnlineRegistry.register(
      auth.sub,
      client.sessionId,
      profile,
      reason => this.endSession(session, CloseCodes.DuplicateLogin, reason),
      (type, msg) => {
        // Server-wide chat and whispers from other players: keep them as report evidence.
        if (type === S2C.Chat || type === S2C.Whisper) this.world.chat.heard(session, msg as never);
        session.client.send(type, msg);
      },
    );
    client.send(S2C.NetDict, {
      skills: this.world.skillIds,
      emotes: gd.config.emotes,
      actions: gd.config.actions,
      statuses: [...gd.statuses.keys()],
    });
    this.world.addPlayer(session);
    client.send(S2C.Profile, profile.toDto(gd));
    void this.markSeen([character.id]);
    this.world.progress.check(session);
    if (this.world.cfg.features.mail)
      this.world.mail.greet(session).catch(error => logger.warn("mail greet failed", error));
  }

  /** Right before the schema patch: each client's stream frame, sent just after that patch. */
  override onBeforePatch() {
    this.world.stream.flush(Math.floor(this.clock.currentTime), (session, bytes) =>
      session.client.sendBytes(S2C.Stream, bytes, { afterNextPatch: true }),
    );
  }

  override async onDrop(client: Client) {
    const session = this.byClient.get(client.sessionId);
    // Kicked or changing map: no reconnection window, onLeave saves right away.
    if (!session || session.transferring || session.kicked) return;
    // Freeze the tamer in place for a short reconnection window.
    if (session.pet) this.world.recall(session);
    const reconnection = this.allowReconnection(client, env.RECONNECT_SECONDS);
    session.reconnection = reconnection;
    try {
      await reconnection;
    } catch {
      /* timed out, or ended by endSession → onLeave runs */
    } finally {
      session.reconnection = undefined;
    }
  }

  override onReconnect(client: Client) {
    const session = this.byClient.get(client.sessionId);
    if (!session) return;
    session.client = client;
    const now = this.clock.currentTime;
    session.tamerMove = newMoveState(now);
    session.petMove = newMoveState(now);
    this.world.stream.resync(session);
    client.send(S2C.Profile, session.profile.toDto(this.world.gd));
  }

  override async onLeave(client: Client) {
    const session = this.byClient.get(client.sessionId);
    if (!session) return;
    this.byClient.delete(client.sessionId);
    this.world.removePlayer(session);
    try {
      await this.save(session);
    } finally {
      await this.markSeen([session.profile.character.id]);
      await OnlineRegistry.release(session.accountId, client.sessionId);
    }
  }

  override async onDispose() {
    this.stopGrants?.();
    this.stopControls?.();
    await this.flushDirty(true);
  }

  /* ------------------------------ persistence ------------------------------ */

  /** A Game Master change from the operator panel (OnlineRegistry.request): applied live, answered with the result. */
  private async applyGm(session: PlayerSession, control: Control) {
    let result: Record<string, unknown>;
    try {
      const live = applyLiveGmOp(this.world, session, control.data?.op as GmOp);
      if (live.saveNow) await this.save(session);
      delete live.saveNow;
      result = { ok: true, ...live };
    } catch (error) {
      if (!isAppError(error)) logger.error(`gm change failed for account ${session.accountId}`, error);
      result = { ok: false, error: isAppError(error) ? error.code : "SERVER_ERROR" };
    }
    if (control.replyTo) OnlineRegistry.reply(control.replyTo, result);
  }

  private async save(session: PlayerSession) {
    if (session.pet) {
      session.pet.model.hp = Math.round(session.pet.hp);
      session.pet.model.mp = Math.round(session.pet.mp);
    }
    if (!session.transferring) {
      const character = session.profile.character;
      character.posX = session.tamer.x;
      character.posY = session.tamer.y;
      character.posZ = session.tamer.z;
      character.rotY = session.tamer.yaw;
    }
    session.savedX = session.tamer.x;
    session.savedZ = session.tamer.z;
    try {
      await PlayerRepository.save(session.profile);
    } catch (error) {
      logger.error(`save failed for account ${session.accountId}`, error);
    }
  }

  private async flushDirty(all = false) {
    const jobs: Promise<void>[] = [];
    for (const session of this.byClient.values()) {
      // Mid-trade: both sides are written together by the trade commit.
      if (session.profile.tradeLocked) continue;
      // Positions change constantly: they ride along with the periodic flush,
      // but players that stood still since the last save are skipped.
      const moved = Math.hypot(session.tamer.x - session.savedX, session.tamer.z - session.savedZ) > 1;
      if (all || session.profile.dirty || (moved && !session.transferring)) jobs.push(this.save(session));
    }
    await Promise.allSettled(jobs);
    await this.markSeen([...this.byClient.values()].map(session => session.profile.character.id));
  }

  /** Friends / guild lists: "last online" of these tamers is now (one query; a failure is only logged). */
  private async markSeen(characterIds: number[]) {
    if (!characterIds.length) return;
    try {
      await PlayerRepository.markSeen(characterIds);
    } catch (error) {
      logger.warn("lastSeen update failed", error);
    }
  }

  /** Coalesces profile pushes: at most one per patch. */
  private queueProfilePush(session: PlayerSession) {
    if (session.profilePushQueued) return;
    session.profilePushQueued = true;
    this.clock.setTimeout(() => {
      session.profilePushQueued = false;
      if (!this.byClient.has(session.client.sessionId)) return;
      session.client.send(S2C.Profile, session.profile.toDto(this.world.gd));
      this.world.progress.check(session);
    }, env.WORLD_PATCH_MS);
  }

  /* ------------------------------ anti-cheat ------------------------------ */

  private onViolation(session: PlayerSession, kind: ViolationKind, points: number) {
    const outcome = session.violations.add(kind, points, this.clock.currentTime);
    if (outcome === "none") return;
    // Fire and forget: a failed report must not delay the kick.
    void ReportRepository.insertCheatReport({
      accountId: session.accountId,
      characterId: session.profile.character.id,
      kind,
      score: session.violations.current,
      details: { counts: session.violations.counts, mapId: this.world.map.id, x: session.tamer.x, z: session.tamer.z },
      action: outcome === "kick" ? "kicked" : "logged",
    }).catch(error => logger.error("cheat report failed", error));
    if (outcome === "kick") {
      logger.warn(`kicking account ${session.accountId} (anti-cheat score ${session.violations.current.toFixed(1)})`);
      this.kick(session, "ANTI_CHEAT");
    }
  }

  private kick(session: PlayerSession, reason: string) {
    this.endSession(session, CloseCodes.Kicked, reason);
  }

  /**
   * Kicks a session (duplicate login, anti-cheat). One that already dropped and waits in its reconnection
   * window has no socket to close: the window is ended instead, so onLeave saves and releases the account
   * now. Otherwise a login right after a crash waited for the takeover timeout, and the old session's
   * late onLeave removed the new session's tamer (same entity id) and saved its stale profile over it.
   */
  private endSession(session: PlayerSession, code: number, reason: string) {
    session.kicked = true;
    if (session.reconnection) {
      session.reconnection.reject(false);
      return;
    }
    session.client.send(S2C.Kicked, { reason });
    session.client.leave(code, reason);
  }
}
