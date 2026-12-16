import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { gameData, loadGameData, setGameData } from "../src/config/catalog.js";
import { checkModuleConfigs } from "../src/modules/extensions/world-module.js";
import { dayIndex, weekIndex } from "../src/domain/rules/ProgressRules.js";
import { hashSeed, seededRng } from "../src/domain/rules/Rng.js";
import { Req } from "../src/modules/world/protocol.js";
import {
  MISSIONS_PROGRESS,
  missionMatches,
  missionSeed,
  missionsModule,
  missionsRuntime,
  pickMissions,
} from "../src/game-modules/missions.js";
import { bootServer, newPlayer, until, wait } from "./_helpers.js";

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

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const schema = missionsModule.config!;
const worldOf = (player: any) => (colyseus.getRoomById(player.room.roomId) as any).world;
const sessionOf = (player: any) => worldOf(player).sessions.get(player.room.sessionId);
const pushesOf = (player: any): any[] => player.inbox[MISSIONS_PROGRESS] ?? [];
const idsOf = (list: any[]) => list.map(mission => mission.id);
const keysOf = (reply: object) =>
  Object.keys(reply)
    .filter(key => key !== "ok")
    .sort();

/** Leaves and waits until the room is gone, so the next player opens a new one (the module reads its config again). */
async function leaveRoom(player: any) {
  const roomId = player.room.roomId;
  await player.room.leave();
  await until(() => !colyseus.getRoomById(roomId));
}

/** Reply and push shapes: the same lists are checked against the offline twin (Harness MissionsModuleTests). */
const STATUS_KEYS = ["claimable", "daily", "full", "now", "weekly"];
const PERIOD_KEYS = ["index", "milestones", "missions", "points", "resetsAt"];
const MISSION_KEYS = [
  "claimed",
  "completed",
  "element",
  "id",
  "itemId",
  "kind",
  "period",
  "points",
  "progress",
  "rarity",
  "reward",
  "target",
  "title",
];
const MILESTONE_KEYS = ["claimed", "index", "points", "reached", "reward"];
const CLAIM_KEYS = ["gold", "id", "items", "period", "points", "status", "tamerExp"];
const CHEST_KEYS = ["gold", "index", "items", "period", "status", "tamerExp"];

/** A mission with only id and kind, as parsed (same literal in the C# harness). */
const MINIMAL_MISSION = {
  id: "m1",
  kind: "heal",
  target: 1,
  points: 10,
  weight: 1,
  minLevel: 1,
  element: "",
  rarity: "",
  itemId: "",
  title: "",
  reward: { gold: 0, items: [], tamerExp: 0 },
};

test("missions: defaults are inert; a minimal mission and chest get the documented defaults", () => {
  assert.deepEqual(schema.parse({}), {
    dailyCount: 5,
    weeklyCount: 3,
    weekStartsOn: 1,
    daily: [],
    weekly: [],
    dailyMilestones: [],
    weeklyMilestones: [],
  });
  const parsed = schema.parse({ daily: [{ id: "m1", kind: "heal" }], weeklyMilestones: [{ points: 5 }] });
  assert.deepEqual(parsed.daily[0], MINIMAL_MISSION);
  assert.deepEqual(parsed.weeklyMilestones[0], { points: 5, reward: { gold: 0, items: [], tamerExp: 0 } });
  const again = schema.parse({ daily: [{ id: "m1", kind: "heal" }] });
  assert.notEqual(again.daily[0].reward, parsed.daily[0].reward, "default rewards are not shared");
  assert.equal(schema.safeParse({ daily: [{ id: "m 1", kind: "heal" }] }).success, false, "id characters");
  assert.equal(schema.safeParse({ daily: [{ id: "m1", kind: "fly" }] }).success, false, "unknown kind");
  assert.equal(schema.safeParse({ weekStartsOn: 7 }).success, false, "0 Sunday … 6 Saturday");
});

test("missions: the boot check reports duplicate ids, unknown filters and items, filters a kind does not use", () => {
  const gd = gameData();
  const config = schema.parse({
    daily: [
      { id: "dup", kind: "defeat", element: "FIRE", rarity: "Rare" },
      { id: "dup", kind: "heal" },
      { id: "bad_el", kind: "capture", element: "plasma" },
      { id: "bad_rar", kind: "dexNew", rarity: "Mythic" },
      { id: "bad_item", kind: "useItem", itemId: "nope" },
      { id: "wrong_kind", kind: "heal", element: "fire", rarity: "Rare", itemId: "potion" },
      { id: "bad_reward", kind: "shopBuy", itemId: "potion", reward: { items: [{ itemId: "nope" }] } },
    ],
    weekly: [{ id: "w_ok", kind: "castSkills", element: "water" }],
    weeklyMilestones: [{ points: 10, reward: { items: [{ itemId: "ghost" }] } }],
  });
  assert.deepEqual(missionsModule.validate!(config, gd), [
    "daily[1] 'dup': duplicate mission id",
    "daily[2] 'bad_el': unknown element 'plasma'",
    "daily[3] 'bad_rar': unknown rarity 'Mythic'",
    "daily[4] 'bad_item': unknown item 'nope'",
    "daily[5] 'wrong_kind': kind heal has no element filter",
    "daily[5] 'wrong_kind': kind heal has no rarity filter",
    "daily[5] 'wrong_kind': kind heal has no item filter",
    "daily[6] 'bad_reward': unknown item 'nope'",
    "weeklyMilestones[0]: unknown item 'ghost'",
  ]);
  const modules = gd.config.modules;
  try {
    modules.missions = { daily: [{ id: "a", kind: "heal" }], weekly: [{ id: "a", kind: "heal" }] };
    assert.deepEqual(checkModuleConfigs(gd), ["config.modules.missions: weekly[0] 'a': duplicate mission id"]);
    modules.missions = { dailyCount: -1 };
    assert.match(checkModuleConfigs(gd).join(";"), /config\.modules\.missions\.dailyCount/);
    modules.missions = { enabled: false, dailyCount: -1 };
    assert.deepEqual(checkModuleConfigs(gd), [], "off: not checked");
  } finally {
    delete modules.missions;
  }
});

/** The CONTENT_SPEC pools (ids of the Unity asset's defaults): only id, weight and minLevel matter to the picks. */
const pick = (id: string, weight = 1, minLevel = 1) => ({ id, weight, minLevel });
const SPEC_DAILY = [
  pick("daily_defeat_10"),
  pick("daily_defeat_25"),
  pick("daily_capture_1"),
  pick("daily_capture_3"),
  pick("daily_skills_20"),
  pick("daily_heal_1"),
  pick("daily_gift_1"),
  pick("daily_quest_1"),
  pick("daily_evolve_1", 1, 10),
  pick("daily_shop_1"),
  pick("daily_items_3"),
  pick("daily_dex_1"),
];
const SPEC_WEEKLY = [
  pick("weekly_defeat_150"),
  pick("weekly_capture_15"),
  pick("weekly_quest_5"),
  pick("weekly_evolve_2", 1, 10),
];
const WEIGHTED = [pick("m_d", 2.5), pick("m_a", 5), pick("m_b", 0), pick("m_c", 1)];

test("missions: picks are weighted, never repeat, follow the level and the seed (same cases as the harness)", () => {
  const cases: [typeof SPEC_DAILY, number, number, string, string[]][] = [
    [
      SPEC_DAILY,
      5,
      1,
      missionSeed("daily", 20412, 1),
      ["daily_defeat_10", "daily_shop_1", "daily_capture_3", "daily_dex_1", "daily_defeat_25"],
    ],
    [
      SPEC_DAILY,
      5,
      12,
      missionSeed("daily", 20412, 1),
      ["daily_defeat_25", "daily_shop_1", "daily_capture_3", "daily_evolve_1", "daily_defeat_10"],
    ],
    [
      SPEC_DAILY,
      5,
      12,
      missionSeed("daily", 20413, 1),
      ["daily_dex_1", "daily_heal_1", "daily_capture_3", "daily_capture_1", "daily_defeat_25"],
    ],
    [
      SPEC_DAILY,
      5,
      12,
      missionSeed("daily", 20412, 2),
      ["daily_gift_1", "daily_items_3", "daily_defeat_10", "daily_skills_20", "daily_dex_1"],
    ],
    [SPEC_WEEKLY, 3, 1, missionSeed("weekly", 2916, 7), ["weekly_quest_5", "weekly_capture_15", "weekly_defeat_150"]],
    [WEIGHTED, 4, 1, "missions:test:weights", ["m_d", "m_c", "m_a"]],
    [SPEC_DAILY, 0, 1, "missions:test:none", []],
  ];
  for (const [pool, count, level, seed, want] of cases) {
    assert.deepEqual(idsOf(pickMissions(pool, count, level, seededRng(hashSeed(seed)))), want, seed);
    const reversed = [...pool].reverse();
    assert.deepEqual(idsOf(pickMissions(reversed, count, level, seededRng(hashSeed(seed)))), want, "pool order");
  }
  assert.equal(missionSeed("weekly", 2916, 7), "missions:weekly:2916:7");
  assert.deepEqual(idsOf(pickMissions(SPEC_WEEKLY, 9, 1, seededRng(1))).sort(), [
    "weekly_capture_15",
    "weekly_defeat_150",
    "weekly_quest_5",
  ]);
});

test("missions: filters match the species' elements and rarity, the skill's element and the item", () => {
  const gd = gameData();
  const fire = gd.species.get(1)!; // Flarepup: fire, Uncommon
  const moss = gd.species.get(10)!; // Mossbun: grass, Common
  const mission = (kind: any, filters: { element?: string; rarity?: string; itemId?: string }) => ({
    kind,
    element: filters.element ?? "",
    rarity: filters.rarity ?? "",
    itemId: filters.itemId ?? "",
  });
  const cases: [ReturnType<typeof mission>, object, boolean][] = [
    [mission("defeat", { element: "FIRE" }), { species: fire }, true],
    [mission("defeat", { element: "water" }), { species: fire }, false],
    [mission("capture", { rarity: "Common" }), { species: moss }, true],
    [mission("capture", { rarity: "Common" }), { species: fire }, false],
    [mission("evolve", { element: "grass", rarity: "Common" }), { species: moss }, true],
    [mission("dexNew", { element: "grass" }), {}, false],
    [mission("castSkills", { element: "Fire" }), { skillElement: "fire" }, true],
    [mission("castSkills", { element: "fire" }), { skillElement: null }, false],
    [mission("useItem", { itemId: "potion" }), { itemId: "potion" }, true],
    [mission("shopBuy", { itemId: "potion" }), { itemId: "ether" }, false],
    [mission("heal", { element: "fire", rarity: "Rare", itemId: "potion" }), {}, true],
    [mission("castSkills", { rarity: "Rare" }), { skillElement: "fire" }, true],
  ];
  cases.forEach(([filters, subject, want], i) => assert.equal(missionMatches(filters, subject), want, `case ${i}`));
});

test("missions: picked per day and week, counted by game events, claimed for points, rewards, chests", async () => {
  const gd = gameData();
  gd.config.modules.missions = {
    dailyCount: 10,
    weeklyCount: 2,
    daily: [
      { id: "d_defeat", kind: "defeat", target: 2, points: 10, title: "Defeat {target} wild monsters" },
      { id: "d_capture", kind: "capture", points: 20 },
      { id: "d_skills", kind: "castSkills", target: 2, points: 5 },
      { id: "d_heal", kind: "heal", points: 5, reward: { gold: 40 } },
      { id: "d_gift", kind: "claimDaily", points: 10 },
      { id: "d_quest", kind: "completeQuest", points: 20 },
      { id: "d_evolve", kind: "evolve", points: 30 },
      { id: "d_shop", kind: "shopBuy", target: 3, points: 10, itemId: "captureball" },
      {
        id: "d_item",
        kind: "useItem",
        points: 10,
        itemId: "potion",
        reward: { items: [{ itemId: "ether", quantity: 2 }], tamerExp: 150 },
      },
      { id: "d_dex", kind: "dexNew", points: 25 },
      { id: "d_locked", kind: "heal", minLevel: 30 },
    ],
    weekly: [
      { id: "w_defeat", kind: "defeat", target: 3, points: 60, element: "fire" },
      { id: "w_capture", kind: "capture", target: 2, points: 80, rarity: "Common" },
    ],
    dailyMilestones: [
      { points: 20, reward: { gold: 100 } },
      { points: 60, reward: { items: [{ itemId: "stinger", quantity: 2 }] } },
    ],
    weeklyMilestones: [{ points: 60, reward: { gold: 500 } }],
  };
  assert.deepEqual(checkModuleConfigs(gd), []);
  const player = await newPlayer("Mis_Play", 1);
  const world = worldOf(player);
  const session = sessionOf(player);
  // Many requests in a row: the per-session rate limit is not what this test is about.
  session.limiter = { allow: () => true };
  const character = session.profile.character;
  const earned: any[] = [];
  const gained: string[] = [];
  const stops = [
    world.events.on("missionPoints", (event: any) => earned.push(event)),
    world.events.on("itemsGained", (event: any) => gained.push(event.source)),
  ];
  const ask = (type: string, msg: object = {}) => player.room.request(type, msg);
  const must = async (type: string, msg: object = {}) => {
    const reply = await ask(type, msg);
    assert.equal(reply.ok, true, `${type}: ${JSON.stringify(reply)}`);
    return reply;
  };
  const pushes = () => pushesOf(player).length;
  const lastPush = () => pushesOf(player).at(-1);
  const progressOf = (list: any[]) => list.map(mission => [mission.id, mission.progress, mission.completed]);
  const fire = world.gd.species.get(1); // fire, Uncommon
  const moss = world.gd.species.get(10); // grass, Common
  const defeat = (species: unknown) =>
    world.events.emit("rewarded", { s: session, wild: { species }, petExp: 0, tamerExp: 0, gold: 0 });
  try {
    // First look: the day's and the week's picks (every eligible one here), also pushed whole.
    const before = Date.now();
    const status = await must("missions.get");
    assert.deepEqual(keysOf(status), STATUS_KEYS);
    assert.equal(status.full, true);
    assert.ok(status.now >= before && status.now <= Date.now());
    assert.equal(status.claimable, 0);
    assert.deepEqual(keysOf(status.daily), PERIOD_KEYS);
    assert.deepEqual(idsOf(status.daily.missions).sort(), [
      "d_capture",
      "d_defeat",
      "d_dex",
      "d_evolve",
      "d_gift",
      "d_heal",
      "d_item",
      "d_quest",
      "d_shop",
      "d_skills",
    ]);
    assert.deepEqual(idsOf(status.weekly.missions).sort(), ["w_capture", "w_defeat"]);
    assert.equal(status.daily.index, dayIndex(status.now, 0));
    assert.equal(status.weekly.index, weekIndex(status.now, 0, 1));
    assert.equal(status.daily.resetsAt, (status.daily.index + 1) * DAY);
    assert.ok(status.weekly.resetsAt > status.now && status.weekly.resetsAt <= status.now + 7 * DAY);
    assert.equal(new Date(status.weekly.resetsAt).getUTCDay(), 1, "weeks start on Monday");
    const first = status.daily.missions.find((mission: any) => mission.id === "d_defeat");
    assert.deepEqual(Object.keys(first).sort(), MISSION_KEYS);
    assert.deepEqual(first, {
      id: "d_defeat",
      period: "daily",
      kind: "defeat",
      title: "Defeat {target} wild monsters",
      target: 2,
      progress: 0,
      points: 10,
      element: "",
      rarity: "",
      itemId: "",
      reward: { gold: 0, items: [], tamerExp: 0 },
      completed: false,
      claimed: false,
    });
    assert.deepEqual(Object.keys(status.daily.milestones[0]).sort(), MILESTONE_KEYS);
    assert.deepEqual(status.daily.milestones, [
      { index: 0, points: 20, reward: { gold: 100, items: [], tamerExp: 0 }, reached: false, claimed: false },
      {
        index: 1,
        points: 60,
        reward: { gold: 0, items: [{ itemId: "stinger", quantity: 2 }], tamerExp: 0 },
        reached: false,
        claimed: false,
      },
    ]);
    await until(() => pushesOf(player).some(push => push.full));

    assert.deepEqual(await ask("missions.claim", { id: "d_defeat" }), { ok: false, reason: "NOT_REACHED" });
    assert.deepEqual(await ask("missions.claim", { id: 5 }), { ok: false, reason: "INVALID" });
    assert.deepEqual(await ask("missions.claim", { id: "nope" }), { ok: false, reason: "UNKNOWN_MISSION" });
    assert.deepEqual(await ask("missions.claim", { id: "d_locked" }), { ok: false, reason: "UNKNOWN_MISSION" });

    // Defeats: the daily one counts any species, the weekly one only fire ones. Each change is pushed.
    let seen = pushes();
    defeat(fire);
    await until(() => pushes() > seen);
    assert.equal(lastPush().full, false);
    assert.deepEqual(keysOf(lastPush()), STATUS_KEYS);
    assert.deepEqual(progressOf(lastPush().daily.missions), [["d_defeat", 1, false]]);
    assert.deepEqual(progressOf(lastPush().weekly.missions), [["w_defeat", 1, false]]);
    seen = pushes();
    defeat(moss);
    await until(() => pushes() > seen);
    assert.deepEqual(progressOf(lastPush().daily.missions), [["d_defeat", 2, true]]);
    assert.deepEqual(lastPush().weekly.missions, []);
    assert.equal(lastPush().claimable, 1);

    // Captures (the weekly one wants Common pets), a quest, skills (not basic attacks, not wild casters).
    seen = pushes();
    world.events.emit("captured", { s: session, wild: { species: moss }, pet: null });
    await until(() => pushes() > seen);
    assert.deepEqual(progressOf(lastPush().daily.missions), [["d_capture", 1, true]]);
    assert.deepEqual(progressOf(lastPush().weekly.missions), [["w_capture", 1, false]]);
    seen = pushes();
    world.events.emit("captured", { s: session, wild: { species: fire }, pet: null });
    world.events.emit("questCompleted", { s: session, questId: "q_first_steps" });
    await until(() => pushes() > seen);
    assert.deepEqual(idsOf(lastPush().daily.missions), ["d_quest"]);
    assert.equal(pushes(), seen + 1, "an Uncommon capture counted nothing");
    seen = pushes();
    const pet = { kind: "pet", owner: session };
    world.events.emit("skillCast", { caster: pet, skillId: "bite", targetId: null });
    world.events.emit("skillCast", { caster: { kind: "wild" }, skillId: "ember", targetId: null });
    world.events.emit("skillCast", { caster: pet, skillId: "ember", targetId: null });
    world.events.emit("skillCast", { caster: pet, skillId: "water_jet", targetId: null });
    await until(() => pushes() >= seen + 2);
    assert.deepEqual(
      pushesOf(player)
        .slice(seen)
        .map(push => progressOf(push.daily.missions)),
      [[["d_skills", 1, false]], [["d_skills", 2, true]]],
    );

    // The real requests: healer, daily gift, an evolution (a new dex entry too), shop purchases, a potion.
    session.tamer.x = 5;
    session.tamer.z = 5;
    world.moved(session.tamer);
    await must(Req.Heal, { healerId: "center" });
    await must(Req.DailyClaim);
    const starter = session.profile.party()[0];
    starter.level = 16;
    await must(Req.PetEvolve, { petUid: starter.id, toSpeciesId: 4 });
    session.tamer.x = -5;
    session.tamer.z = 4;
    world.moved(session.tamer);
    character.gold = 1000;
    await must(Req.ShopBuy, { shopId: "mart", itemId: "captureball", quantity: 2 });
    await must(Req.ShopBuy, { shopId: "mart", itemId: "potion", quantity: 1 });
    await must(Req.ShopBuy, { shopId: "mart", itemId: "captureball", quantity: 5 });
    starter.hp = 1;
    await must(Req.UseItem, { itemId: "potion", petUid: starter.id });
    const done = await must("missions.get");
    assert.deepEqual(
      Object.fromEntries(
        done.daily.missions.map((mission: any) => [mission.id, `${mission.progress}/${mission.target}`]),
      ),
      {
        d_defeat: "2/2",
        d_capture: "1/1",
        d_skills: "2/2",
        d_heal: "1/1",
        d_gift: "1/1",
        d_quest: "1/1",
        d_evolve: "1/1",
        d_shop: "3/3",
        d_item: "1/1",
        d_dex: "1/1",
      },
    );
    assert.equal(done.claimable, 10);

    // Claims: points (and missionPoints for the season pass), the mission's own reward.
    const claimed = await must("missions.claim", { id: "d_defeat" });
    assert.deepEqual(keysOf(claimed), CLAIM_KEYS);
    assert.deepEqual(
      [claimed.id, claimed.period, claimed.points, claimed.gold, claimed.items, claimed.tamerExp],
      ["d_defeat", "daily", 10, 0, [], 0],
    );
    assert.deepEqual([claimed.status.full, claimed.status.daily.points, claimed.status.claimable], [true, 10, 9]);
    assert.deepEqual(
      earned.map(event => [event.s === session, event.points, event.source]),
      [[true, 10, "missions:d_defeat"]],
    );
    await until(() =>
      pushesOf(player).some(push => !push.full && push.daily.points === 10 && push.daily.missions[0]?.claimed),
    );
    assert.deepEqual(await ask("missions.claim", { id: "d_defeat" }), { ok: false, reason: "ALREADY_CLAIMED" });
    const gold = character.gold;
    const healed = await must("missions.claim", { id: "d_heal" });
    assert.deepEqual([healed.points, healed.gold, healed.items, healed.tamerExp], [5, 40, [], 0]);
    assert.equal(character.gold, gold + 40);
    const ethers = session.profile.count("bag", "ether");
    const used = await must("missions.claim", { id: "d_item" });
    assert.deepEqual([used.gold, used.items, used.tamerExp], [0, [{ itemId: "ether", quantity: 2 }], 150]);
    assert.equal(session.profile.count("bag", "ether"), ethers + 2);
    assert.equal(character.level, 2, "150 tamer exp");
    assert.deepEqual(
      gained.filter(source => source.startsWith("missions:")),
      ["missions:d_item"],
    );

    // Chests: 25 points open the first one.
    assert.deepEqual(await ask("missions.claimMilestone", { index: 1 }), { ok: false, reason: "NOT_REACHED" });
    assert.deepEqual(await ask("missions.claimMilestone", { index: 9 }), { ok: false, reason: "INVALID" });
    assert.deepEqual(await ask("missions.claimMilestone", { index: "0" }), { ok: false, reason: "INVALID" });
    assert.deepEqual(await ask("missions.claimMilestone", { index: 0, period: "monthly" }), {
      ok: false,
      reason: "INVALID",
    });
    const chest = await must("missions.claimMilestone", { index: 0 });
    assert.deepEqual(keysOf(chest), CHEST_KEYS);
    assert.deepEqual([chest.index, chest.period, chest.gold, chest.items, chest.tamerExp], [0, "daily", 100, [], 0]);
    assert.deepEqual(
      chest.status.daily.milestones.map((entry: any) => [entry.reached, entry.claimed]),
      [
        [true, true],
        [false, false],
      ],
    );
    assert.deepEqual(await ask("missions.claimMilestone", { index: 0 }), { ok: false, reason: "ALREADY_CLAIMED" });
    for (const id of ["d_capture", "d_skills", "d_gift", "d_quest"]) await must("missions.claim", { id });

    // 80 points: the second chest, all or nothing when the bag is full.
    const slots = character.inventorySlots;
    character.inventorySlots = session.profile.usedSlots(world.gd, "bag");
    assert.deepEqual(await ask("missions.claimMilestone", { index: 1 }), { ok: false, reason: "CONTAINER_FULL" });
    assert.equal((await must("missions.get")).daily.milestones[1].claimed, false);
    character.inventorySlots = slots;
    const second = await must("missions.claimMilestone", { index: 1, period: "daily" });
    assert.deepEqual(second.items, [{ itemId: "stinger", quantity: 2 }]);

    // The week: its own points and chests.
    defeat(fire);
    defeat(fire);
    await until(() =>
      pushesOf(player).some(push =>
        push.weekly.missions.some((entry: any) => entry.id === "w_defeat" && entry.completed),
      ),
    );
    const weekly = await must("missions.claim", { id: "w_defeat" });
    assert.deepEqual(
      [weekly.period, weekly.points, weekly.status.weekly.points, weekly.status.daily.points],
      ["weekly", 60, 60, 80],
    );
    const weekChest = await must("missions.claimMilestone", { index: 0, period: "weekly" });
    assert.deepEqual([weekChest.period, weekChest.gold, weekChest.status.claimable], ["weekly", 500, 3]);
    assert.deepEqual(
      earned.map(event => event.source),
      [
        "missions:d_defeat",
        "missions:d_heal",
        "missions:d_item",
        "missions:d_capture",
        "missions:d_skills",
        "missions:d_gift",
        "missions:d_quest",
        "missions:w_defeat",
      ],
    );

    // Saved with the character (the claims answer saveNow).
    const saved = character.moduleData.missions;
    assert.deepEqual([saved.daily.points, saved.daily.milestones, saved.weekly.points], [80, [0, 1], 60]);
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: character.id });
    const stored = row.moduleData.missions as any;
    assert.deepEqual([stored.weekly.points, stored.weekly.milestones], [60, [0]]);
    assert.equal(stored.daily.missions.find((entry: any) => entry.id === "d_quest").claimed, true);
  } finally {
    stops.forEach(stop => stop());
    delete gd.config.modules.missions;
    await leaveRoom(player);
  }
});

test("missions: the reset check pushes a new day (points and chests cleared) and a new week", async () => {
  const gd = gameData();
  gd.config.modules.missions = {
    daily: [{ id: "r_quest", kind: "completeQuest", points: 25 }],
    weekly: [{ id: "r_week", kind: "completeQuest", target: 5, points: 60 }],
    dailyMilestones: [{ points: 20, reward: { gold: 10 } }],
  };
  const runtime = { ...missionsRuntime };
  let clock = Date.UTC(2026, 10, 24, 10); // a Tuesday, 10:00 UTC
  missionsRuntime.now = () => clock;
  missionsRuntime.resetCheckMs = 100;
  const player = await newPlayer("Mis_Reset");
  const world = worldOf(player);
  const session = sessionOf(player);
  const must = async (type: string, msg: object = {}) => {
    const reply = await player.room.request(type, msg);
    assert.equal(reply.ok, true, `${type}: ${JSON.stringify(reply)}`);
    return reply;
  };
  const fullAfter = (seen: number) =>
    pushesOf(player)
      .slice(seen)
      .filter(push => push.full);
  try {
    const first = await must("missions.get");
    const day = dayIndex(clock, 0);
    const week = weekIndex(clock, 0, 1);
    assert.deepEqual([first.daily.index, first.weekly.index], [day, week]);
    assert.equal(first.daily.resetsAt, Date.UTC(2026, 10, 25));
    assert.equal(first.weekly.resetsAt, Date.UTC(2026, 10, 30), "next Monday 00:00 UTC");
    world.events.emit("questCompleted", { s: session, questId: "q_first_steps" });
    await must("missions.claim", { id: "r_quest" });
    await must("missions.claimMilestone", { index: 0 });

    // Wednesday: the new day is pushed once; the week goes on.
    let seen = pushesOf(player).length;
    clock += DAY;
    await until(() => fullAfter(seen).length > 0);
    const wednesday = fullAfter(seen)[0];
    assert.deepEqual(
      [wednesday.daily.index, wednesday.daily.points, wednesday.daily.resetsAt],
      [day + 1, 0, Date.UTC(2026, 10, 26)],
    );
    assert.deepEqual(
      wednesday.daily.missions.map((entry: any) => [entry.id, entry.progress, entry.claimed]),
      [["r_quest", 0, false]],
    );
    assert.deepEqual(
      wednesday.daily.milestones.map((entry: any) => entry.claimed),
      [false],
    );
    assert.deepEqual([wednesday.weekly.index, wednesday.weekly.missions[0].progress], [week, 1]);
    await wait(350);
    assert.equal(fullAfter(seen).length, 1, "pushed once");

    // Monday 00:00 UTC: a new week (and a new day).
    seen = pushesOf(player).length;
    clock = Date.UTC(2026, 10, 30, 0, 0, 1);
    await until(() => fullAfter(seen).length > 0);
    const monday = fullAfter(seen)[0];
    assert.deepEqual(
      [monday.daily.index, monday.weekly.index, monday.weekly.points, monday.weekly.missions[0].progress],
      [dayIndex(clock, 0), week + 1, 0, 0],
    );
    assert.equal(monday.weekly.resetsAt, Date.UTC(2026, 11, 7));
  } finally {
    Object.assign(missionsRuntime, runtime);
    delete gd.config.modules.missions;
    await leaveRoom(player);
  }
});

test("missions: a save from an earlier day resets on the next event; a clock going back keeps the day", async () => {
  const gd = gameData();
  gd.config.modules.missions = {
    daily: [{ id: "l_quest", kind: "completeQuest", points: 25 }],
    weekly: [{ id: "l_week", kind: "completeQuest", target: 5, points: 60 }],
  };
  const runtime = { ...missionsRuntime };
  let clock = Date.UTC(2026, 10, 26, 12);
  missionsRuntime.now = () => clock;
  const player = await newPlayer("Mis_Lazy");
  const world = worldOf(player);
  const session = sessionOf(player);
  const quest = () => world.events.emit("questCompleted", { s: session, questId: "q_first_steps" });
  try {
    quest();
    await until(() => pushesOf(player).some(push => push.full));
    const saved = session.profile.character.moduleData.missions;
    assert.deepEqual([saved.daily.missions[0].progress, saved.weekly.missions[0].progress], [1, 1]);
    // Yesterday's save (as if the tamer played yesterday): the next event starts today first.
    saved.daily.index -= 1;
    saved.daily.points = 99;
    saved.weekly.index -= 1;
    const seen = pushesOf(player).length;
    quest();
    await until(() => pushesOf(player).length > seen);
    const push = pushesOf(player).at(-1);
    assert.equal(push.full, true);
    assert.deepEqual(
      [push.daily.index, push.daily.points, push.daily.missions[0].progress, push.weekly.missions[0].progress],
      [dayIndex(clock, 0), 0, 1, 1],
    );
    clock -= 3 * DAY;
    const back = await player.room.request("missions.get", {});
    assert.deepEqual([back.daily.index, back.daily.missions[0].progress], [dayIndex(Date.UTC(2026, 10, 26), 0), 1]);
  } finally {
    Object.assign(missionsRuntime, runtime);
    delete gd.config.modules.missions;
    await leaveRoom(player);
  }
});

test("missions: enabled false registers nothing; without missions the save is never touched", async () => {
  const gd = gameData();
  gd.config.modules.missions = { enabled: false, daily: [{ id: "x1", kind: "heal" }] };
  const off = await newPlayer("Mis_Off");
  try {
    const room = colyseus.getRoomById(off.room.roomId) as any;
    assert.equal(room.requestTypes.has("missions.get"), false);
    assert.equal(room.requestTypes.has("missions.claim"), false);
  } finally {
    delete gd.config.modules.missions;
    await leaveRoom(off);
  }
  const none = await newPlayer("Mis_None");
  try {
    const world = worldOf(none);
    const session = sessionOf(none);
    world.events.emit("rewarded", {
      s: session,
      wild: { species: world.gd.species.get(1) },
      petExp: 0,
      tamerExp: 0,
      gold: 0,
    });
    world.events.emit("healed", { s: session, healerId: "center" });
    assert.equal(session.profile.character.moduleData.missions, undefined);
    const empty = await none.room.request("missions.get", {});
    assert.deepEqual(
      [empty.ok, empty.daily.missions, empty.weekly.missions, empty.daily.milestones, empty.claimable],
      [true, [], [], [], 0],
    );
  } finally {
    await leaveRoom(none);
  }
});
