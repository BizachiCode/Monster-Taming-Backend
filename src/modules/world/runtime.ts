import type { Client, Deferred } from "@colyseus/core";
import type { NetEntity } from "./schema/WorldState.js";
import type { PetStats } from "../../domain/rules/StatRules.js";
import type { SpeciesDef, SpawnSpotDef } from "../../domain/catalog/types.js";
import type { PlayerProfile, PetModel } from "../../domain/player/PlayerProfile.js";
import type { SessionLimiter } from "../../domain/anticheat/TokenBucket.js";
import type { ViolationTracker } from "../../domain/anticheat/ViolationTracker.js";
import type { GridObserver } from "../../domain/world/SpatialGrid.js";
import type { MoveMode } from "./protocol.js";
import type { Individuality } from "../../domain/catalog/traits.js";
import type { Action as StreamAction } from "../../domain/net/StreamProtocol.js";
import type { FollowState } from "../../domain/rules/FollowRules.js";

/** Server-only state of anything that moves. Floats in metres; NetEntity holds the quantized copy. */
export interface Body {
  id: string;
  net: NetEntity;
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Last one-shot animation (cast, emote, throw), replicated with its start time. */
  action?: StreamAction | null;
}

/** Fighter = summoned pet or wild pet. */
export interface Fighter extends Body {
  species: SpeciesDef;
  level: number;
  stats: PetStats;
  hp: number;
  mp: number;
  /** skillId → server time (ms) when it is ready again. */
  cooldowns: Map<string, number>;
  gcdUntil: number;
  rootedUntil: number;
  lastHitAt: number;
  dead: boolean;
  /** Active status effects (see EffectSystem); stats stays the unmodified base. */
  effects: ActiveEffect[];
  /** Status (or crowd control) id → server time until which it cannot be applied again. */
  immunities: Map<string, number>;
  /** Server time until which a cast (castTime) is still winding up: no other cast meanwhile. */
  castingUntil: number;
  /** A "slowed" cast: until this server time the fighter moves at castSlow of its speed. */
  castSlowUntil?: number;
  castSlow?: number;
  /** Passive triggers on cooldown: "skillId:trigger index" → server time when it may fire again. */
  passiveReadyAt?: Map<string, number>;
}

export interface ActiveEffect {
  /** Status id (game data `statuses`). */
  type: string;
  magnitude: number;
  /** stacking "stack": current stacks (1 otherwise). */
  stacks: number;
  until: number;
  sourceId: string;
  /** Periodic statuses: next tick (server ms) and amount per tick. */
  nextTickAt: number;
  tick: number;
  /** Shield: hit points left. */
  absorb: number;
}

/**
 * What a pet in follow mode was told to do: walk into range of its target, then use the skill (once, or
 * again and again for an auto attack). Cleared when done, when the target is gone, or when the tamer
 * walks away.
 */
export interface PetOrder {
  skillId: string;
  targetId: string | null;
  /** Aimed ground point (area skills without a target). */
  aimX: number;
  aimZ: number;
  /** Keep using it whenever it is ready (auto attack with the basic attack). */
  repeat: boolean;
  /** A one-shot order gives up at this server time. */
  expiresAt: number;
  /** What the pet goes back to afterwards (the auto attack a skill interrupted). */
  then: PetOrder | null;
}

export interface SummonedPet extends Fighter {
  kind: "pet";
  owner: PlayerSession;
  model: PetModel;
  manual: boolean;
  /** Follow mode: an attack / skill the player ordered (see PetOrder). */
  order: PetOrder | null;
  /** Follow mode: speed, slot and the tamer's measured speed (FollowRules). */
  follow: FollowState;
  /** The enemy it last fought (cast at / was hit by) and until when it keeps facing it (server ms). */
  focusId: string | null;
  focusUntil: number;
}

export type WildState = "idle" | "roam" | "chase" | "return" | "dead";

export interface WildPet extends Fighter {
  kind: "wild";
  /** Rolled at spawn and kept by whoever captures it. */
  ind: Individuality;
  /** Damage taken per player (party exp split "damage"). */
  damageBy: Map<PlayerSession, number>;
  /** The tamers' pets that fought it (hit it or were hit by it), by pet uid: exp split among them (combat.expSplit). */
  fought: Map<string, { session: PlayerSession; damage: number }>;
  spot: SpotRuntime;
  state: WildState;
  targetId: string | null;
  destX: number;
  destZ: number;
  nextThinkAt: number;
  diedAt: number;
  /** Defeated but down on the ground (capturable) until this server time; 0 = a plain corpse. */
  downedUntil: number;
  /** Who may capture it while down (its defeater; their group too). */
  downedFor: PlayerSession | null;
}

export interface SpotRuntime {
  def: SpawnSpotDef;
  alive: Set<string>;
  /** Server times when a dead slot respawns. */
  respawnAt: number[];
  active: boolean;
  lastActiveAt: number;
}

export interface MoveState {
  lastSeq: number;
  lastAt: number;
  /** Metres the client may still move before being clamped. */
  budget: number;
  dashReadyAt: number;
  dashUntil: number;
  mode: MoveMode;
  /** Height of the last move on a support (ground, wall, water): airborne moves rise at most a jump above it. */
  supportY: number;
  /** Height when the glider opened (a glider only sinks). NaN = not gliding. */
  glideY: number;
}

export interface PlayerSession extends GridObserver {
  client: Client;
  accountId: number;
  /** Session (refresh token row) of the access token used to join: "sign this device out". */
  sid: number;
  profile: PlayerProfile;
  tamer: Body;
  tamerMove: MoveState;
  petMove: MoveState;
  pet: SummonedPet | null;
  /** Server time from which the player may change pets again (combat.swapCooldown). */
  swapReadyAt?: number;
  /** Last time (server ms) a pet of this player hit or was hit: still "in combat" for combat.regenDelay after it. */
  lastFightAt?: number;
  /** The pet fainted: the next one may come out at once (combat.swapAfterFaint). */
  swapFree?: boolean;
  /** Recovery item cooldowns: group (ItemDef.cooldownGroup, else its type) → server time it is ready again. */
  itemCooldowns?: Map<string, number>;
  limiter: SessionLimiter;
  violations: ViolationTracker;
  lastChatAt: number;
  /** Per channel: last message time (rate limit). */
  chatAt: Map<string, number>;
  mutedUntil: number;
  muteReason: string;
  /** Messages this player received recently: evidence for reports. */
  heard: { characterId: number; channel: string; text: string; at: number }[];
  reportTimes: number[];
  transferring: boolean;
  /** Kicked by the server (duplicate login, anti-cheat): no reconnection window. */
  kicked: boolean;
  /** Set while a dropped client may still reconnect (onDrop). Rejecting it ends the window: onLeave runs now. */
  reconnection?: Deferred<Client>;
  profilePushQueued: boolean;
  /** Position at the last save (skip periodic saves of players that stood still). */
  savedX: number;
  savedZ: number;
}

export interface Projectile {
  ownerId: string;
  /** true = fired by a player pet (hits wild), false = by a wild pet (hits player pets). */
  fromPlayer: boolean;
  skillId: string;
  x: number;
  z: number;
  dx: number;
  dz: number;
  speed: number;
  remaining: number;
  radius: number;
  /** Enemies it may still pass through. */
  pierce: number;
  /** Fighters it already struck (a piercing shot hits each one once). */
  struck: Set<string>;
  /** Homing: steers towards this fighter. */
  homingId: string | null;
}
