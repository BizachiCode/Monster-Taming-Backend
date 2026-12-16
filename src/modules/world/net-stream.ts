import { BitWriter } from "../../domain/net/BitBuffer.js";
import {
  writeEntity,
  writeEvents,
  writeHeader,
  type Action,
  type Baseline,
  type Pose,
  type StreamEvent,
} from "../../domain/net/StreamProtocol.js";
import type { GameConfig } from "../../domain/catalog/types.js";
import type { Body, PlayerSession } from "./runtime.js";

/** A freed nid is reused only after this long (late frames can never hit a new entity). */
const NID_REUSE_MS = 30_000;
/** Frames go out at least this often even when nothing moved (keeps the client clock in sync). */
const HEARTBEAT_MS = 500;
/** Actions older than this (the 12-bit age field) are not sent to newcomers. */
const ACTION_MAX_AGE_MS = 4000;
/** The owner's own tamer is predicted locally: refresh its replicated copy rarely. */
const OWN_TAMER_EVERY = 10;

interface ClientStream {
  visible: Set<Body>;
  base: Map<number, Baseline>;
  events: StreamEvent[];
  lastSentAt: number;
  ackTamer: number;
  ackPet: number;
  sent: number;
  /** Streaming starts when the client says it listens (no frame is lost before its handler exists). */
  ready: boolean;
  lastResyncAt: number;
}

/**
 * Builds the per-client binary stream (see net/StreamProtocol.ts): for each
 * client, every visible entity whose quantized pose / action changed since
 * what THAT client last received, as bit-packed deltas, plus the combat events
 * of its area, in one frame per patch. Far entities update less often (LOD).
 */
export class NetStream {
  private readonly clients = new Map<PlayerSession, ClientStream>();
  private readonly freeNids: { nid: number; at: number }[] = [];
  private nextNid = 1;
  private frameNo = 0;
  private readonly body = new BitWriter(4096);
  private readonly out = new BitWriter(4096);
  /** Bytes sent since the room started (stats, tests). */
  bytesSent = 0;
  framesSent = 0;

  /**
   * @param origin world time (ms) of the stream's zero: frames carry `now - origin`
   *   in 32 bits (49 days), whatever the clock's epoch.
   */
  constructor(
    private readonly cfg: () => GameConfig,
    readonly origin: number,
  ) {}

  allocNid(now: number) {
    const free = this.freeNids[0];
    if (free && now - free.at >= NID_REUSE_MS) {
      this.freeNids.shift();
      return free.nid;
    }
    if (this.nextNid <= 0xffff) return this.nextNid++;
    // 65535 live entities in one channel cannot happen; reuse the oldest anyway.
    return this.freeNids.shift()?.nid ?? 1;
  }

  /** The entity is gone: forget it for every client, recycle its nid later. */
  despawned(body: Body, now: number) {
    for (const stream of this.clients.values()) {
      stream.visible.delete(body);
      stream.base.delete(body.net.nid);
    }
    if (body.net.nid) this.freeNids.push({ nid: body.net.nid, at: now });
  }

  join(session: PlayerSession) {
    this.clients.set(session, {
      visible: new Set(),
      base: new Map(),
      events: [],
      lastSentAt: -Infinity,
      ackTamer: -1,
      ackPet: -1,
      sent: 0,
      ready: false,
      lastResyncAt: -Infinity,
    });
  }

  leave(session: PlayerSession) {
    this.clients.delete(session);
  }

  /** After a reconnection: the client may have missed frames, send everything in full again. */
  resync(session: PlayerSession) {
    const stream = this.clients.get(session);
    if (!stream) return;
    stream.base.clear();
    stream.ackTamer = stream.ackPet = -1;
  }

  /**
   * The client is listening (first call) or lost track (a frame it could not
   * decode): everything is sent in full on the next patch. At most 4 per second.
   */
  ready(session: PlayerSession, now: number) {
    const stream = this.clients.get(session);
    if (!stream || now - stream.lastResyncAt < 250) return false;
    stream.lastResyncAt = now;
    stream.ready = true;
    this.resync(session);
    return true;
  }

  /** Stats of one client (tests, debugging). */
  clientStats(session: PlayerSession) {
    const stream = this.clients.get(session);
    return stream
      ? {
          visible: stream.visible.size,
          known: stream.base.size,
          pendingEvents: stream.events.length,
          framesSent: stream.sent,
        }
      : null;
  }

  see(session: PlayerSession, body: Body) {
    this.clients.get(session)?.visible.add(body);
  }

  /** Out of view: the next time it comes back it is sent in full. */
  unsee(session: PlayerSession, body: Body) {
    const stream = this.clients.get(session);
    if (!stream) return;
    stream.visible.delete(body);
    stream.base.delete(body.net.nid);
  }

  event(session: PlayerSession, event: StreamEvent) {
    const stream = this.clients.get(session);
    if (stream?.ready) stream.events.push(event);
  }

  /** Writes and sends every client's frame (call right before the schema patch). */
  flush(now: number, send: (session: PlayerSession, bytes: Uint8Array) => void) {
    this.frameNo++;
    const aoi = this.cfg().aoi;
    const near2 = aoi.lodNear * aoi.lodNear;
    const far2 = aoi.lodFar * aoi.lodFar;
    for (const [session, stream] of this.clients) {
      if (!stream.ready) continue;
      const sorted = [...stream.visible].sort((x, y) => x.net.nid - y.net.nid);
      const bw = this.body.reset();
      let count = 0;
      let prev = -1;
      for (const body of sorted) {
        const nid = body.net.nid;
        if (!nid) continue;
        const base = stream.base.get(nid) ?? null;
        if (base) {
          // Level of detail: skip this patch for far entities (spread by nid).
          let every = 1;
          if (body === session.tamer) every = OWN_TAMER_EVERY;
          else {
            const dx = body.x - session.tamer.x;
            const dz = body.z - session.tamer.z;
            const d2 = dx * dx + dz * dz;
            every = d2 <= near2 ? 1 : d2 <= far2 ? aoi.lodMidEvery : aoi.lodFarEvery;
          }
          if (every > 1 && (this.frameNo + nid) % every !== 0) continue;
        }
        const pose = poseOf(body);
        const action = body.action ?? null;
        // Seen for the first time: an action older than the age field can tell is over, leave it out.
        const sent = !base && action && now - action.startedAt > ACTION_MAX_AGE_MS ? null : action;
        if (!writeEntity(bw, prev < 0 ? nid : nid - prev - 1, pose, sent, base, now)) continue;
        prev = nid;
        count++;
        if (base) {
          base.pose = pose;
          base.action = action ? { ...action } : null;
        } else stream.base.set(nid, { pose, action: action ? { ...action } : null });
      }
      const ackT = session.tamerMove.lastSeq;
      const ackP = session.petMove.lastSeq;
      const ackChanged = ackT !== stream.ackTamer || ackP !== stream.ackPet;
      if (!count && !stream.events.length && !ackChanged && now - stream.lastSentAt < HEARTBEAT_MS) continue;

      const writer = this.out.reset();
      writeHeader(writer, now - this.origin, ackChanged ? { tamer: ackT, pet: ackP } : null);
      writer.uvar(count);
      writer.append(bw);
      writeEvents(writer, stream.events, now);
      stream.events.length = 0;
      stream.ackTamer = ackT;
      stream.ackPet = ackP;
      stream.lastSentAt = now;
      const bytes = writer.bytes().slice();
      this.bytesSent += bytes.length;
      this.framesSent++;
      stream.sent++;
      send(session, bytes);
    }
  }
}

/** Quantized pose as replicated (cm, yaw byte, MoveMode). */
export const poseOf = (body: Body): Pose => ({
  x: body.net.x,
  y: body.net.y,
  z: body.net.z,
  yaw: body.net.rot,
  anim: body.net.anim,
});

export type { Action };
