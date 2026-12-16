import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { NEUTRAL } from "../src/domain/catalog/traits.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { PlayerRepository } from "../src/modules/player/player.repository.js";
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

/** Kills a wild pet of `speciesId` with the summoned pet, server side. */
async function defeat(player: any, world: any, session: any, speciesId: number) {
  const spot = world.wild.spots[0];
  world.wild["spawn"](spot);
  const target: any = [...world.fighters.values()]
    .reverse()
    .find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
  target.species = world.gd.species.get(speciesId);
  session.pet.x = target.x - 1;
  session.pet.z = target.z;
  world.moved(session.pet);
  session.pet.cooldowns.clear();
  session.pet.gcdUntil = 0;
  target.hp = 1;
  const reply = await player.room.request(Req.Cast, { skillId: "tackle", targetId: target.id });
  assert.equal(reply.ok, true, JSON.stringify(reply));
}

test("evolution: level and item requirements, stats follow the new species", async () => {
  const player = await newPlayer("Evolver", 1);
  const world = worldOf(player.room.roomId);
  const session = world.sessions.get(player.room.sessionId);
  const pet = session.profile.party()[0];
  assert.equal((await player.room.request(Req.PetEvolve, { petUid: pet.id, toSpeciesId: 4 })).reason, "LEVEL_TOO_LOW");
  assert.equal((await player.room.request(Req.PetEvolve, { petUid: pet.id, toSpeciesId: 5 })).reason, "CANNOT_EVOLVE");
  pet.level = 16;
  const reply = await player.room.request(Req.PetEvolve, { petUid: pet.id, toSpeciesId: 4 });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.pet.speciesId, 4);
  assert.ok(reply.pet.maxHp > 60);

  const moss = session.profile.addPet(world.gd, 10, 5, "world", NEUTRAL);
  assert.equal((await player.room.request(Req.PetEvolve, { petUid: moss.id, toSpeciesId: 12 })).reason, "NO_ITEM");
  session.profile.addItem(world.gd, "bag", "leafstone", 1);
  assert.equal((await player.room.request(Req.PetEvolve, { petUid: moss.id, toSpeciesId: 12 })).ok, true);
  assert.equal(session.profile.count("bag", "leafstone"), 0);

  const db = await PlayerRepository.loadByAccount(player.auth.accountId);
  assert.equal(db!.pets.get(pet.id)!.speciesId, 4);
  assert.equal(db!.pets.get(moss.id)!.speciesId, 12);
  await player.room.leave();
});

test("quests: accept at the NPC, progress on defeats/captures, turn in for rewards", async () => {
  const player = await newPlayer("Quester", 1);
  const world = worldOf(player.room.roomId);
  const session = world.sessions.get(player.room.sessionId);

  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_first_steps" })).reason, "OUT_OF_RANGE");
  session.tamer.x = 8;
  session.tamer.z = -3;
  world.moved(session.tamer);
  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_new_friend" })).reason, "PREREQUISITE");
  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_first_steps" })).ok, true);
  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_first_steps" })).reason, "QUEST_ACTIVE");
  assert.equal(
    (await player.room.request(Req.QuestTurnIn, { questId: "q_first_steps" })).reason,
    "OBJECTIVES_INCOMPLETE",
  );

  // Hunt outside the safe zone.
  session.tamer.x = 35;
  session.tamer.z = 0;
  world.moved(session.tamer);
  world.grid.setObserver(session, 35, 0);
  assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
  for (let i = 0; i < 3; i++) await defeat(player, world, session, 10);
  await defeat(player, world, session, 11); // not a Mossbun: no progress
  await until(() => (player.inbox[S2C.QuestProgress] ?? []).length >= 3);
  assert.deepEqual(session.profile.quests.get("q_first_steps").progress, [3]);

  session.tamer.x = 8;
  session.tamer.z = -3;
  world.moved(session.tamer);
  const gold = session.profile.character.gold;
  const balls = session.profile.count("bag", "captureball");
  const done = await player.room.request(Req.QuestTurnIn, { questId: "q_first_steps" });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(session.profile.character.gold, gold + 100);
  assert.equal(session.profile.count("bag", "captureball"), balls + 5);
  assert.equal(session.profile.quests.get("q_first_steps").status, "completed");
  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_first_steps" })).reason, "QUEST_DONE");

  // Prerequisite met now; collect quest consumes items at turn-in and is repeatable.
  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_new_friend" })).ok, true);
  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_stingers" })).ok, true);
  // The Emberwasp defeated above may have dropped stingers: count relative to now.
  const stingers = session.profile.count("bag", "stinger");
  session.profile.addItem(world.gd, "bag", "stinger", 4);
  assert.equal((await player.room.request(Req.QuestTurnIn, { questId: "q_stingers" })).ok, true);
  assert.equal(session.profile.count("bag", "stinger"), stingers + 1, "exactly 3 consumed");
  assert.equal((await player.room.request(Req.QuestAccept, { questId: "q_stingers" })).ok, true, "repeatable");
  assert.equal((await player.room.request(Req.QuestAbandon, { questId: "q_stingers" })).ok, true);
  assert.equal(
    session.profile.quests.get("q_stingers").status,
    "completed",
    "abandoning a repeatable keeps its history",
  );

  const db = await PlayerRepository.loadByAccount(player.auth.accountId);
  assert.equal(db!.quests.get("q_first_steps")!.status, "completed");
  assert.equal(db!.quests.get("q_new_friend")!.status, "active");
  assert.equal(db!.quests.get("q_stingers")!.completions, 1);

  // Abandoning a never-completed quest removes it (also from the database).
  assert.equal((await player.room.request(Req.QuestAbandon, { questId: "q_new_friend" })).ok, true);
  await player.room.leave();
  // The final save runs in the room's onLeave: poll the database until it lands.
  let removed = false;
  for (let i = 0; i < 50 && !removed; i++) {
    removed = !(await PlayerRepository.loadByAccount(player.auth.accountId))!.quests.has("q_new_friend");
    if (!removed) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(removed, "abandoned quest deleted from the database");
});
