import { writeMove } from "../src/domain/net/StreamProtocol.js";
import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { Client } from "@colyseus/sdk";
import { bootServer, PORT, newPlayer, until, wait, post } from "./_helpers.js";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { C2S, MoveMode, Req, S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { EntityKind } from "../src/modules/world/schema/WorldState.js";
import { PlayerRepository } from "../src/modules/player/player.repository.js";
import { loadGameData, setGameData } from "../src/config/catalog.js";

let colyseus: ColyseusTestServer;

before(async () => {
  setGameData(loadGameData(FIXTURE_GAMEDATA));
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

test("auth: register, login, refresh rotation, bad password", async () => {
  const reg = await post("/auth/register", { email: "ash@example.com", password: "pikachu123" });
  assert.equal(reg.status, 200);
  assert.equal((await post("/auth/register", { email: "ash@example.com", password: "pikachu123" })).status, 409);
  assert.equal((await post("/auth/login", { email: "ash@example.com", password: "wrongpass1" })).status, 401);
  const login = await post("/auth/login", { email: "ash@example.com", password: "pikachu123" });
  assert.equal(login.status, 200);
  const r1 = await post("/auth/refresh", { refreshToken: login.body.refreshToken });
  assert.equal(r1.status, 200);
  // a refresh token is single use
  assert.equal((await post("/auth/refresh", { refreshToken: login.body.refreshToken })).status, 401);
});

test("world: join, AOI, owner-only fields, movement validation", async () => {
  const playerA = await newPlayer("Alice");
  const playerB = await newPlayer("Bruno");
  const room = colyseus.getRoomById<WorldRoom>(playerA.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;

  // Both spawn at the same point: each sees the other tamer. (Not a count: the
  // nearby spawn spot may already have put wild pets in view.)
  const aId = `t${playerA.profile.character.id}`;
  const bId = `t${playerB.profile.character.id}`;
  await until(() => playerA.room.state.entities.has(bId) && playerB.room.state.entities.has(aId));
  const bSeenByA = playerA.room.state.entities.get(bId);
  assert.equal(bSeenByA.kind, EntityKind.Tamer);
  assert.equal(bSeenByA.name, "Bruno");
  // Owner-only data: Alice receives her own move ack in her stream header, never Bruno's.
  playerA.room.send(C2S.Move, [1, 0, 50, 0, 0, 64, MoveMode.Walk]);
  await until(() => playerA.stream.ack.tamer === 1);
  playerB.room.sendBytes(
    C2S.MoveBytes,
    writeMove({ seq: 7, target: 0, x: -50, y: 0, z: 0, yaw: 64, mode: MoveMode.Walk }),
  );
  await until(() => playerB.stream.ack.tamer === 7);
  await wait(150);
  assert.equal(playerA.stream.ack.tamer, 1, "acks are per client");
  // Bruno's binary move reached Alice as a pose in her stream (what the server accepted).
  const bNet = world.sessions.get(playerB.room.sessionId).tamer.net;
  await until(() => playerA.stream.poses.get(bId)?.x === bNet.x && playerA.stream.poses.get(bId)?.z === bNet.z);
  assert.equal(playerA.stream.poses.get(bId)!.anim, MoveMode.Walk);

  // Teleport attempt is corrected.
  playerA.room.send(C2S.Move, [2, 0, 300_00, 0, 0, 64, MoveMode.Run]);
  await until(() => (playerA.inbox[S2C.Correction]?.length ?? 0) > 0);
  const tamer = world.sessions.get(playerA.room.sessionId).tamer;
  assert.ok(tamer.x < 5, `tamer.x=${tamer.x}`);

  // AOI: put Bruno far away (server side) → Alice stops seeing him.
  const bs = world.sessions.get(playerB.room.sessionId);
  bs.tamer.x = 400;
  bs.tamer.z = 400;
  world.moved(bs.tamer);
  world.grid.setObserver(bs, 400, 400);
  await until(() => !playerA.room.state.entities.has(bId));
  assert.ok(playerB.room.state.entities.has(bId), "own entity stays visible");

  await playerA.room.leave();
  await playerB.room.leave();
});

test("world: summon, kill wild, exp, capture, persistence", async () => {
  const player = await newPlayer("Carla", 1);
  const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;
  const session = world.sessions.get(player.room.sessionId);

  // Walk (server side) to the meadow spawn spot, outside the safe zone.
  session.tamer.x = 35;
  session.tamer.z = 0;
  world.moved(session.tamer);
  world.grid.setObserver(session, 35, 0);

  const petUid = player.profile.party[0].uid;
  const summon = await player.room.request(Req.Summon, { petUid });
  assert.equal(summon.ok, true, JSON.stringify(summon));
  const petId = summon.entityId;
  await until(() => player.room.state.entities.has(petId));
  assert.equal(player.room.state.entities.get(petId).kind, EntityKind.Pet);

  // Activate spawns.
  world.wild.tick(0.1, world.now() + 2000);
  world.wild.tick(0.1, world.now() + 4000);
  const wilds = [...world.fighters.values()].filter((fighter: any) => fighter.kind === "wild");
  assert.ok(wilds.length > 0, "spot spawned wild pets");
  await until(() => [...player.room.state.entities.values()].some((entity: any) => entity.kind === EntityKind.Wild));

  // Kill one with an instant skill (tackle) from point blank.
  const target: any = wilds[0];
  const pet = session.pet;
  pet.x = target.x - 1;
  pet.z = target.z;
  world.moved(pet);
  target.hp = 1;
  const cast = await player.room.request(Req.Cast, { skillId: "tackle", targetId: target.id });
  assert.equal(cast.ok, true, JSON.stringify(cast));
  await until(() => (player.inbox[S2C.Exp]?.length ?? 0) > 0);
  // Combat events ride the stream frame of the next patch.
  await until(() => (player.inbox[S2C.Died] ?? []).some((msg: any) => msg[0] === target.id));

  // Cooldown is enforced by the server.
  const again = await player.room.request(Req.Cast, { skillId: "tackle", targetId: target.id });
  assert.equal(again.ok, false);
  // Ember unlocks at level 3: Flarepup starts at 5, so it is castable; a skill of another species is not.
  const foreign = await player.room.request(Req.Cast, { skillId: "bubble", dx: 1, dz: 0 });
  assert.equal(foreign.reason, "SKILL_LOCKED");

  // Capture another one, alive (capture.downedOnly off; the default only lets downed pets be captured).
  const capture = world.cfg.capture;
  const downedOnly = capture.downedOnly;
  capture.downedOnly = false;
  const other: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
  assert.ok(other);
  other.x = session.tamer.x + 3;
  other.z = session.tamer.z;
  world.moved(other);
  const before = session.profile.count("bag", "captureball");
  let captured = false;
  for (let i = 0; i < 8 && !captured; i++) {
    other.hp = 1;
    const reply = await player.room.request(Req.Capture, { targetId: other.id, itemId: "captureball" });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    captured = reply.success;
  }
  capture.downedOnly = downedOnly;
  assert.ok(captured, "captured within 8 tries");
  assert.ok(session.profile.count("bag", "captureball") < before);
  assert.equal(session.profile.party().length, 2);

  // Capture with an item the player does not own fails.
  const noItem = await player.room.request(Req.Capture, { targetId: other.id, itemId: "greatball" });
  assert.equal(noItem.ok, false);

  // Persisted (capture saves immediately).
  const stored = await PlayerRepository.loadByAccount(player.auth.accountId);
  assert.equal(stored!.party().length, 2);

  await player.room.leave();
  await wait(200);
  const afterLeave = await PlayerRepository.loadByAccount(player.auth.accountId);
  assert.ok(Math.abs(afterLeave!.character.posX - 35) < 1);
});

test("world: duplicate login kicks the first session", async () => {
  const player = await newPlayer("Dante");
  let kicked = false;
  player.room.onLeave(() => {
    kicked = true;
  });
  const client2 = new Client(`ws://localhost:${PORT}`);
  client2.http.authToken = player.auth.token;
  const t0 = Date.now();
  const room2 = await client2.joinOrCreate("world", { mapId: "world" });
  await until(() => kicked);
  assert.ok(room2.sessionId);
  // The kicked session saves immediately (no 20 s reconnection window).
  assert.ok(Date.now() - t0 < 5000, `takeover took ${Date.now() - t0} ms`);
  await room2.leave();
});

test("world: a login right after a dropped connection takes over at once and keeps its tamer", async () => {
  const player = await newPlayer("Dora");
  const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;
  const tamerId = world.sessions.get(player.room.sessionId).tamer.id;
  // Dropped without leaving (crash, Editor domain reload): the server opens a reconnection window.
  await player.room.leave(false);
  await wait(100);
  const client2 = new Client(`ws://localhost:${PORT}`);
  client2.http.authToken = player.auth.token;
  const t0 = Date.now();
  const room2 = await client2.joinOrCreate("world", { mapId: "world" });
  // The dropped session is ended, not waited for (takeover timeout: 10 s).
  assert.ok(Date.now() - t0 < 3000, `takeover took ${Date.now() - t0} ms`);
  assert.ok(!world.sessions.has(player.room.sessionId), "old session left");
  await wait(300);
  // The old session's leave came before the new join: it must not remove the new tamer (same entity id).
  assert.ok(world.sessions.has(room2.sessionId), "new session joined");
  assert.ok((room as any).state.entities.has(tamerId), "new session keeps its tamer");
  await room2.leave();
});

test("world: joining the wrong map is refused", async () => {
  const player = await newPlayer("Elisa");
  await player.room.leave();
  await wait(100);
  const client = new Client(`ws://localhost:${PORT}`);
  client.http.authToken = player.auth.token;
  await assert.rejects(client.joinOrCreate("world", { mapId: "cave" }), /WRONG_MAP:world/);
});

test("anti-cheat: a steady speed hack is reported and kicked", async () => {
  const player = await newPlayer("Fabio");
  let closeCode = 0;
  player.room.onLeave((code: number) => {
    closeCode = code;
  });
  for (let i = 1; i <= 60 && closeCode === 0; i++) {
    player.room.send(C2S.Move, [i, 0, i * 2000, 0, 0, 0, MoveMode.Run]); // 20 m per message
    await wait(30);
  }
  await until(() => closeCode !== 0, 5000);
  assert.equal(closeCode, 4003);
  assert.ok((player.inbox[S2C.Kicked] ?? []).some((msg: any) => msg.reason === "ANTI_CHEAT"));
  const reports = await dataSource().query("SELECT action FROM cheat_reports WHERE accountId = ?", [
    player.auth.accountId,
  ]);
  assert.ok(
    reports.some((report: any) => report.action === "kicked"),
    JSON.stringify(reports),
  );
});

test("world: manual pet control is validated like the tamer, with a leash", async () => {
  const player = await newPlayer("Driver", 1);
  const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;
  const session = world.sessions.get(player.room.sessionId);
  assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
  // Pet moves are ignored until manual control is on.
  const x0 = session.pet.x;
  player.room.send(C2S.Move, [1, 1, Math.round((x0 + 0.3) * 100), 0, 0, 0, MoveMode.Walk]);
  await wait(100);
  assert.equal(session.pet.x, x0);
  assert.equal((await player.room.request(Req.PetControl, { manual: true })).ok, true);

  // Honest walk at the species speed (Flarepup: 5 m/s): ~0.5 m per 100 ms.
  let x = session.pet.x;
  let seq = 1;
  for (let i = 0; i < 5; i++) {
    await wait(100);
    x += 0.45;
    player.room.send(C2S.Move, [++seq, 1, Math.round(x * 100), 0, Math.round(session.pet.z * 100), 0, MoveMode.Walk]);
  }
  await until(() => Math.abs(session.pet.x - x) < 0.05);
  const before = (player.inbox[S2C.Correction] ?? []).length;
  // Teleporting the pet is corrected (target 1 in the correction).
  player.room.send(C2S.Move, [++seq, 1, Math.round((x + 40) * 100), 0, 0, 0, MoveMode.Run]);
  await until(() => (player.inbox[S2C.Correction] ?? []).length > before);
  assert.equal(player.inbox[S2C.Correction].at(-1)[0], 1);
  assert.ok(session.pet.x < x + 5);

  // Leash: the pet cannot get farther than maxTamerDistance from its tamer.
  session.pet.x = session.tamer.x + 29.5;
  world.moved(session.pet);
  session.petMove.budget = 100;
  session.petMove.lastAt = world.now() - 2000;
  player.room.send(C2S.Move, [
    ++seq,
    1,
    Math.round((session.tamer.x + 35) * 100),
    0,
    Math.round(session.tamer.z * 100),
    0,
    MoveMode.Run,
  ]);
  await wait(150);
  assert.ok(
    Math.hypot(session.pet.x - session.tamer.x, session.pet.z - session.tamer.z) <=
      world.cfg.pets.maxTamerDistance + 1e-6,
  );
  await player.room.leave();
});

test("world: a pet on an auto attack keeps facing its target", async () => {
  const player = await newPlayer("Facer", 1);
  const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;
  const session = world.sessions.get(player.room.sessionId);
  session.tamer.x = 35;
  session.tamer.z = 0;
  world.moved(session.tamer);
  world.grid.setObserver(session, 35, 0);
  const summon = await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid });
  assert.equal(summon.ok, true, JSON.stringify(summon));
  world.wild.tick(0.1, world.now() + 2000);
  world.wild.tick(0.1, world.now() + 4000);
  const target: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild");
  assert.ok(target, "a wild pet spawned");
  const pet = session.pet;
  const bearing = () => (Math.atan2(target.x - pet.x, target.z - pet.z) * 180) / Math.PI;
  const error = () => Math.abs(((((pet.yaw - bearing()) % 360) + 540) % 360) - 180);
  // Target 1.5 m to the east, held in place; the pet looks north.
  pet.x = target.x - 1.5;
  pet.z = target.z;
  pet.yaw = 0;
  world.moved(pet);
  target.rootedUntil = world.now() + 60_000;
  target.hp = target.stats.maxHp;
  const cast = await player.room.request(Req.Cast, { skillId: "bite", targetId: target.id, auto: true });
  assert.equal(cast.ok, true, JSON.stringify(cast));
  await until(() => error() < 5, 2000);
  // The target moves round to the south: the pet turns while it waits for its cooldown.
  target.x = pet.x;
  target.z = pet.z - 1.5;
  world.moved(target);
  await until(() => error() < 5, 2000);
  await player.room.leave();
});
