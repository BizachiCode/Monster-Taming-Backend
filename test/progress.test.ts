import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { dailyNext, dailyRewardIndex, dayIndex } from "../src/domain/rules/ProgressRules.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { bootServer, newPlayer, until } from "./_helpers.js";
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

const room = (player: any) => colyseus.getRoomById(player.room.roomId) as any;
const sess = (player: any) => room(player).world.sessions.get(player.room.sessionId);
const request = (player: any, type: string, msg: object = {}) => player.room.request(type, msg);

test("daily rules: day boundary at the reset hour, streak, miss, loop", () => {
  const hour = 3600_000;
  const day = 24 * hour;
  assert.equal(dayIndex(10 * day + 2 * hour, 3), 9, "before 03:00 UTC it is still the previous day");
  assert.equal(dayIndex(10 * day + 3 * hour, 3), 10);
  assert.deepEqual(dailyNext(-1, 0, 100, true), { available: true, streak: 1 });
  assert.deepEqual(dailyNext(99, 4, 100, true), { available: true, streak: 5 });
  assert.deepEqual(dailyNext(100, 5, 100, true), { available: false, streak: 5 });
  assert.deepEqual(dailyNext(97, 4, 100, true), { available: true, streak: 1 }, "missed: restart");
  assert.deepEqual(dailyNext(97, 4, 100, false), { available: true, streak: 5 }, "missed: keep going");
  assert.deepEqual(
    [1, 7, 8, 15].map(session => dailyRewardIndex(session, 7)),
    [0, 6, 0, 0],
  );
  assert.equal(dailyRewardIndex(3, 0), -1);
});

test("achievements: announced once when reached, claimed once, saved", async () => {
  const playerA = await newPlayer("Ach_A");
  try {
    const session = sess(playerA);
    assert.equal((await request(playerA, Req.AchievementClaim, { id: "first_catch" })).reason, "NOT_REACHED");
    assert.equal((await request(playerA, Req.AchievementClaim, { id: "nope" })).reason, "UNKNOWN_ACHIEVEMENT");
    session.profile.character.statCaptures = 1;
    room(playerA).world.net.profileChanged(session);
    await until(() => (playerA.inbox[S2C.Achievement] ?? []).some((x: any) => x.id === "first_catch"));
    const balls = session.profile.count("bag", "captureball");
    const gold = session.profile.character.gold;
    const current = await request(playerA, Req.AchievementClaim, { id: "first_catch" });
    assert.equal(current.ok, true, JSON.stringify(current));
    assert.equal(session.profile.count("bag", "captureball"), balls + 5);
    assert.equal(session.profile.character.gold, gold + 50);
    assert.equal((await request(playerA, Req.AchievementClaim, { id: "first_catch" })).reason, "ALREADY_CLAIMED");
    // Announced once only.
    room(playerA).world.net.profileChanged(session);
    await new Promise(res => setTimeout(res, 200));
    assert.equal((playerA.inbox[S2C.Achievement] ?? []).filter((x: any) => x.id === "first_catch").length, 1);
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: playerA.profile.character.id });
    assert.deepEqual(row.achievementsClaimed, ["first_catch"]);
    const prof = (playerA.inbox[S2C.Profile] ?? []).at(-1);
    assert.deepEqual(prof.achievements.claimed, ["first_catch"]);
  } finally {
    await playerA.room.leave();
  }
});

test("daily: claim once per day, streak continues tomorrow, rewards loop, feature switch", async () => {
  const playerA = await newPlayer("Day_A");
  const cfg = gameData().config;
  try {
    const session = sess(playerA);
    const character = session.profile.character;
    const st = await request(playerA, Req.DailyStatus);
    assert.deepEqual([st.available, st.streak, st.nextStreak, st.reward.gold], [true, 0, 1, 50]);
    const goldBefore = character.gold;
    const first = await request(playerA, Req.DailyClaim);
    assert.deepEqual([first.ok, first.streak, first.gold], [true, 1, 50]);
    assert.equal(character.gold, goldBefore + 50);
    assert.equal((await request(playerA, Req.DailyClaim)).reason, "ALREADY_CLAIMED");
    assert.equal((await request(playerA, Req.DailyStatus)).available, false);
    // Yesterday was the last claim: day 2 gives 3 potions.
    character.dailyLastDay -= 1;
    const potions = session.profile.count("bag", "potion");
    const second = await request(playerA, Req.DailyClaim);
    assert.equal(second.streak, 2);
    assert.equal(session.profile.count("bag", "potion"), potions + 3);
    // Day 7 then day 8 loops to the first reward.
    character.dailyLastDay -= 1;
    character.dailyStreak = 7;
    assert.equal((await request(playerA, Req.DailyClaim)).gold, 50);
    cfg.features.daily = false;
    assert.equal((await request(playerA, Req.DailyStatus)).reason, "FEATURE_DISABLED");
  } finally {
    cfg.features.daily = true;
    await playerA.room.leave();
  }
});
