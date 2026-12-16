/**
 * How a summoned pet follows its tamer (follow mode). Mirrors MonsterTaming.Rules.FollowRules (C#, offline
 * backend): any change here must be made there too.
 *
 * The pet keeps a slot beside and a little behind its tamer (out of the camera's line, which looks over the
 * tamer's back), matches the tamer's speed instead of sprinting and stopping, eases its speed and turns, and only
 * sets off again once it is clearly out of place (no stop-and-go at the edge of the follow distance).
 */
/** Tuning of the follow (config.pets.follow, edited in Unity's World Rules › Pets › Follow). */
export interface FollowConfig {
  /** Slot angles (degrees from the tamer's facing, + = right), tried in order. */
  slotAngles: number[];
  /** Extra speed (m/s) per metre the pet is away from its slot. */
  gain: number;
  /** Speed change (m/s²). */
  acceleration: number;
  /** Turning (degrees/s) while moving. */
  turnSpeed: number;
  /** How fast (degrees/s) the slot swings round when the tamer turns. */
  slotTurnSpeed: number;
  /** Sets off when this far (m) from the slot... */
  startGap: number;
  /** ...and settles within this distance (m) once the tamer stands still. */
  settleGap: number;
}

/** The defaults of config.pets.follow: back-right, back-left, behind. */
export const DEFAULT_FOLLOW: FollowConfig = {
  slotAngles: [130, -130, 180],
  gain: 2.5,
  acceleration: 18,
  turnSpeed: 540,
  slotTurnSpeed: 200,
  startGap: 1,
  settleGap: 0.3,
};

/** Follow state a summoned pet carries between ticks. */
export interface FollowState {
  speed: number;
  following: boolean;
  slotYaw: number;
  tamerX: number;
  tamerZ: number;
  tamerSpeed: number;
  init: boolean;
}

export function newFollowState(): FollowState {
  return { speed: 0, following: false, slotYaw: 0, tamerX: 0, tamerZ: 0, tamerSpeed: 0, init: false };
}

export interface FollowInput {
  petX: number;
  petZ: number;
  petYaw: number;
  tamerX: number;
  tamerZ: number;
  tamerYaw: number;
  followDistance: number;
  /** Fastest the pet may go (m/s, slows included). */
  maxSpeed: number;
  /** World Rules walk speed: above it (with a margin) the pet runs. */
  walkSpeed: number;
  dt: number;
  walkable: (x: number, z: number) => boolean;
  config: FollowConfig;
  /** Fighting nearby: once settled, face this point (the enemy) instead of where the tamer looks. */
  focus?: { x: number; z: number } | null;
}

export interface FollowStep {
  x: number;
  z: number;
  yaw: number;
  anim: "idle" | "walk" | "run";
  /** Position or facing changed. */
  moved: boolean;
}

/** Signed difference to - from in degrees, in [-180, 180). */
export function deltaAngle(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/** Turns `from` towards `to` by at most `maxDelta` degrees; the result is in [-180, 180). */
export function turnTowards(from: number, to: number, maxDelta: number): number {
  const delta = deltaAngle(from, to);
  const turned = Math.abs(delta) <= maxDelta ? from + delta : from + Math.sign(delta) * maxDelta;
  return deltaAngle(0, turned);
}

export function moveTowards(current: number, target: number, maxDelta: number): number {
  return Math.abs(target - current) <= maxDelta ? target : current + Math.sign(target - current) * maxDelta;
}

/** The first walkable follow slot around a tamer (null = none). */
export function followSlot(
  tamerX: number,
  tamerZ: number,
  yaw: number,
  distance: number,
  walkable: (x: number, z: number) => boolean,
  slotAngles: readonly number[] = DEFAULT_FOLLOW.slotAngles,
): { x: number; z: number } | null {
  for (const angle of slotAngles) {
    const rad = ((yaw + angle) * Math.PI) / 180;
    const x = tamerX + Math.sin(rad) * distance;
    const z = tamerZ + Math.cos(rad) * distance;
    if (walkable(x, z)) return { x, z };
  }
  return null;
}

/** One follow tick: where the pet goes, where it faces and which locomotion it shows. Updates `state`. */
export function followStep(state: FollowState, i: FollowInput): FollowStep {
  const cfg = i.config;
  const dt = Math.max(0, i.dt);
  if (!state.init) {
    state.init = true;
    state.tamerX = i.tamerX;
    state.tamerZ = i.tamerZ;
    state.tamerSpeed = 0;
    state.slotYaw = i.tamerYaw;
    state.speed = 0;
    state.following = false;
  }
  // The tamer's speed, smoothed (its moves arrive in bursts): the pet matches it.
  const raw = dt > 0 ? Math.min(20, Math.hypot(i.tamerX - state.tamerX, i.tamerZ - state.tamerZ) / dt) : 0;
  state.tamerX = i.tamerX;
  state.tamerZ = i.tamerZ;
  state.tamerSpeed += (raw - state.tamerSpeed) * Math.min(1, dt * 6);
  // The slot swings round with the tamer's facing, eased: a quick turn does not throw the pet across at once.
  state.slotYaw = turnTowards(state.slotYaw, i.tamerYaw, cfg.slotTurnSpeed * dt);

  let slot = followSlot(i.tamerX, i.tamerZ, state.slotYaw, i.followDistance, i.walkable, cfg.slotAngles);
  if (!slot) {
    // Nowhere fair beside the tamer (a narrow path, the tamer swimming): on the line to it, else stay put.
    const dx = i.petX - i.tamerX;
    const dz = i.petZ - i.tamerZ;
    const len = Math.hypot(dx, dz) || 1;
    const x = i.tamerX + (dx / len) * i.followDistance;
    const z = i.tamerZ + (dz / len) * i.followDistance;
    slot = i.walkable(x, z) ? { x, z } : { x: i.petX, z: i.petZ };
  }
  const sx = slot.x - i.petX;
  const sz = slot.z - i.petZ;
  const gap = Math.hypot(sx, sz);
  if (state.following) {
    if (gap < cfg.settleGap && state.tamerSpeed < 0.3) state.following = false;
  } else if (gap > cfg.startGap || (state.tamerSpeed > 0.5 && gap > cfg.settleGap)) {
    state.following = true;
  }
  const wanted = state.following ? Math.min(i.maxSpeed, state.tamerSpeed + gap * cfg.gain) : 0;
  state.speed = moveTowards(state.speed, wanted, cfg.acceleration * dt);

  let x = i.petX;
  let z = i.petZ;
  let yaw = i.petYaw;
  const step = Math.min(gap, state.speed * dt);
  if (step > 1e-4 && gap > 1e-4) {
    x += (sx / gap) * step;
    z += (sz / gap) * step;
    if (state.speed > 0.3) yaw = turnTowards(yaw, (Math.atan2(sx, sz) * 180) / Math.PI, cfg.turnSpeed * dt);
  } else if (!state.following) {
    // Settled: face the fight going on (focus), else the way the tamer looks.
    const focus = i.focus;
    const toFocus = focus ? Math.hypot(focus.x - i.petX, focus.z - i.petZ) : 0;
    const look =
      focus && toFocus > 0.05 ? (Math.atan2(focus.x - i.petX, focus.z - i.petZ) * 180) / Math.PI : i.tamerYaw;
    yaw = turnTowards(yaw, look, cfg.turnSpeed * (focus ? 1 : 0.4) * dt);
  }
  const anim = state.speed < 0.2 ? "idle" : state.speed > i.walkSpeed * 1.15 ? "run" : "walk";
  const turned = Math.abs(deltaAngle(i.petYaw, yaw)) > 1e-4;
  if (!turned) yaw = i.petYaw;
  return { x, z, yaw, anim, moved: turned || x !== i.petX || z !== i.petZ };
}
