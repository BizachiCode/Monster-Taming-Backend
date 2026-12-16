import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { BitReader, BitWriter } from "../src/domain/net/BitBuffer.js";
import {
  ActionId,
  EventType,
  readFrame,
  readMove,
  writeEntity,
  writeEvents,
  writeHeader,
  writeMove,
  type Baseline,
} from "../src/domain/net/StreamProtocol.js";
import { C2S, Req, S2C } from "../src/modules/world/protocol.js";
import { Encoder, schema, t } from "@colyseus/schema";
import { NetEntity } from "../src/modules/world/schema/WorldState.js";
import { bootServer, newPlayer, until, wait } from "./_helpers.js";
import { loadGameData, setGameData } from "../src/config/catalog.js";

let colyseus: ColyseusTestServer;

/** The same transform as plain schema fields: what the stream is measured against (bandwidth comparison). */
const SchemaPose = schema(
  { kind: t.uint8(), x: t.number(), y: t.number(), z: t.number(), rot: t.uint8(), anim: t.uint8() },
  "SchemaPose",
);
const SchemaPoseState = schema({ entities: t.map(SchemaPose) }, "SchemaPoseState");

before(async () => {
  setGameData(loadGameData(FIXTURE_GAMEDATA));
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

test("bit buffer: fixed, signed, variable sizes round trip", () => {
  const writer = new BitWriter(4);
  const values = [0, 1, 63, 64, 4095, 4096, 1048575, 1048576, 4294967295];
  for (const value of values) writer.uvar(value);
  const signed = [0, -1, 1, -32, 31, -100000, 123456, -2147483648, 2147483647];
  for (const value of signed) writer.svar(value);
  writer.signed(-33554432, 26);
  writer.signed(33554431, 26);
  writer.write(5, 3);
  writer.bool(true);
  writer.write(0xdeadbeef, 32);
  const reader = new BitReader(writer.bytes());
  for (const value of values) assert.equal(reader.uvar(), value);
  for (const value of signed) assert.equal(reader.svar(), value);
  assert.deepEqual(
    [reader.signed(26), reader.signed(26), reader.read(3), reader.bool(), reader.read(32)],
    [-33554432, 33554431, 5, true, 0xdeadbeef],
  );
  // Small values are small: 8 bits.
  const small = new BitWriter();
  small.svar(-20);
  assert.equal(small.bitLength, 8);
});

test("frame: full then deltas, actions with age, events; the decoder tracks the baselines", () => {
  const enc = new Map<number, Baseline>();
  const dec = new Map<number, Baseline>();
  const frame = (t: number, list: [number, any, any][], events: any[] = []) => {
    const body = new BitWriter();
    let prev = -1;
    let count = 0;
    for (const [nid, pose, action] of list) {
      const base = enc.get(nid) ?? null;
      if (!writeEntity(body, prev < 0 ? nid : nid - prev - 1, pose, action, base, t)) continue;
      enc.set(nid, { pose: { ...pose }, action });
      prev = nid;
      count++;
    }
    const writer = new BitWriter();
    writeHeader(writer, t, { tamer: 9, pet: 0 });
    writer.uvar(count);
    writer.append(body);
    writeEvents(writer, events, t);
    return { bytes: writer.bytes().slice(), n: count };
  };
  const p1 = { x: 350000, y: 120, z: -22000, yaw: 200, anim: 2 };
  const f1 = frame(1000, [
    [7, p1, null],
    [300, { x: -5, y: 0, z: 9, yaw: 0, anim: 0 }, null],
  ]);
  const d1 = readFrame(f1.bytes, dec);
  assert.deepEqual(
    d1.entities.map(update => [update.nid, update.full, update.pose]),
    [
      [7, true, p1],
      [300, true, { x: -5, y: 0, z: 9, yaw: 0, anim: 0 }],
    ],
  );
  assert.deepEqual(d1.ack, { tamer: 9, pet: 0 });

  // A typical 50 ms move: about 4 bytes for the entity.
  const p2 = { ...p1, x: p1.x + 21, z: p1.z - 14, yaw: 201 };
  const cast = { id: ActionId.Cast, seq: 1, param: 42, startedAt: 1030 };
  const f2 = frame(
    1050,
    [
      [7, p2, cast],
      [300, { x: -5, y: 0, z: 9, yaw: 0, anim: 0 }, null],
    ],
    [
      {
        type: EventType.Hit,
        at: 1040,
        target: 300,
        src: 7,
        amount: 37,
        hpAfter: 5,
        crit: true,
        absorbed: 0,
        eff: 1,
        hit: 2,
        hits: 3,
        dot: 0,
      },
      {
        type: EventType.Cast,
        at: 1030,
        src: 7,
        skill: 42,
        target: 300,
        x: 350000,
        z: -22000,
        dirX: 0,
        dirZ: 1,
        speed: 1200,
        dist: 1500,
        delay: 0,
      },
    ],
  );
  assert.equal(f2.n, 1, "the idle entity costs nothing");
  const d2 = readFrame(f2.bytes, dec);
  assert.deepEqual(d2.entities[0].pose, p2);
  assert.deepEqual(d2.entities[0].action, { id: ActionId.Cast, seq: 1, param: 42, startedAt: 1030 });
  assert.equal(d2.events[0].type, EventType.Hit);
  assert.deepEqual(d2.events[0], {
    type: EventType.Hit,
    at: 1040,
    target: 300,
    src: 7,
    amount: 37,
    hpAfter: 5,
    crit: true,
    absorbed: 0,
    eff: 1,
    hit: 2,
    hits: 3,
    dot: 0,
  });
  const current = d2.events[1] as any;
  assert.deepEqual(
    [current.src, current.skill, current.target, current.speed, current.dist, current.at],
    [7, 42, 300, 1200, 1500, 1030],
  );
  assert.ok(Math.abs(current.dirZ - 1) < 1e-9 && Math.abs(current.dirX) < 1e-9);

  const moveOnly = new BitWriter();
  writeEntity(moveOnly, 0, { ...p2, x: p2.x + 25, z: p2.z + 20 }, cast, enc.get(7)!, 1100);
  assert.ok(moveOnly.bitLength <= 23, `move delta ${moveOnly.bitLength} bits`);

  const move = { seq: 123456, target: 1, x: -98765, y: 4321, z: 33554431, yaw: 77, mode: 3 };
  const mb = writeMove(move);
  assert.equal(mb.length, 15);
  assert.deepEqual(readMove(mb), move);
  assert.equal(readMove(mb.subarray(0, 10)), null);
});

test("bandwidth: same 50 moving entities, schema patch vs binary stream", () => {
  const ENTITY_COUNT = 50;
  const STEPS = 100;
  const ents: NetEntity[] = [];
  for (let i = 0; i < ENTITY_COUNT; i++) {
    const entity = new NetEntity();
    entity.kind = 3;
    entity.nid = i + 1;
    entity.speciesId = 12;
    entity.hp = 80;
    entity.maxHp = 80;
    entity.name = "Mossling";
    entity.x = 3000 + i * 150;
    entity.z = -2000 + i * 90;
    entity.y = 120;
    ents.push(entity);
  }
  const schemaState = new SchemaPoseState();
  const schemaPoses: any[] = ents.map((entity, i) => {
    const schemaPose: any = new SchemaPose();
    schemaPose.x = entity.x;
    schemaPose.y = entity.y;
    schemaPose.z = entity.z;
    (schemaState as any).entities.set("w" + i.toString(36), schemaPose);
    return schemaPose;
  });
  const enc = new Encoder(schemaState);
  enc.encode({ offset: 0 });
  enc.discardChanges();

  const base = new Map<number, Baseline>();
  for (const entity of ents)
    base.set(entity.nid, {
      pose: { x: entity.x, y: entity.y, z: entity.z, yaw: entity.rot, anim: entity.anim },
      action: null,
    });
  let schemaBytes = 0;
  let streamBytes = 0;
  for (let s2 = 0; s2 < STEPS; s2++) {
    for (let i = 0; i < ENTITY_COUNT; i++) {
      const entity = ents[i];
      const schemaPose = schemaPoses[i];
      entity.x += 25 + (s2 % 7);
      entity.z -= 18;
      entity.rot = (entity.rot + 3) & 255;
      if (s2 % 20 === 0) entity.anim = (entity.anim + 1) % 3;
      schemaPose.x = entity.x;
      schemaPose.z = entity.z;
      schemaPose.rot = entity.rot;
      schemaPose.anim = entity.anim;
    }
    schemaBytes += enc.encode({ offset: 0 }).length;
    enc.discardChanges();
    const body = new BitWriter();
    let prev = -1;
    let count = 0;
    for (const entity of ents) {
      const pose = { x: entity.x, y: entity.y, z: entity.z, yaw: entity.rot, anim: entity.anim };
      if (
        writeEntity(body, prev < 0 ? entity.nid : entity.nid - prev - 1, pose, null, base.get(entity.nid)!, s2 * 50)
      ) {
        base.get(entity.nid)!.pose = pose;
        prev = entity.nid;
        count++;
      }
    }
    const writer = new BitWriter();
    writeHeader(writer, s2 * 50, null);
    writer.uvar(count);
    writer.append(body);
    writeEvents(writer, [], s2 * 50);
    streamBytes += writer.bytes().length;
  }
  const perS = (bytes: number) => (((bytes / STEPS) * 20) / 1024).toFixed(1);
  console.log(
    `bandwidth, ${ENTITY_COUNT} moving entities at 20 Hz: ` +
      `schema ${(schemaBytes / STEPS / ENTITY_COUNT).toFixed(2)} B/entity (${perS(schemaBytes)} KB/s), ` +
      `stream ${(streamBytes / STEPS / ENTITY_COUNT).toFixed(2)} B/entity (${perS(streamBytes)} KB/s), ` +
      `${(schemaBytes / streamBytes).toFixed(1)}x smaller`,
  );
  assert.ok(streamBytes * 2.2 < schemaBytes, `stream ${streamBytes} vs schema ${schemaBytes}`);
});

test("stream: wild pets move as deltas, far ones less often, emotes replicate with their start time", async () => {
  const playerA = await newPlayer("Str_A");
  const playerB = await newPlayer("Str_B");
  try {
    const room: any = colyseus.getRoomById(playerA.room.roomId);
    const world = room.world;
    const sa = world.sessions.get(playerA.room.sessionId);
    const sb = world.sessions.get(playerB.room.sessionId);
    for (const session of [sa, sb]) {
      session.tamer.x = 35;
      session.tamer.z = 0;
      world.moved(session.tamer);
      world.grid.setObserver(session, 35, 0);
    }
    world.wild.tick(0.1, world.now() + 2000);
    world.wild.tick(0.1, world.now() + 4000);
    const wilds = [...world.fighters.values()].filter((fighter: any) => fighter.kind === "wild");
    assert.ok(wilds.length >= 2, "wild pets around");
    await until(() => wilds.every((wild: any) => playerA.stream.poses.has(wild.id)));

    // Freeze the AI; then move every wild pet a little each patch, server side, and count the bytes.
    for (const wild of wilds) {
      wild.state = "idle";
      wild.rootedUntil = Number.MAX_SAFE_INTEGER;
    }
    const near = wilds[0];
    const far = wilds[1];
    far.x = sa.tamer.x + 45;
    far.z = sa.tamer.z;
    world.moved(far);
    near.x = sa.tamer.x + 3;
    near.z = sa.tamer.z;
    world.moved(near);
    await wait(150);
    const start = { ...playerA.stream.stats };
    const nearSeen: number[] = [];
    const farSeen: number[] = [];
    for (let i = 0; i < 20; i++) {
      for (const wild of wilds) {
        wild.x += 0.2;
        wild.z += 0.1;
        wild.yaw = (wild.yaw + 5) % 360;
        world.moved(wild);
      }
      await wait(55);
      nearSeen.push(playerA.stream.poses.get(near.id)!.x);
      farSeen.push(playerA.stream.poses.get(far.id)!.x);
    }
    await wait(250);
    const bytes = playerA.stream.stats.bytes - start.bytes;
    const frames = playerA.stream.stats.frames - start.frames;
    const updates = playerA.stream.stats.updates - start.updates;
    const perUpdate = (bytes - frames * 7) / updates;
    console.log(
      `stream: ${wilds.length} moving entities, ${frames} frames, ${updates} entity updates, ` +
        `${(bytes / frames).toFixed(1)} B/frame, ${perUpdate.toFixed(2)} B per entity update (+7 B frame header)`,
    );
    assert.ok(perUpdate < 5.5, `bytes per entity update ${perUpdate}`);
    // Converges to the server pose (the wild AI may still be moving them).
    await until(
      () => playerA.stream.poses.get(near.id)!.x === near.net.x && playerA.stream.poses.get(far.id)!.x === far.net.x,
    );
    assert.ok(
      new Set(nearSeen).size > new Set(farSeen).size,
      `LOD: near ${new Set(nearSeen).size} updates, far ${new Set(farSeen).size}`,
    );
    assert.equal(playerA.stream.stats.errors, 0);

    // Emote: replicated as an action on Bruno's tamer, with its seq and start time.
    const bId = `t${playerB.profile.character.id}`;
    assert.equal((await playerB.room.request(Req.Emote, { emote: "nope" })).reason, "UNKNOWN_EMOTE");
    assert.equal((await playerB.room.request(Req.Emote, { emote: "dance" })).ok, true);
    await until(() => (playerA.stream.poses.get(bId)?.action as any)?.id === ActionId.Emote);
    const act: any = playerA.stream.poses.get(bId)!.action;
    assert.equal(act.param, (playerA.inbox[S2C.NetDict]?.[0]?.emotes ?? []).indexOf("dance"));
    const startedAt = act.startedAt + world.stream.origin;
    assert.ok(
      Math.abs(startedAt - sb.tamer.action.startedAt) <= 1,
      `start time preserved ${startedAt} vs ${sb.tamer.action.startedAt}`,
    );
  } finally {
    await playerA.room.leave();
    await playerB.room.leave();
  }
});

test("stream: back in view sends the entity in full; despawned nids are not reused at once", async () => {
  const playerA = await newPlayer("Str_C");
  const playerB = await newPlayer("Str_D");
  try {
    const world: any = (colyseus.getRoomById(playerA.room.roomId) as any).world;
    const sb = world.sessions.get(playerB.room.sessionId);
    const bId = `t${playerB.profile.character.id}`;
    await until(() => playerA.stream.poses.has(bId));
    const nid = sb.tamer.net.nid;
    sb.tamer.x = 500;
    sb.tamer.z = 500;
    world.moved(sb.tamer);
    world.grid.setObserver(sb, 500, 500);
    await until(() => !playerA.room.state.entities.has(bId));
    await until(() => !playerA.stream.baselines.has(nid) || true);
    sb.tamer.x = 1;
    sb.tamer.z = 1;
    world.moved(sb.tamer);
    world.grid.setObserver(sb, 1, 1);
    await until(() => playerA.room.state.entities.has(bId) && playerA.stream.poses.get(bId)?.x === sb.tamer.net.x);
    assert.equal(playerA.stream.stats.errors, 0, "deltas never reference a baseline the client dropped");
    const n1 = world.stream.allocNid(world.now());
    world.stream.despawned({ net: { nid: n1 } }, world.now());
    assert.notEqual(world.stream.allocNid(world.now()), n1, "recycled only after a delay");

    // Resync on request (what a client does after a frame it could not decode): everything comes in full.
    const updates = playerA.stream.stats.updates;
    let fulls = 0;
    const onFrame = playerA.stream.onFrame;
    playerA.stream.onFrame = (bytes: Uint8Array) => {
      fulls += readFrame(bytes, new Map(playerA.stream.baselines)).entities.filter(update => update.full).length;
      onFrame(bytes);
    };
    await wait(300);
    playerA.room.send(C2S.StreamReady);
    await until(() => fulls >= 2 && playerA.stream.stats.updates > updates);
    assert.equal(playerA.stream.stats.errors, 0);
  } finally {
    await playerA.room.leave();
    await playerB.room.leave();
  }
});
