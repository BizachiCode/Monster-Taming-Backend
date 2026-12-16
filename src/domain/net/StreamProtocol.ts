import { BitReader, BitWriter } from "./BitBuffer.js";

/**
 * Binary world stream: positions, rotation, animation state, actions and combat
 * events, sent as ONE bit-packed frame per client per patch (S2C bytes message
 * STREAM_MESSAGE, right after the schema patch of the same tick).
 *
 * Slow, reliable state (name, species, level, hp, flags, status) stays in the
 * Colyseus schema; this stream carries what changes every tick. Entities are
 * referred to by their 16-bit `nid` (NetEntity.nid in the schema).
 *
 * Mirrored by Core/Backend/Net/StreamProtocol.cs. Any change here must be made
 * there too; test/netcodec.fixture.json (npm run parity) checks both sides.
 *
 * Frame:
 *   u8   version
 *   u32  serverTime (ms since the stream started; ages below are relative to it)
 *   1    hasAck → u16 tamerAck, u16 petAck (last accepted move seq, owner only)
 *   uvar entity count, then per entity (ascending nid):
 *     nid gap (first: nid, then nid - previous - 1): 1 bit "gap is 0", else 0 + uvar gap
 *     1    full (absolute values: first time this client sees it)
 *     full:  s26 x cm, s20 y cm, s26 z cm, u8 yaw, u4 anim, 1 hasAction [action]
 *     delta: 1 xz, 1 y, 1 yaw, 1 anim, 1 action; then svar dx, svar dz | svar dy | u8 | u4 | [action]
 *     action: u4 id, u4 seq, u12 param, u12 age ms (since it started, before serverTime)
 *   uvar event count, then per event: u4 type, u8 age ms, payload (see EventType)
 *     Hit: u16 target, u16 src, uvar amount, uvar hpAfter, 1 crit, uvar absorbed, u2 effectiveness,
 *          uvar hit index, uvar hit count, uvar dot (0 = a skill, n = tick of the status with bit n - 1)
 *     Healed: u16 target, u16 src, uvar amount, uvar hpAfter
 *     Died: u16 target, u16 killer, 1 downed
 *     Capture: u16 target, 1 success
 *     Cast: u16 src, u12 skill, u16 target, s26 x, s26 z, u10 direction, uvar speed, uvar dist, uvar delay
 *     Correction: u1 target, u16 seq (last accepted move), s26 x, s20 y, s26 z (cm)
 *     Status: u16 target, u16 src, uvar status (bit index), 1 on (applied / removed), uvar stacks
 */
export const STREAM_VERSION = 3;
/** Bytes message type of the stream (S2C) and of binary moves (C2S). */
export const STREAM_MESSAGE = 20;
export const MOVE_MESSAGE = 21;
/**
 * C2S, no payload: "I listen to the stream" (sent once the handler is set), and
 * again whenever a frame could not be decoded. The next frame resends everything.
 */
export const STREAM_READY_MESSAGE = 22;

export const ActionId = { None: 0, Cast: 1, Emote: 2, Throw: 3 } as const;
/** Ids from here up (to 15) are the game's own actions: config.actions[id - CUSTOM_ACTION_BASE]. */
export const CUSTOM_ACTION_BASE = 4;
export const MAX_CUSTOM_ACTIONS = 16 - CUSTOM_ACTION_BASE;

export const EventType = { Hit: 1, Healed: 2, Died: 3, Capture: 4, Cast: 5, Correction: 6, Status: 7 } as const;

export interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  anim: number;
}
export interface Action {
  id: number;
  seq: number;
  param: number;
  startedAt: number;
}

export type StreamEvent =
  | {
      type: 1;
      at: number;
      target: number;
      src: number;
      amount: number;
      hpAfter: number;
      crit: boolean;
      absorbed: number;
      /** 0 neutral, 1 strong (super effective), 2 weak (not very effective). */
      eff: number;
      /** Multi-hit skills: which hit this is (0-based) out of `hits`. */
      hit: number;
      hits: number;
      /** 0 = a skill hit; n = a damage-over-time tick of the status whose bit index is n - 1. */
      dot: number;
    }
  | { type: 2; at: number; target: number; src: number; amount: number; hpAfter: number }
  | { type: 3; at: number; target: number; killer: number; downed: boolean }
  | { type: 4; at: number; target: number; success: boolean }
  | {
      type: 5;
      at: number;
      src: number;
      skill: number;
      target: number;
      x: number;
      z: number;
      dirX: number;
      dirZ: number;
      speed: number;
      dist: number;
      delay: number;
    }
  | { type: 6; at: number; target: number; seq: number; x: number; y: number; z: number }
  | { type: 7; at: number; target: number; src: number; status: number; on: boolean; stacks: number };

export interface EntityUpdate {
  nid: number;
  full: boolean;
  /** Values after this update (absolute, in cm / yaw byte). */
  pose: Pose;
  /** True when the action changed in this update (full: when there is one). */
  actionChanged: boolean;
  /** The entity's current action (null = none). */
  action: Action | null;
}

export interface Frame {
  serverTime: number;
  ack: { tamer: number; pet: number } | null;
  entities: EntityUpdate[];
  events: StreamEvent[];
}

const AGE_MAX = 4095;
/** Direction of a cast, as an angle in 1024 steps. */
const DIR_STEPS = 1024;

const sameAction = (action: Action | null, other: Action | null) =>
  action === other ||
  (!!action && !!other && action.id === other.id && action.seq === other.seq && action.param === other.param);

function writeAction(writer: BitWriter, action: Action, serverTime: number) {
  writer.write(action.id, 4);
  writer.write(action.seq & 15, 4);
  writer.write(action.param, 12);
  writer.write(Math.max(0, Math.min(AGE_MAX, Math.round(serverTime - action.startedAt))), 12);
}

function readAction(reader: BitReader, serverTime: number): Action {
  const id = reader.read(4);
  const seq = reader.read(4);
  const param = reader.read(12);
  const age = reader.read(12);
  return { id, seq, param, startedAt: serverTime - age };
}

/** Entities are written in nid order and nids are allocated in sequence: a gap of 0 costs 1 bit. */
function writeGap(writer: BitWriter, gap: number) {
  writer.bool(gap === 0);
  if (gap !== 0) writer.uvar(gap);
}

/** Per client: what it last received of each entity (deltas are against this). */
export interface Baseline {
  pose: Pose;
  action: Action | null;
}

/**
 * Writes one entity against `base` (null = full). Returns false (and writes
 * nothing) when nothing changed.
 */
export function writeEntity(
  writer: BitWriter,
  nidGap: number,
  pose: Pose,
  action: Action | null,
  base: Baseline | null,
  serverTime: number,
): boolean {
  if (!base) {
    writeGap(writer, nidGap);
    writer.bool(true);
    writer.signed(pose.x, 26);
    writer.signed(pose.y, 20);
    writer.signed(pose.z, 26);
    writer.write(pose.yaw, 8);
    writer.write(pose.anim, 4);
    writer.bool(!!action && action.id !== ActionId.None);
    if (action && action.id !== ActionId.None) writeAction(writer, action, serverTime);
    return true;
  }
  const previous = base.pose;
  const xz = pose.x !== previous.x || pose.z !== previous.z;
  const y = pose.y !== previous.y;
  const yaw = pose.yaw !== previous.yaw;
  const anim = pose.anim !== previous.anim;
  const act = !sameAction(action, base.action);
  if (!xz && !y && !yaw && !anim && !act) return false;
  writeGap(writer, nidGap);
  writer.bool(false);
  writer.bool(xz);
  writer.bool(y);
  writer.bool(yaw);
  writer.bool(anim);
  writer.bool(act);
  if (xz) {
    writer.svar(pose.x - previous.x);
    writer.svar(pose.z - previous.z);
  }
  if (y) writer.svar(pose.y - previous.y);
  if (yaw) writer.write(pose.yaw, 8);
  if (anim) writer.write(pose.anim, 4);
  if (act) writeAction(writer, action ?? { id: ActionId.None, seq: 0, param: 0, startedAt: serverTime }, serverTime);
  return true;
}

function writeEvent(writer: BitWriter, event: StreamEvent, serverTime: number) {
  writer.write(event.type, 4);
  writer.write(Math.max(0, Math.min(255, Math.round(serverTime - event.at))), 8);
  switch (event.type) {
    case EventType.Hit:
      writer.write(event.target, 16);
      writer.write(event.src, 16);
      writer.uvar(event.amount);
      writer.uvar(event.hpAfter);
      writer.bool(event.crit);
      writer.uvar(event.absorbed);
      writer.write(event.eff & 3, 2);
      writer.uvar(event.hit);
      writer.uvar(event.hits);
      writer.uvar(event.dot);
      break;
    case EventType.Healed:
      writer.write(event.target, 16);
      writer.write(event.src, 16);
      writer.uvar(event.amount);
      writer.uvar(event.hpAfter);
      break;
    case EventType.Died:
      writer.write(event.target, 16);
      writer.write(event.killer, 16);
      writer.bool(event.downed);
      break;
    case EventType.Capture:
      writer.write(event.target, 16);
      writer.bool(event.success);
      break;
    case EventType.Cast: {
      writer.write(event.src, 16);
      writer.write(event.skill, 12);
      writer.write(event.target, 16);
      writer.signed(event.x, 26);
      writer.signed(event.z, 26);
      const angle = Math.atan2(event.dirX, event.dirZ);
      writer.write(((Math.round((angle / (2 * Math.PI)) * DIR_STEPS) % DIR_STEPS) + DIR_STEPS) % DIR_STEPS, 10);
      writer.uvar(event.speed);
      writer.uvar(event.dist);
      writer.uvar(event.delay);
      break;
    }
    case EventType.Correction:
      writer.write(event.target, 1);
      writer.write(event.seq & 0xffff, 16);
      writer.signed(event.x, 26);
      writer.signed(event.y, 20);
      writer.signed(event.z, 26);
      break;
    case EventType.Status:
      writer.write(event.target, 16);
      writer.write(event.src, 16);
      writer.uvar(event.status);
      writer.bool(event.on);
      writer.uvar(event.stacks);
      break;
  }
}

function readEvent(reader: BitReader, serverTime: number): StreamEvent {
  const type = reader.read(4);
  const at = serverTime - reader.read(8);
  switch (type) {
    case EventType.Hit: {
      const target = reader.read(16);
      const src = reader.read(16);
      const amount = reader.uvar();
      const hpAfter = reader.uvar();
      const crit = reader.bool();
      const absorbed = reader.uvar();
      const eff = reader.read(2);
      const hit = reader.uvar();
      const hits = reader.uvar();
      const dot = reader.uvar();
      return { type, at, target, src, amount, hpAfter, crit, absorbed, eff, hit, hits, dot };
    }
    case EventType.Healed: {
      const target = reader.read(16);
      const src = reader.read(16);
      const amount = reader.uvar();
      const hpAfter = reader.uvar();
      return { type, at, target, src, amount, hpAfter };
    }
    case EventType.Died:
      return { type, at, target: reader.read(16), killer: reader.read(16), downed: reader.bool() };
    case EventType.Capture:
      return { type, at, target: reader.read(16), success: reader.bool() };
    case EventType.Cast: {
      const src = reader.read(16);
      const skill = reader.read(12);
      const target = reader.read(16);
      const x = reader.signed(26);
      const z = reader.signed(26);
      const angle = (reader.read(10) / DIR_STEPS) * 2 * Math.PI;
      const speed = reader.uvar();
      const dist = reader.uvar();
      const delay = reader.uvar();
      return { type, at, src, skill, target, x, z, dirX: Math.sin(angle), dirZ: Math.cos(angle), speed, dist, delay };
    }
    case EventType.Correction: {
      const target = reader.read(1);
      const seq = reader.read(16);
      const x = reader.signed(26);
      const y = reader.signed(20);
      const z = reader.signed(26);
      return { type, at, target, seq, x, y, z };
    }
    case EventType.Status: {
      const target = reader.read(16);
      const src = reader.read(16);
      const status = reader.uvar();
      const on = reader.bool();
      const stacks = reader.uvar();
      return { type, at, target, src, status, on, stacks };
    }
    default:
      throw new RangeError(`unknown event ${type}`);
  }
}

export function writeHeader(writer: BitWriter, serverTime: number, ack: { tamer: number; pet: number } | null) {
  writer.write(STREAM_VERSION, 8);
  writer.write(serverTime >>> 0, 32);
  writer.bool(!!ack);
  if (ack) {
    writer.write(ack.tamer & 0xffff, 16);
    writer.write(ack.pet & 0xffff, 16);
  }
}

export function writeEvents(writer: BitWriter, events: StreamEvent[], serverTime: number) {
  writer.uvar(events.length);
  for (const event of events) writeEvent(writer, event, serverTime);
}

/** Decodes a frame. `baselines` (per nid) is updated in place, like the C# client does. */
export function readFrame(bytes: Uint8Array, baselines: Map<number, Baseline>): Frame {
  const reader = new BitReader(bytes);
  const version = reader.read(8);
  if (version !== STREAM_VERSION) throw new RangeError(`stream version ${version}`);
  const serverTime = reader.read(32);
  const ack = reader.bool() ? { tamer: reader.read(16), pet: reader.read(16) } : null;
  const entities: EntityUpdate[] = [];
  let nid = 0;
  const count = reader.uvar();
  for (let i = 0; i < count; i++) {
    const gap = reader.bool() ? 0 : reader.uvar();
    nid = i === 0 ? gap : nid + gap + 1;
    if (reader.bool()) {
      const pose = {
        x: reader.signed(26),
        y: reader.signed(20),
        z: reader.signed(26),
        yaw: reader.read(8),
        anim: reader.read(4),
      };
      const action = reader.bool() ? readAction(reader, serverTime) : null;
      baselines.set(nid, { pose, action });
      entities.push({ nid, full: true, pose: { ...pose }, actionChanged: !!action, action });
      continue;
    }
    const base = baselines.get(nid);
    if (!base) throw new RangeError(`delta for unknown nid ${nid}`);
    const xz = reader.bool();
    const y = reader.bool();
    const yaw = reader.bool();
    const anim = reader.bool();
    const act = reader.bool();
    const pose = base.pose;
    if (xz) {
      pose.x += reader.svar();
      pose.z += reader.svar();
    }
    if (y) pose.y += reader.svar();
    if (yaw) pose.yaw = reader.read(8);
    if (anim) pose.anim = reader.read(4);
    if (act) {
      const action = readAction(reader, serverTime);
      base.action = action.id === ActionId.None ? null : action;
    }
    entities.push({ nid, full: false, pose: { ...pose }, actionChanged: act, action: base.action });
  }
  const events: StreamEvent[] = [];
  const eventCount = reader.uvar();
  for (let i = 0; i < eventCount; i++) events.push(readEvent(reader, serverTime));
  return { serverTime, ack, entities, events };
}

/* --------------------------------- moves --------------------------------- */

/**
 * C2S binary move (MOVE_MESSAGE): u32 seq, u1 target, s26 x, s20 y, s26 z cm,
 * u8 yaw, u4 mode = 15 bytes (the msgpack array costs ~22).
 */
export interface MoveInput {
  seq: number;
  target: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  mode: number;
}

export function writeMove(move: MoveInput) {
  const writer = new BitWriter(16);
  writer.write(move.seq >>> 0, 32);
  writer.write(move.target & 1, 1);
  writer.signed(move.x, 26);
  writer.signed(move.y, 20);
  writer.signed(move.z, 26);
  writer.write(move.yaw & 255, 8);
  writer.write(move.mode & 15, 4);
  return writer.bytes().slice();
}

export function readMove(bytes: Uint8Array): MoveInput | null {
  if (bytes.length !== 15) return null;
  const reader = new BitReader(bytes);
  return {
    seq: reader.read(32),
    target: reader.read(1),
    x: reader.signed(26),
    y: reader.signed(20),
    z: reader.signed(26),
    yaw: reader.read(8),
    mode: reader.read(4),
  };
}
