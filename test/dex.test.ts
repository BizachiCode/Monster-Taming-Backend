import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Account } from "../src/infrastructure/database/entities/Account.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { PetInstance } from "../src/infrastructure/database/entities/PetInstance.js";
import { LeaderboardService } from "../src/modules/leaderboard/leaderboard.service.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { bootServer, base, newPlayer, until, knockDown } from "./_helpers.js";
import { gameData, loadGameData, setGameData } from "../src/config/catalog.js";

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

const get = async (path: string, token: string) => {
  const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: (await res.json()) as any };
};

test("dex: starter, fights, captures; milestones pay once, in order", async () => {
  const cfg = gameData().config;
  cfg.dex.milestones = [
    { caught: 2, gold: 150, items: [{ itemId: "potion", quantity: 2 }] },
    { caught: 50, gold: 1, items: [] },
  ];
  const player = await newPlayer("Dex_A", 1);
  try {
    assert.deepEqual(player.profile.dex, { seen: [1], caught: [1], rewardsClaimed: 0 }, "the starter is caught");
    assert.equal((await player.room.request(Req.DexClaim, {})).reason, "NOT_ENOUGH_CAUGHT");

    const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
    const world = (room as any).world;
    const session = world.sessions.get(player.room.sessionId);
    session.tamer.x = 35;
    session.tamer.z = 0;
    world.moved(session.tamer);
    world.grid.setObserver(session, 35, 0);
    assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
    world.wild.tick(0.1, world.now() + 2000);
    world.wild.tick(0.1, world.now() + 4000);
    const wild: any = [...world.fighters.values()].find(
      (fighter: any) => fighter.kind === "wild" && fighter.species.id !== 1,
    );
    assert.ok(wild, "a wild pet of another species");

    // Hitting it records "seen" (push + profile).
    session.pet.x = wild.x - 1;
    session.pet.z = wild.z;
    world.moved(session.pet);
    wild.hp = wild.stats.maxHp;
    assert.equal((await player.room.request(Req.Cast, { skillId: "tackle", targetId: wild.id })).ok, true);
    await until(() =>
      (player.inbox[S2C.Dex] ?? []).some((msg: any) => msg.speciesId === wild.species.id && !msg.caught),
    );
    assert.ok(session.profile.dexSeen.has(wild.species.id) && !session.profile.dexCaught.has(wild.species.id));

    // Capturing it records "caught" and counts a capture.
    wild.x = session.tamer.x + 3;
    wild.z = session.tamer.z;
    world.moved(wild);
    knockDown(world, session, wild);
    let captured = false;
    for (let i = 0; i < 10 && !captured; i++) {
      const reply = await player.room.request(Req.Capture, { targetId: wild.id, itemId: "captureball" });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      captured = reply.success;
    }
    assert.ok(captured);
    await until(() =>
      (player.inbox[S2C.Dex] ?? []).some(
        (msg: any) => msg.speciesId === wild.species.id && msg.caught && msg.caughtCount === 2,
      ),
    );
    const prof = (await player.room.request(Req.Profile, {})).profile;
    assert.deepEqual(
      prof.dex.caught,
      [1, wild.species.id].sort((left, right) => left - right),
    );
    assert.equal(prof.stats.captures, 1);

    // Milestone 1 pays gold + items once; milestone 2 needs 50 species.
    const gold = prof.character.gold;
    const potions = prof.bag.find((item: any) => item.itemId === "potion")?.quantity ?? 0;
    const claim = await player.room.request(Req.DexClaim, {});
    assert.equal(claim.ok, true, JSON.stringify(claim));
    const after1 = (await player.room.request(Req.Profile, {})).profile;
    assert.equal(after1.character.gold, gold + 150);
    assert.equal(after1.bag.find((item: any) => item.itemId === "potion").quantity, potions + 2);
    assert.equal(after1.dex.rewardsClaimed, 1);
    assert.equal((await player.room.request(Req.DexClaim, {})).reason, "NOT_ENOUGH_CAUGHT", "next milestone");

    // Persisted on leave.
    await player.room.leave();
    await until(() => true);
    for (let i = 0; i < 50; i++) {
      const row = await dataSource().getRepository(Character).findOneByOrFail({ id: player.profile.character.id });
      if (row.dexCaughtCount === 2) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: player.profile.character.id });
    assert.equal(row.dexCaughtCount, 2);
    assert.equal(row.statCaptures, 1);
    assert.equal(row.dexRewardsClaimed, 1);
  } finally {
    cfg.dex.milestones = [];
  }
});

test("leaderboards: ordering, own rank, banned players hidden, feature flag", async () => {
  const repo = dataSource().getRepository(Character);
  const players = await Promise.all(["Lb_A", "Lb_B", "Lb_C"].map(name => newPlayer(name)));
  for (const player of players) await player.room.leave();
  const [playerA, playerB, playerC] = players;
  // Saved values (what the boards read).
  await until(() => true);
  await new Promise(resolve => setTimeout(resolve, 300));
  await repo.update({ id: playerA.profile.character.id }, { statCaptures: 5, level: 9, exp: 10 });
  await repo.update({ id: playerB.profile.character.id }, { statCaptures: 9, level: 9, exp: 50 });
  await repo.update({ id: playerC.profile.character.id }, { statCaptures: 7, level: 30 });
  // Lead pets: B's starter turned shiny and trained; C has an empty party (lead null).
  const pets = dataSource().getRepository(PetInstance);
  const leadB = playerB.profile.party[0];
  await pets.update({ id: leadB.uid }, { shiny: true, level: 12 });
  await pets.update({ characterId: playerC.profile.character.id }, { location: "storage" });
  await LeaderboardService.clearCache();

  const caps = await get("/api/leaderboard/captures?limit=3", playerA.auth.token);
  assert.equal(caps.status, 200, JSON.stringify(caps.body));
  assert.deepEqual(
    caps.body.entries.map((entry: any) => [entry.name, entry.value]),
    [
      ["Lb_B", 9],
      ["Lb_C", 7],
      ["Lb_A", 5],
    ],
  );
  assert.deepEqual(caps.body.me, { rank: 3, value: 5 });
  assert.ok(!("accountId" in caps.body.entries[0]) && !("id" in caps.body.entries[0]), "no internal ids");
  const [entryB, entryC, entryA] = caps.body.entries;
  assert.deepEqual(entryB.lead, { speciesId: leadB.speciesId, level: 12, shiny: true }, "lead pet: first party slot");
  assert.equal(entryC.lead, null, "no party pet: no lead");
  const leadA = playerA.profile.party[0];
  assert.deepEqual(entryA.lead, { speciesId: leadA.speciesId, level: leadA.level, shiny: false });

  const lvl = await get("/api/leaderboard/level", playerA.auth.token);
  const names = lvl.body.entries.map((entry: any) => entry.name);
  assert.ok(
    names.indexOf("Lb_C") < names.indexOf("Lb_B") && names.indexOf("Lb_B") < names.indexOf("Lb_A"),
    "level, then exp",
  );
  assert.equal(lvl.body.me.rank, names.indexOf("Lb_A") + 1);

  // A banned player disappears from the boards.
  await dataSource().getRepository(Account).update({ id: playerB.auth.accountId }, { banned: true, bannedUntil: null });
  await LeaderboardService.clearCache();
  const after = await get("/api/leaderboard/captures?limit=3", playerA.auth.token);
  assert.deepEqual(
    after.body.entries.map((entry: any) => entry.name).filter((name: string) => name.startsWith("Lb_")),
    ["Lb_C", "Lb_A"],
  );
  assert.equal(after.body.me.rank, 2);

  assert.equal((await get("/api/leaderboard/__proto__", playerA.auth.token)).body.error, "UNKNOWN_BOARD");
  assert.equal(
    (await get("/api/leaderboard/captures?limit=-5", playerA.auth.token)).body.entries.length,
    1,
    "limit clamped to >= 1",
  );
  gameData().config.features.leaderboards = false;
  try {
    const off = await get("/api/leaderboard/captures", playerA.auth.token);
    assert.equal(off.status, 403);
    assert.equal(off.body.error, "FEATURE_DISABLED");
  } finally {
    gameData().config.features.leaderboards = true;
  }
});
