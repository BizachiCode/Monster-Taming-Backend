import type { GameConfig } from "../../../domain/catalog/types.js";
import type { MapData } from "../../../domain/catalog/GameData.js";
import type { ViolationKind } from "../../../domain/anticheat/ViolationTracker.js";
import { MoveMode } from "../protocol.js";
import type { Body, MoveState } from "../runtime.js";

export interface MoveClaim {
  seq: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  mode: number;
}

export interface MoveResult {
  /** false = stale / dropped silently. */
  applied: boolean;
  /** true = the client must snap to the body position. */
  corrected: boolean;
  violation?: { kind: ViolationKind; points: number };
}

export interface SpeedProfile {
  walk: number;
  run: number;
  dash: number;
  glide: number;
  climb: number;
  swim: number;
}

export function tamerSpeeds(cfg: GameConfig): SpeedProfile {
  const movement = cfg.movement;
  return {
    walk: movement.walkSpeed,
    run: movement.runSpeed,
    dash: movement.dashSpeed,
    glide: movement.glideSpeed,
    climb: movement.climbSpeed,
    swim: movement.swimSpeed,
  };
}

/** Pets run at their species speed; dashing pets get the tamer dash ratio. */
export function petSpeeds(cfg: GameConfig, moveSpeed: number): SpeedProfile {
  const movement = cfg.movement;
  const run = Math.max(moveSpeed, movement.runSpeed);
  return {
    // A pet keeps up with a walking tamer at least (slow species are not stuck at their crawl).
    walk: Math.max(moveSpeed, movement.walkSpeed),
    run,
    dash: run * (movement.dashSpeed / Math.max(0.1, movement.runSpeed)),
    glide: movement.glideSpeed,
    climb: movement.climbSpeed,
    swim: Math.max(moveSpeed * 0.6, movement.swimSpeed),
  };
}

/** Speeds times `factor` (a "slowed" cast winding up); 1 leaves them as they are. */
export function scaleSpeeds(speeds: SpeedProfile, factor: number): SpeedProfile {
  if (factor >= 1) return speeds;
  const share = Math.max(0, factor);
  return {
    walk: speeds.walk * share,
    run: speeds.run * share,
    dash: speeds.dash * share,
    glide: speeds.glide * share,
    climb: speeds.climb * share,
    swim: speeds.swim * share,
  };
}

export function newMoveState(now: number): MoveState {
  return {
    lastSeq: 0,
    lastAt: now,
    budget: 0,
    dashReadyAt: 0,
    dashUntil: 0,
    mode: MoveMode.Idle,
    supportY: Number.NaN,
    glideY: Number.NaN,
  };
}

/** Modes where the body rests on something (ground, a wall, water): they set the height a jump starts from. */
const SUPPORTED: ReadonlySet<number> = new Set([
  MoveMode.Idle,
  MoveMode.Walk,
  MoveMode.Run,
  MoveMode.Dash,
  MoveMode.Climb,
  MoveMode.Swim,
  MoveMode.Crouch,
]);
/** Slack (m) over a jump's height: slopes, steps and the capsule settling. */
const JUMP_SLACK = 0.35;
/** A glider may bob this much (m) above the lowest point of its flight. */
const GLIDE_SLACK = 0.3;

/**
 * Authoritative movement validation.
 *
 * The client simulates locally (prediction) and proposes positions. The server
 * keeps a distance budget that refills at the allowed speed of the claimed
 * mode, capped at `maxBurstSeconds` worth of travel. A proposal farther than
 * the budget is clamped along its direction and the client is corrected.
 * Dash is only honoured when the server-side dash cooldown is ready. Walls
 * (NavMesh grid), map bounds and the vertical speed are checked too, and so is
 * the height: airborne moves rise at most one jump (config.movement.jumpHeight)
 * above the last supported move, and a glider never climbs.
 * Everything else (damage, capture, loot) never trusts the client at all.
 */
export function validateMove(
  cfg: GameConfig,
  map: MapData,
  body: Body,
  st: MoveState,
  claim: MoveClaim,
  speeds: SpeedProfile,
  now: number,
  rooted: boolean,
  canSwim = false,
): MoveResult {
  if (!(claim.seq > st.lastSeq)) return { applied: false, corrected: false };
  if (![claim.x, claim.y, claim.z].every(Number.isFinite)) {
    st.lastSeq = claim.seq;
    return { applied: true, corrected: true, violation: { kind: "invalid", points: 5 } };
  }

  const movement = cfg.movement;
  const dt = Math.min(2, Math.max(0, (now - st.lastAt) / 1000));
  st.lastAt = now;
  st.lastSeq = claim.seq;

  let mode = claim.mode as MoveMode;
  if (mode === MoveMode.Dash) {
    if (now < st.dashUntil) {
      // dash in progress
    } else if (now >= st.dashReadyAt) {
      st.dashUntil = now + movement.dashDuration * 1000;
      st.dashReadyAt = now + (movement.dashDuration + movement.dashCooldown) * 1000;
    } else {
      mode = MoveMode.Run; // dash on cooldown: only run speed is allowed
    }
  }
  const wasGliding = st.mode === MoveMode.Glide;
  st.mode = mode;
  if (Number.isNaN(st.supportY)) st.supportY = body.y;

  const speed =
    mode === MoveMode.Dash
      ? speeds.dash
      : mode === MoveMode.Glide
        ? speeds.glide
        : mode === MoveMode.Climb
          ? speeds.climb
          : mode === MoveMode.Swim
            ? speeds.swim
            : mode === MoveMode.Walk || mode === MoveMode.Crouch
              ? speeds.walk
              : Math.max(speeds.run, speeds.walk); // Run, Air, Idle: run speed is the ceiling
  const allowed = speed * movement.speedTolerance;
  st.budget = Math.min(st.budget + allowed * dt, allowed * movement.maxBurstSeconds);

  body.yaw = claim.yaw;
  if (rooted) {
    st.budget = 0;
    const moved = Math.hypot(claim.x - body.x, claim.z - body.z) > 0.05;
    return { applied: true, corrected: moved };
  }

  let tx = claim.x;
  let tz = claim.z;
  const dx = tx - body.x;
  const dz = tz - body.z;
  const dist = Math.hypot(dx, dz);
  let corrected = false;
  let violation: MoveResult["violation"];

  if (dist > st.budget + 0.05) {
    const excess = dist - st.budget;
    const scale = st.budget / dist;
    tx = body.x + dx * scale;
    tz = body.z + dz * scale;
    corrected = true;
    const kind: ViolationKind = excess > allowed * 2 ? "teleport" : "speed";
    violation = {
      kind,
      points: Math.min(10, kind === "teleport" ? 4 + excess / allowed : (excess / Math.max(1, allowed)) * 2),
    };
  }
  const moved = Math.hypot(tx - body.x, tz - body.z);
  st.budget = Math.max(0, st.budget - moved);

  if (!map.inBounds(tx, tz)) {
    return { applied: true, corrected: true, violation: { kind: "bounds", points: 3 } };
  }
  if (map.walk && moved > 0.01) {
    // Heights count: a body above the top of a rock (jumping, gliding, standing on it) passes over it.
    const check = map.segmentCheck(body.x, body.z, body.y, tx, tz, claim.y, canSwim, {
      topTolerance: movement.wallTopTolerance,
      escapeDistance: movement.wallEscapeDistance,
    });
    if (!check.ok) {
      // Through blocked cells and out the other side: walking through a wall.
      if (check.crossed) return { applied: true, corrected: true, violation: violation ?? { kind: "wall", points: 2 } };
      // Ending against them: brushing an obstacle or the edge of the grid. The body stops at the last free spot
      // (its height still follows the rules below: a glider held at a wall keeps sinking) and is told so, without
      // penalty: a player held against a wall is not cheating.
      tx = check.lastX;
      tz = check.lastZ;
      corrected = true;
    }
  }

  let ty = claim.y;
  const maxDy = movement.maxVerticalSpeed * Math.max(dt, 0.05) + 0.5;
  if (Math.abs(ty - body.y) > maxDy) {
    ty = body.y + Math.sign(ty - body.y) * maxDy;
    corrected = true;
  }

  // Height: a jump only lifts the feet jumpHeight above where it started, a glider only sinks.
  if (mode === MoveMode.Glide) {
    if (!wasGliding || Number.isNaN(st.glideY)) st.glideY = Math.min(body.y, ty);
    const ceiling = st.glideY + GLIDE_SLACK;
    if (ty > ceiling) {
      ty = ceiling;
      corrected = true;
      violation ??= { kind: "fly", points: 2 };
    }
    st.glideY = Math.min(st.glideY, ty);
  } else {
    st.glideY = Number.NaN;
    if (mode === MoveMode.Air) {
      const ceiling = st.supportY + movement.jumpHeight * movement.speedTolerance + JUMP_SLACK;
      if (ty > ceiling) {
        ty = ceiling;
        corrected = true;
        violation ??= { kind: "fly", points: 2 };
      }
    }
  }
  ty = Math.min(map.def.maxY, Math.max(map.def.minY, ty));
  if (SUPPORTED.has(mode)) st.supportY = ty;

  body.x = tx;
  body.y = ty;
  body.z = tz;
  return { applied: true, corrected, violation };
}
