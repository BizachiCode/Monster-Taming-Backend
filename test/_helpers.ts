import assert from "node:assert/strict";
import { Client, type Room } from "@colyseus/sdk";
import { ColyseusTestServer } from "@colyseus/testing";
import { createServer } from "../src/app/server.js";
import { readFrame, EventType, type Baseline, type Pose } from "../src/domain/net/StreamProtocol.js";
import { C2S, S2C } from "../src/modules/world/protocol.js";
import { EntityFlags } from "../src/modules/world/schema/WorldState.js";

/**
 * Port of the test server: TEST_PORT, else 2568 (@colyseus/testing's default). Test runs side by side need their own
 * TEST_PORT and TEST_DB_NAME (a database of its own: each test file resets the schema).
 */
export const PORT = Number(process.env.TEST_PORT ?? 2568);
export const base = `http://localhost:${PORT}`;

/** Boots the game server on PORT for one test file (shut it down with `shutdown()` in `after`). */
export async function bootServer() {
  const server = createServer();
  await server.listen(PORT);
  return new ColyseusTestServer(server);
}

export async function post(path: string, body: unknown, token?: string) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function until(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timeout");
    await wait(20);
  }
}

export async function newPlayer(name: string, starter = 1) {
  const deviceId = `dev_${name}_${Math.random().toString(36).slice(2)}`.padEnd(40, "x");
  const auth = await post("/auth/guest", { deviceId });
  assert.equal(auth.status, 200, JSON.stringify(auth.body));
  const created = await post("/api/character", { name, characterIndex: 0, starterSpeciesId: starter }, auth.body.token);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const client = new Client(`ws://localhost:${PORT}`);
  client.http.authToken = auth.body.token;
  const room = (await client.joinOrCreate("world", { mapId: "world" })) as Room<any, any>;
  const inbox: Record<string, any[]> = {};
  const stream = decodeStream(room, inbox);
  room.onMessage("*", (type: string | number, msg: any) => {
    if (type === S2C.Stream) {
      try {
        stream.onFrame(msg);
      } catch (error) {
        // Lost track (should not happen): ask for everything again, like the game client.
        stream.stats.errors++;
        console.error("stream decode failed", error);
        room.send(C2S.StreamReady);
      }
      return;
    }
    if (type === S2C.NetDict) stream.setSkills(msg.skills);
    (inbox[String(type)] ??= []).push(msg);
  });
  room.send(C2S.StreamReady);
  await until(() => room.state?.entities !== undefined);
  return { auth: auth.body, room, inbox, profile: created.body, stream };
}

/**
 * Decodes the binary world stream like the game client does: poses by entity
 * id, owner acks, and the combat events put back in the inbox in their
 * readable forms (S2C.Hit → [target, amount, crit, hpAfter, src, absorbed]...).
 */
export function decodeStream(room: Room<any, any>, inbox: Record<string, any[]>) {
  const baselines = new Map<number, Baseline>();
  const poses = new Map<string, Pose & { action: unknown }>();
  const ack = { tamer: 0, pet: 0 };
  let skills: string[] = [];
  const idOf = (nid: number) => {
    if (!nid) return "";
    for (const [id, entity] of room.state?.entities?.entries?.() ?? []) if (entity.nid === nid) return id as string;
    return `#${nid}`;
  };
  const push = (type: string, value: unknown) => {
    (inbox[type] ??= []).push(value);
  };
  const stats = { frames: 0, bytes: 0, errors: 0, updates: 0 };
  return {
    poses,
    ack,
    stats,
    baselines,
    setSkills(list: string[]) {
      skills = list;
    },
    onFrame(bytes: Uint8Array) {
      stats.frames++;
      stats.bytes += bytes.length;
      const frame = readFrame(bytes, baselines);
      if (frame.ack) {
        ack.tamer = frame.ack.tamer;
        ack.pet = frame.ack.pet;
      }
      stats.updates += frame.entities.length;
      for (const update of frame.entities) {
        const id = idOf(update.nid);
        poses.set(id, { ...update.pose, action: update.action });
      }
      for (const event of frame.events) {
        switch (event.type) {
          case EventType.Hit:
            push(S2C.Hit, [
              idOf(event.target),
              event.amount,
              event.crit ? 1 : 0,
              event.hpAfter,
              idOf(event.src),
              event.absorbed,
              event.eff,
              event.hit,
              event.hits,
              event.dot,
            ]);
            break;
          case EventType.Healed:
            push(S2C.Healed, [idOf(event.target), event.amount, event.hpAfter, idOf(event.src)]);
            break;
          case EventType.Died:
            push(S2C.Died, [idOf(event.target), idOf(event.killer), event.downed ? 1 : 0]);
            break;
          case EventType.Status:
            push(S2C.Status, [idOf(event.target), idOf(event.src), event.status, event.on ? 1 : 0, event.stacks]);
            break;
          case EventType.Capture:
            push(S2C.CaptureFx, [idOf(event.target), event.success ? 1 : 0]);
            break;
          case EventType.Correction:
            push(S2C.Correction, [event.target, event.x, event.y, event.z]);
            break;
          case EventType.Cast:
            push(S2C.Cast, {
              src: idOf(event.src),
              skill: skills[event.skill] ?? event.skill,
              target: idOf(event.target),
              x: event.x / 100,
              z: event.z / 100,
              dx: event.dirX,
              dz: event.dirZ,
              speed: event.speed / 100,
              dist: event.dist / 100,
              delay: event.delay / 1000,
            });
            break;
        }
      }
    },
  };
}

/**
 * Leaves a wild pet down on the ground, capturable by `session` (as a defeat with a successful downed roll
 * does): the default capture rules only accept downed pets.
 */
export function knockDown(world: any, session: any, wild: any) {
  wild.hp = 0;
  wild.dead = true;
  world.effects.clear(wild);
  world.setFlag(wild.net, EntityFlags.Dead, true);
  world.wild.onDied(wild, session);
}
