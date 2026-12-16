import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client, type Room } from "@colyseus/sdk";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { gameData, loadGameData, setGameData } from "../src/config/catalog.js";
import { checkModuleConfigs, registeredModules } from "../src/modules/extensions/world-module.js";
import { defaultsOf } from "../src/modules/extensions/module-kit.js";
import type { GameEventMap, GameEventName } from "../src/modules/world/game-events.js";
import { C2S, Req, S2C } from "../src/modules/world/protocol.js";
import {
  mergeRewards,
  normalizeSeasonState,
  seasonClaimable,
  seasonClock,
  seasonLevel,
  seasonLevelXp,
  seasonModule,
  seasonPhase,
  seasonTimeMs,
} from "../src/game-modules/season.js";
import { PORT, bootServer, newPlayer, until } from "./_helpers.js";

/*
 * The season pass module (src/game-modules/season.ts). Its offline twin (SeasonOfflineModule.cs) must play the same
 * scenarios: test/season.parity.json holds the rule cases and reply shapes both sides must agree on.
 */

let colyseus: ColyseusTestServer;

before(async () => {
  setGameData(loadGameData(FIXTURE_GAMEDATA));
  // Isolated from the missions module (its own tests): mission points are announced by hand here.
  gameData().config.modules.missions = { enabled: false };
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

const fixture = JSON.parse(fs.readFileSync(path.resolve("test/season.parity.json"), "utf8"));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Server/data ids only: 4 levels of 100 exp, the Leaf Stone as the premium ticket. */
const LEVELS = [
  { free: { gold: 100 }, premium: { items: [{ itemId: "greatball", quantity: 2 }] } },
  { free: { items: [{ itemId: "potion", quantity: 2 }] }, premium: { gold: 300 } },
  { free: {}, premium: { items: [{ itemId: "power_band", quantity: 1 }] } },
  { free: { gold: 400, tamerExp: 150 }, premium: { items: [{ itemId: "revive", quantity: 1 }] } },
];
const CONFIG = { seasonId: "t1", name: "Test Season", xpPerLevel: 100, levels: LEVELS, premiumItemId: "leafstone" };

const worldOf = (player: any) => (colyseus.getRoomById(player.room.roomId) as any).world;
const sessionOf = (player: any) => worldOf(player).sessions.get(player.room.sessionId);
const keysOf = (value: any) =>
  Object.keys(value)
    .filter(key => key !== "ok")
    .sort();
const sorted = (list: string[]) => [...list].sort();
/** A stand-in for the wild pet of synthetic defeat / capture events. */
const wildOf = (world: any) => ({ id: "w_test", kind: "wild", species: world.gd.species.get(10), level: 5 });
const iso = (ms: number) => new Date(ms).toISOString();
const useConfig = (config: Record<string, unknown> | null) => {
  if (config) gameData().config.modules.season = config;
  else delete gameData().config.modules.season;
};
/** n quests turned in = n × 100 season exp (xpSources.questComplete). */
const quests = (player: any, count: number) => {
  for (let i = 0; i < count; i++) worldOf(player).events.emit("questCompleted", { s: sessionOf(player), questId: "q" });
};

/** Records the events of these kinds raised by a world. */
function record<K extends GameEventName>(world: any, names: K[]) {
  const seen: { name: K; event: unknown }[] = [];
  const stops: (() => void)[] = names.map(name =>
    world.events.on(name, (event: unknown) => seen.push({ name, event })),
  );
  return {
    of: <N extends K>(name: N) =>
      seen.filter(entry => entry.name === name).map(entry => entry.event as GameEventMap[N]),
    stop: () => stops.forEach(stop => stop()),
  };
}

/** Leaves and waits until the room is gone (the next player opens a new one: modules set up with the new config). */
async function leaveRoom(player: any) {
  const roomId = player.room.roomId;
  await player.room.leave();
  await until(() => !colyseus.getRoomById(roomId));
}

/** The same account joins again (its saved character), like a new login. */
async function rejoin(player: any) {
  const client = new Client(`ws://localhost:${PORT}`);
  client.http.authToken = player.auth.token;
  const room = (await client.joinOrCreate("world", { mapId: "world" })) as Room<any, any>;
  const inbox: Record<string, any[]> = {};
  room.onMessage("*", (type: string | number, msg: any) => {
    (inbox[String(type)] ??= []).push(msg);
  });
  room.send(C2S.StreamReady);
  await until(() => room.state?.entities !== undefined);
  return { ...player, room, inbox };
}

test("season: schema defaults, boot check, and the parity cases (season.parity.json)", () => {
  assert.ok(registeredModules().some(module => module.name === "season"));
  const defaults = JSON.parse(fs.readFileSync(path.resolve("test/module-defaults/season.json"), "utf8"));
  assert.deepEqual(defaultsOf(seasonModule.config!), defaults, "run npm run module-defaults -- season");
  try {
    useConfig(CONFIG);
    assert.deepEqual(checkModuleConfigs(gameData()), []);
    useConfig({ ...CONFIG, startsAt: "2026-12-01T00:00:00" });
    assert.match(checkModuleConfigs(gameData()).join("; "), /config\.modules\.season\.startsAt/);
    useConfig({ ...CONFIG, startsAt: "2026-12-10", endsAt: "2026-12-01" });
    assert.deepEqual(checkModuleConfigs(gameData()), [
      "config.modules.season: endsAt (2026-12-01) must be after startsAt (2026-12-10)",
    ]);
    useConfig({ ...CONFIG, premiumItemId: "ticket_nope", levels: [{ free: { items: [{ itemId: "nope" }] } }] });
    assert.deepEqual(checkModuleConfigs(gameData()).sort(), [
      "config.modules.season: levels[0].free: unknown item 'nope'",
      "config.modules.season: premiumItemId: unknown item 'ticket_nope'",
    ]);
    useConfig({ ...CONFIG, xpPerLevel: 0 });
    assert.match(checkModuleConfigs(gameData()).join("; "), /config\.modules\.season\.xpPerLevel/);
    useConfig({ enabled: false, xpPerLevel: 0 });
    assert.deepEqual(checkModuleConfigs(gameData()), [], "a season turned off is not checked");
  } finally {
    useConfig(null);
  }

  for (const entry of fixture.times) {
    const ms = seasonTimeMs(entry.text);
    if (entry.invalid) assert.ok(Number.isNaN(ms), `'${entry.text}' is invalid`);
    else assert.equal(ms, entry.ms, `'${entry.text}'`);
  }
  for (const entry of fixture.phases) assert.equal(seasonPhase(entry.start, entry.end, entry.now), entry.phase);
  for (const entry of fixture.levels) {
    assert.equal(seasonLevel(entry.xp, entry.xpPerLevel, entry.maxLevel), entry.level, JSON.stringify(entry));
    assert.equal(seasonLevelXp(entry.xp, entry.xpPerLevel, entry.maxLevel), entry.levelXp, JSON.stringify(entry));
  }
  for (const entry of fixture.states) assert.deepEqual(normalizeSeasonState(entry.raw), entry.state);
  for (const entry of fixture.merges) assert.deepEqual(mergeRewards(entry.rewards), entry.merged);
  for (const entry of fixture.claimables)
    assert.deepEqual(seasonClaimable(normalizeSeasonState(entry.state), entry.levels, entry.reached), entry.claimable);
});

test("season: without levels (the defaults) nothing is earned, pushed or saved; an empty pass", async () => {
  useConfig(null);
  const player = await newPlayer("Sea_None");
  const world = worldOf(player);
  const session = sessionOf(player);
  const ask = (type: string, payload: object = {}) => player.room.request(type, payload);
  try {
    world.events.emit("rewarded", { s: session, wild: wildOf(world), petExp: 0, tamerExp: 0, gold: 0 });
    quests(player, 2);
    const status = await ask("season.get");
    assert.deepEqual(keysOf(status), sorted(fixture.shapes.status));
    assert.deepEqual(
      [status.seasonId, status.name, status.phase, status.xp, status.level, status.maxLevel, status.levels],
      ["s1", "Season 1", "active", 0, 0, 0, []],
    );
    assert.deepEqual([status.claimable, status.pending, status.premiumItemId, status.notice], [0, 0, "", null]);
    assert.equal((await ask("season.claim", { level: 1, track: "free" })).reason, "INVALID");
    assert.equal((await ask("season.claimAll")).reason, "NO_REWARD");
    assert.equal((await ask("season.unlockPremium")).reason, "NO_PREMIUM");
    assert.equal(player.inbox["season.xp"], undefined, "no pushes");
    assert.equal(session.profile.character.moduleData.season, undefined, "nothing saved");
  } finally {
    await leaveRoom(player);
  }
  useConfig({ premiumItemId: "leafstone" });
  const again = await newPlayer("Sea_None2");
  try {
    sessionOf(again).profile.addItem(worldOf(again).gd, "bag", "leafstone", 1);
    assert.equal((await again.room.request("season.unlockPremium", {})).reason, "NOT_ACTIVE");
    assert.equal(sessionOf(again).profile.count("bag", "leafstone"), 1, "not consumed");
  } finally {
    await leaveRoom(again);
    useConfig(null);
  }
});

test("season: exp from defeats, captures, quests, mission points and daily claims; pushes and level ups", async () => {
  useConfig(CONFIG);
  const player = await newPlayer("Sea_Xp");
  const other = await newPlayer("Sea_Xp2");
  const world = worldOf(player);
  const session = sessionOf(player);
  const events = record(world, ["seasonLevelUp"]);
  try {
    assert.equal(worldOf(other), world, "same room");
    const status = await player.room.request("season.get", {});
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.deepEqual(keysOf(status), sorted(fixture.shapes.status));
    assert.deepEqual(
      [status.seasonId, status.name, status.phase, status.startsAtMs, status.endsAtMs],
      ["t1", "Test Season", "active", 0, 0],
    );
    assert.deepEqual(
      [status.xp, status.level, status.maxLevel, status.xpPerLevel, status.levelXp, status.claimable, status.pending],
      [0, 0, 4, 100, 0, 0, 0],
    );
    assert.deepEqual(
      [status.premium, status.premiumItemId, status.claimOnEnd, status.notice],
      [false, "leafstone", true, null],
    );
    assert.deepEqual(status.xpSources, {
      defeat: 10,
      capture: 50,
      missionPoint: 10,
      questComplete: 100,
      dailyClaim: 50,
    });
    assert.deepEqual(keysOf(status.xpSources), sorted(fixture.shapes.xpSources));
    assert.equal(status.levels.length, 4);
    assert.deepEqual(keysOf(status.levels[0]), sorted(fixture.shapes.level));
    assert.deepEqual(keysOf(status.levels[0].free), sorted(fixture.shapes.reward));
    assert.deepEqual(status.levels[2].free, { gold: 0, items: [], tamerExp: 0 }, "an empty reward");
    assert.ok(Math.abs(status.now - Date.now()) < 5000, "server clock");

    world.events.emit("rewarded", { s: session, wild: wildOf(world), petExp: 0, tamerExp: 0, gold: 0 });
    world.events.emit("captured", { s: session, wild: wildOf(world), pet: null });
    world.events.emit("questCompleted", { s: session, questId: "q_first_steps" });
    // What the missions module announces: 3 points × xpSources.missionPoint.
    world.events.emit("missionPoints", { s: session, points: 3, source: "missions:test" });
    world.events.emit("rewarded", { s: sessionOf(other), wild: wildOf(world), petExp: 0, tamerExp: 0, gold: 0 });
    const daily = await player.room.request(Req.DailyClaim, {});
    assert.equal(daily.ok, true, JSON.stringify(daily));
    await until(() => (player.inbox["season.xp"] ?? []).length === 5);
    const pushes = player.inbox["season.xp"];
    assert.deepEqual(keysOf(pushes[0]), sorted(fixture.shapes.xp));
    assert.deepEqual(
      pushes.map((push: any) => [push.source, push.gained, push.xp, push.level, push.levelUp, push.claimable]),
      [
        ["defeat", 10, 10, 0, false, 0],
        ["capture", 50, 60, 0, false, 0],
        ["questComplete", 100, 160, 1, true, 1],
        ["missionPoint", 30, 190, 1, false, 1],
        ["dailyClaim", 50, 240, 2, true, 2],
      ],
    );
    assert.ok(pushes.every((push: any) => push.seasonId === "t1"));
    assert.deepEqual(
      events.of("seasonLevelUp").map(event => [event.s === session, event.seasonId, event.level]),
      [
        [true, "t1", 1],
        [true, "t1", 2],
      ],
    );
    await until(() => (other.inbox["season.xp"] ?? []).length === 1);
    assert.deepEqual([other.inbox["season.xp"][0].gained, other.inbox["season.xp"][0].xp], [10, 10], "own exp only");

    const after = await player.room.request("season.get", {});
    assert.deepEqual([after.xp, after.level, after.levelXp, after.claimable], [240, 2, 40, 2]);
    assert.deepEqual(session.profile.character.moduleData.season, {
      seasonId: "t1",
      xp: 240,
      claimedFree: [],
      claimedPremium: [],
      premium: false,
    });
    // Nothing for zero or negative amounts.
    world.events.emit("missionPoints", { s: session, points: 0, source: "x" });
    world.events.emit("missionPoints", { s: session, points: -4, source: "x" });
    assert.equal((await player.room.request("season.get", {})).xp, 240);
  } finally {
    events.stop();
    await other.room.leave();
    await leaveRoom(player);
    useConfig(null);
  }
});

test("season: claims pay the free track, premium needs its item, claim all skips what does not fit", async () => {
  useConfig(CONFIG);
  const player = await newPlayer("Sea_Claim");
  const world = worldOf(player);
  const session = sessionOf(player);
  const character = session.profile.character;
  const ask = (type: string, payload: object = {}) => player.room.request(type, payload);
  const events = record(world, ["seasonPremium", "itemsGained"]);
  try {
    quests(player, 3);
    for (const bad of [
      { level: 0, track: "free" },
      { level: 5, track: "free" },
      { level: 1, track: "gold" },
      { level: "1", track: "free" },
      { level: 1.5, track: "free" },
      { track: "free" },
    ])
      assert.equal((await ask("season.claim", bad)).reason, "INVALID", JSON.stringify(bad));
    assert.equal((await ask("season.claim", { level: 4, track: "free" })).reason, "NOT_REACHED");
    assert.equal((await ask("season.claim", { level: 1, track: "premium" })).reason, "PREMIUM_LOCKED");
    assert.equal((await ask("season.claim", { level: 3, track: "free" })).reason, "NO_REWARD", "empty reward");

    const gold = character.gold;
    const first = await ask("season.claim", { level: 1, track: "free" });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(keysOf(first), sorted(fixture.shapes.claim));
    assert.deepEqual(keysOf(first.claimed[0]), sorted(fixture.shapes.claimed));
    assert.deepEqual(
      [first.claimed, first.gold, first.items, first.tamerExp, first.blocked, first.claimable, first.claimedFree],
      [[{ level: 1, track: "free" }], 100, [], 0, "", 1, [1]],
    );
    assert.equal(character.gold, gold + 100);
    assert.equal((await ask("season.claim", { level: 1, track: "free" })).reason, "ALREADY_CLAIMED");

    // Premium: consumes one premiumItemId, once, while the season runs.
    assert.equal((await ask("season.unlockPremium")).reason, "NO_ITEM");
    session.profile.addItem(world.gd, "bag", "leafstone", 1);
    const unlocked = await ask("season.unlockPremium");
    assert.equal(unlocked.ok, true, JSON.stringify(unlocked));
    assert.deepEqual(keysOf(unlocked), sorted(fixture.shapes.status));
    assert.deepEqual([unlocked.premium, unlocked.claimable, unlocked.notice], [true, 4, null]);
    assert.equal(session.profile.count("bag", "leafstone"), 0, "consumed");
    assert.equal((await ask("season.unlockPremium")).reason, "ALREADY_UNLOCKED");
    assert.deepEqual(
      events.of("seasonPremium").map(event => event.seasonId),
      ["t1"],
    );

    // Bag full: stackable potions and gold still fit, the great balls and the power band do not.
    character.inventorySlots = session.profile.usedSlots(world.gd, "bag");
    const some = await ask("season.claimAll");
    assert.equal(some.ok, true, JSON.stringify(some));
    assert.deepEqual(
      [some.claimed, some.gold, some.items, some.blocked, some.claimable],
      [
        [
          { level: 2, track: "free" },
          { level: 2, track: "premium" },
        ],
        300,
        [{ itemId: "potion", quantity: 2 }],
        "CONTAINER_FULL",
        2,
      ],
    );
    assert.equal((await ask("season.claimAll")).reason, "CONTAINER_FULL", "nothing fits");
    character.inventorySlots += 5;
    const rest = await ask("season.claimAll");
    assert.deepEqual(
      [rest.claimed, rest.items, rest.blocked, rest.claimable, rest.claimedFree, rest.claimedPremium],
      [
        [
          { level: 1, track: "premium" },
          { level: 3, track: "premium" },
        ],
        [
          { itemId: "greatball", quantity: 2 },
          { itemId: "power_band", quantity: 1 },
        ],
        "",
        0,
        [1, 2],
        [1, 2, 3],
      ],
    );
    assert.equal((await ask("season.claimAll")).reason, "NO_REWARD");
    assert.deepEqual(
      events.of("itemsGained").map(event => event.source),
      ["season:2:free", "season:1:premium", "season:3:premium"],
    );

    // Tamer exp of a reward levels the tamer up (level 4 free: 400 gold + 150 exp).
    quests(player, 1);
    const top = await ask("season.claim", { level: 4, track: "free" });
    assert.deepEqual([top.gold, top.tamerExp, top.tamerLevel, top.tamerLevelUp], [400, 150, 2, true]);
    // Claims save at once (saveNow).
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: character.id });
    assert.deepEqual(row.moduleData.season, {
      seasonId: "t1",
      xp: 400,
      claimedFree: [1, 2, 4],
      claimedPremium: [1, 2, 3],
      premium: true,
    });
  } finally {
    events.stop();
    await leaveRoom(player);
    useConfig(null);
  }
});

test("season: before startsAt and after endsAt no exp counts and premium cannot be unlocked", async () => {
  const start = Date.now() + DAY;
  let now = start - HOUR;
  seasonClock.now = () => now;
  useConfig({ ...CONFIG, startsAt: iso(start), endsAt: iso(start + DAY), claimOnEnd: false });
  const player = await newPlayer("Sea_Win");
  const session = sessionOf(player);
  const ask = (type: string, payload: object = {}) => player.room.request(type, payload);
  try {
    const upcoming = await ask("season.get");
    assert.deepEqual(
      [upcoming.phase, upcoming.startsAtMs, upcoming.endsAtMs, upcoming.now],
      ["upcoming", start, start + DAY, now],
    );
    quests(player, 2);
    session.profile.addItem(worldOf(player).gd, "bag", "leafstone", 1);
    assert.equal((await ask("season.unlockPremium")).reason, "NOT_ACTIVE");
    assert.equal((await ask("season.get")).xp, 0);
    assert.equal(player.inbox["season.xp"], undefined, "no exp before the start");

    now = start;
    quests(player, 2);
    assert.equal((await ask("season.unlockPremium")).ok, true);
    const active = await ask("season.get");
    assert.deepEqual([active.phase, active.xp, active.level, active.premium], ["active", 200, 2, true]);

    now = start + DAY;
    quests(player, 1);
    const ended = await ask("season.get");
    assert.deepEqual([ended.phase, ended.xp, ended.claimable], ["ended", 200, 4]);
    // claimOnEnd off: the player still claims by hand until the next season.
    assert.equal((await ask("season.claim", { level: 1, track: "free" })).ok, true);
    const all = await ask("season.claimAll");
    assert.deepEqual(all.claimed.length, 3);
    assert.equal(player.inbox["season.settled"], undefined);
  } finally {
    seasonClock.now = () => Date.now();
    await leaveRoom(player);
    useConfig(null);
  }
});

test("season: at its end, unclaimed rewards are delivered to the bag and the rest by mail, once", async () => {
  const end = Date.now() + HOUR;
  let now = end - HOUR;
  seasonClock.now = () => now;
  useConfig({ ...CONFIG, endsAt: iso(end), endMail: { subject: "Season t1 rewards" } });
  const player = await newPlayer("Sea_End");
  const world = worldOf(player);
  const session = sessionOf(player);
  const character = session.profile.character;
  const ask = (type: string, payload: object = {}) => player.room.request(type, payload);
  try {
    quests(player, 4);
    session.profile.addItem(world.gd, "bag", "leafstone", 1);
    assert.equal((await ask("season.unlockPremium")).ok, true);
    assert.equal((await ask("season.claim", { level: 1, track: "free" })).ok, true);
    character.inventorySlots = session.profile.usedSlots(world.gd, "bag");
    const gold = character.gold;

    now = end;
    await until(() => (player.inbox["season.settled"] ?? []).length > 0);
    const settled = player.inbox["season.settled"][0];
    assert.deepEqual(keysOf(settled), sorted(fixture.shapes.settled));
    assert.deepEqual(settled, { seasonId: "t1", rewards: 6, pending: 0 });
    assert.equal(character.gold, gold + 700);
    assert.equal(session.profile.count("bag", "potion"), 7, "the stackable potions fit");
    await until(() => (player.inbox[S2C.MailNew] ?? []).some((mail: any) => mail.subject === "Season t1 rewards"));
    const box = await ask(Req.MailList);
    const mail = box.mails.find((entry: any) => entry.subject === "Season t1 rewards");
    assert.deepEqual(
      [mail.kind, mail.from, mail.gold, mail.items],
      [
        "system",
        "Season Pass",
        0,
        [
          { itemId: "greatball", quantity: 2 },
          { itemId: "power_band", quantity: 1 },
          { itemId: "revive", quantity: 1 },
        ],
      ],
    );

    const status = await ask("season.get");
    assert.deepEqual(keysOf(status.notice), sorted(fixture.shapes.notice));
    assert.deepEqual(status.notice, {
      seasonId: "t1",
      rewards: 6,
      gold: 700,
      items: [{ itemId: "potion", quantity: 2 }],
      tamerExp: 150,
      mailed: {
        gold: 0,
        items: [
          { itemId: "greatball", quantity: 2 },
          { itemId: "power_band", quantity: 1 },
          { itemId: "revive", quantity: 1 },
        ],
      },
      pending: 0,
    });
    assert.deepEqual(
      [status.phase, status.claimable, status.pending, status.claimedFree, status.claimedPremium],
      ["ended", 0, 0, [1, 2, 4], [1, 2, 3, 4]],
    );
    assert.equal((await ask("season.get")).notice, null, "shown once");
    quests(player, 1);
    assert.equal((await ask("season.get")).xp, 400, "no exp after the end");
    assert.equal(player.inbox["season.settled"].length, 1, "settled once");
  } finally {
    seasonClock.now = () => Date.now();
    await leaveRoom(player);
    useConfig(null);
  }
});

test("season: without a mailbox, end rewards that do not fit wait in the state until the bag has room", async () => {
  const end = Date.now() + HOUR;
  let now = end - HOUR;
  seasonClock.now = () => now;
  useConfig({ ...CONFIG, endsAt: iso(end) });
  const player = await newPlayer("Sea_Wait");
  const world = worldOf(player);
  const session = sessionOf(player);
  const character = session.profile.character;
  const features = world.cfg.features;
  const ask = (type: string, payload: object = {}) => player.room.request(type, payload);
  try {
    features.mail = false;
    quests(player, 1);
    session.profile.addItem(world.gd, "bag", "leafstone", 1);
    assert.equal((await ask("season.unlockPremium")).ok, true);
    character.inventorySlots = session.profile.usedSlots(world.gd, "bag");
    const gold = character.gold;

    now = end;
    await until(() => (player.inbox["season.settled"] ?? []).length > 0);
    assert.deepEqual(player.inbox["season.settled"][0], { seasonId: "t1", rewards: 1, pending: 1 });
    assert.equal(character.gold, gold + 100, "the gold of level 1 fit");
    assert.deepEqual(character.moduleData.season.pending, [
      {
        seasonId: "t1",
        level: 1,
        track: "premium",
        gold: 0,
        items: [{ itemId: "greatball", quantity: 2 }],
        tamerExp: 0,
      },
    ]);
    const waiting = await ask("season.get");
    assert.deepEqual(
      [waiting.pending, waiting.notice.rewards, waiting.notice.gold, waiting.notice.pending],
      [1, 1, 100, 1],
    );

    character.inventorySlots += 1;
    const paid = await ask("season.get");
    assert.deepEqual(
      [paid.pending, paid.notice.rewards, paid.notice.items, paid.notice.mailed, paid.notice.pending],
      [0, 1, [{ itemId: "greatball", quantity: 2 }], null, 0],
    );
    assert.equal(session.profile.count("bag", "greatball"), 2);
    assert.equal(character.moduleData.season.pending, undefined);
    assert.equal(player.inbox["season.settled"].length, 2);
  } finally {
    features.mail = true;
    seasonClock.now = () => Date.now();
    await leaveRoom(player);
    useConfig(null);
  }
});

test("season: a new seasonId starts over (exp, claims, premium), queued rewards stay; off when disabled", async () => {
  useConfig(CONFIG);
  const player = await newPlayer("Sea_Roll");
  const session = sessionOf(player);
  try {
    quests(player, 2);
    session.profile.addItem(worldOf(player).gd, "bag", "leafstone", 1);
    assert.equal((await player.room.request("season.unlockPremium", {})).ok, true);
    assert.equal((await player.room.request("season.claim", { level: 1, track: "free" })).ok, true);
    // An earlier season's reward still waiting for room (saved with the character when it leaves).
    session.profile.character.moduleData.season.pending = [
      { seasonId: "t0", level: 3, track: "free", gold: 25, items: [], tamerExp: 0 },
    ];
    await leaveRoom(player);

    useConfig({ ...CONFIG, seasonId: "t2", name: "Next Season" });
    const back = await rejoin(player);
    const status = await back.room.request("season.get", {});
    assert.deepEqual(
      [status.seasonId, status.name, status.xp, status.premium, status.claimedFree, status.claimedPremium],
      ["t2", "Next Season", 0, false, [], []],
    );
    assert.deepEqual([status.notice.seasonId, status.notice.rewards, status.notice.gold], ["t0", 1, 25]);
    await leaveRoom(back);

    useConfig({ ...CONFIG, enabled: false });
    const off = await rejoin(player);
    const room = colyseus.getRoomById(off.room.roomId) as any;
    assert.equal(room.requestTypes.has("season.get"), false, "no season requests");
    assert.equal(room.requestTypes.has("killStreak.get"), true);
    await leaveRoom(off);
  } finally {
    useConfig(null);
  }
});
