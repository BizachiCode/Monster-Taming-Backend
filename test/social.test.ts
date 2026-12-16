import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { bootServer, newPlayer, until } from "./_helpers.js";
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

const worldOf = (roomId: string) => (colyseus.getRoomById<WorldRoom>(roomId) as any).world;
const tamerOf = (player: any) => `t${player.profile.character.id}`;
const place = (world: any, session: any, x: number, z: number) => {
  session.tamer.x = x;
  session.tamer.z = z;
  world.moved(session.tamer);
  world.grid.setObserver(session, x, z);
};

test("group: invite, shared rewards and quest progress near the kill", async () => {
  const playerA = await newPlayer("Grp_A", 1);
  const playerB = await newPlayer("Grp_B", 2);
  const world = worldOf(playerA.room.roomId);
  const sa = world.sessions.get(playerA.room.sessionId);
  const sb = world.sessions.get(playerB.room.sessionId);

  assert.equal((await playerA.room.request(Req.GroupInvite, { targetId: tamerOf(playerB) })).ok, true);
  await until(() => (playerB.inbox[S2C.GroupInvited]?.length ?? 0) > 0);
  assert.equal((await playerB.room.request(Req.GroupRespond, { fromId: tamerOf(playerA), accept: true })).ok, true);
  await until(() => (playerA.inbox[S2C.GroupState] ?? []).some((msg: any) => msg.members.length === 2));
  assert.equal(playerA.inbox[S2C.GroupState].at(-1).leaderId, tamerOf(playerA));

  // Both accept the Mossbun quest at the Elder, then hunt together.
  for (const [player, session] of [
    [playerA, sa],
    [playerB, sb],
  ] as const) {
    place(world, session, 8, -3);
    assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_first_steps" })).ok, true);
  }
  place(world, sa, 35, 0);
  place(world, sb, 37, 2);
  assert.equal((await playerA.room.request(Req.Summon, { petUid: playerA.profile.party[0].uid })).ok, true);
  assert.equal((await playerB.room.request(Req.Summon, { petUid: playerB.profile.party[0].uid })).ok, true);
  world.wild["spawn"](world.wild.spots[0]);
  const target: any = [...world.fighters.values()]
    .reverse()
    .find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
  target.species = world.gd.species.get(10);
  sa.pet.x = target.x - 1;
  sa.pet.z = target.z;
  world.moved(sa.pet);
  target.hp = 1;
  const expB = sb.pet.model.exp;
  assert.equal((await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: target.id })).ok, true);
  await until(() => (playerA.inbox[S2C.Exp]?.length ?? 0) > 0 && (playerB.inbox[S2C.Exp]?.length ?? 0) > 0);
  const ea = playerA.inbox[S2C.Exp][0];
  const eb = playerB.inbox[S2C.Exp][0];
  assert.ok(eb.petExp > 0 && sb.pet.model.exp > expB, "the member near the kill gets exp");
  assert.ok(Math.abs(ea.petExp - eb.petExp) <= 1, `even split ${ea.petExp} vs ${eb.petExp}`);
  assert.deepEqual(sb.profile.quests.get("q_first_steps").progress, [1], "quest progress shared");

  // Far member gets nothing.
  place(world, sb, 300, 300);
  world.wild["spawn"](world.wild.spots[0]);
  const t2: any = [...world.fighters.values()]
    .reverse()
    .find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
  sa.pet.x = t2.x - 1;
  sa.pet.z = t2.z;
  world.moved(sa.pet);
  sa.pet.cooldowns.clear();
  sa.pet.gcdUntil = 0;
  t2.hp = 1;
  const bExpCount = playerB.inbox[S2C.Exp].length;
  assert.equal((await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: t2.id })).ok, true);
  await until(() => playerA.inbox[S2C.Exp].length > 1);
  assert.equal(playerB.inbox[S2C.Exp].length, bExpCount);

  assert.equal((await playerB.room.request(Req.GroupLeave, {})).ok, true);
  await until(() => (playerA.inbox[S2C.GroupState] ?? []).at(-1).members.length === 0, 2000);
  await playerA.room.leave();
  await playerB.room.leave();
});

test("duel: consent, countdown, only duelists' pets hit each other, knockout costs nothing", async () => {
  const playerA = await newPlayer("Duel_A", 1);
  const playerB = await newPlayer("Duel_B", 3);
  const playerC = await newPlayer("Duel_C", 2);
  const world = worldOf(playerA.room.roomId);
  const sa = world.sessions.get(playerA.room.sessionId);
  const sb = world.sessions.get(playerB.room.sessionId);
  const sc = world.sessions.get(playerC.room.sessionId);

  assert.equal((await playerA.room.request(Req.DuelRequest, { targetId: tamerOf(playerB) })).reason, "SAFE_ZONE");
  place(world, sa, -150, -150);
  place(world, sb, -146, -150);
  place(world, sc, -148, -146);
  for (const player of [playerA, playerB, playerC])
    assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
  sa.pet.x = -149;
  sa.pet.z = -150;
  world.moved(sa.pet);
  sb.pet.x = -147;
  sb.pet.z = -150;
  world.moved(sb.pet);
  sc.pet.x = -148;
  sc.pet.z = -149;
  world.moved(sc.pet);

  // No duel: pets of different tamers are not enemies.
  assert.equal(
    (await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: sb.pet.id })).reason,
    "INVALID_TARGET",
  );

  assert.equal((await playerA.room.request(Req.DuelRequest, { targetId: tamerOf(playerB) })).ok, true);
  await until(() => (playerB.inbox[S2C.DuelRequested]?.length ?? 0) > 0);
  assert.equal((await playerB.room.request(Req.DuelRespond, { fromId: tamerOf(playerA), accept: true })).ok, true);
  await until(() => (playerA.inbox[S2C.DuelState] ?? []).some((msg: any) => msg.state === "countdown"));
  assert.equal(
    (await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: sb.pet.id })).reason,
    "INVALID_TARGET",
    "not during the countdown",
  );

  // Skip the countdown.
  const duel = world.duel["duelOf"].get(sa);
  duel.startsAt = world.now() - 1;
  world.duel.tick();
  await until(() => (playerA.inbox[S2C.DuelState] ?? []).some((msg: any) => msg.state === "fighting"));

  const hpB = sb.pet.hp;
  sa.pet.cooldowns.clear();
  sa.pet.gcdUntil = 0;
  assert.equal((await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: sb.pet.id })).ok, true);
  assert.ok(sb.pet.hp < hpB, "duel opponent takes damage");
  sa.pet.cooldowns.clear();
  sa.pet.gcdUntil = 0;
  assert.equal(
    (await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: sc.pet.id })).reason,
    "INVALID_TARGET",
    "bystanders are safe",
  );

  sb.pet.hp = 1;
  sa.pet.cooldowns.clear();
  sa.pet.gcdUntil = 0;
  assert.equal((await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: sb.pet.id })).ok, true);
  await until(() => (playerB.inbox[S2C.DuelState] ?? []).some((msg: any) => msg.state === "ended"));
  const end = playerB.inbox[S2C.DuelState].at(-1);
  assert.equal(end.winnerId, tamerOf(playerA));
  assert.equal(end.reason, "KNOCKOUT");
  assert.equal(sb.pet.hp, 1);
  assert.equal(sb.pet.dead, false, "no faint in duels");
  assert.equal((playerA.inbox[S2C.Exp] ?? []).length, 0, "no rewards");
  assert.equal(
    (await playerA.room.request(Req.Cast, { skillId: "tackle", targetId: sb.pet.id })).reason,
    "INVALID_TARGET",
    "over after the knockout",
  );

  // Walking apart ends a duel.
  assert.equal((await playerA.room.request(Req.DuelRequest, { targetId: tamerOf(playerB) })).ok, true);
  await until(() => (playerB.inbox[S2C.DuelRequested]?.length ?? 0) > 1);
  assert.equal((await playerB.room.request(Req.DuelRespond, { fromId: tamerOf(playerA), accept: true })).ok, true);
  place(world, sb, -100, -150);
  world.duel.tick();
  await until(() => (playerA.inbox[S2C.DuelState] ?? []).at(-1).reason === "OUT_OF_RANGE");
  await playerA.room.leave();
  await playerB.room.leave();
  await playerC.room.leave();
});
