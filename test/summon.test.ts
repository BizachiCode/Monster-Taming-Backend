import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { gameData, loadGameData, setGameData } from "../src/config/catalog.js";
import { checkModuleConfigs, registeredModules } from "../src/modules/extensions/world-module.js";
import { defaultsOf } from "../src/modules/extensions/module-kit.js";
import { hashSeed, seededRng } from "../src/domain/rules/Rng.js";
import { S2C } from "../src/modules/world/protocol.js";
import type { GameEventMap } from "../src/modules/world/game-events.js";
import {
  SUMMON,
  SummonBanner,
  SummonConfig,
  bannerDateMs,
  bannerPool,
  bannerRates,
  rollPulls,
  summonHooks,
  usableBanners,
} from "../src/game-modules/summon.js";
import { bootServer, newPlayer, until } from "./_helpers.js";

/*
 * Summon module (src/game-modules/summon.ts). The rule cases (scripted and seeded rng) and the seeded x10 pull must
 * give the same outputs with its offline twin (SummonOfflineModule.cs / SummonRules.cs).
 */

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

afterEach(() => {
  summonHooks.rng = null;
  summonHooks.now = null;
  delete gameData().config.modules.summon;
});

const roomOf = (player: any) => colyseus.getRoomById(player.room.roomId) as any;
const worldOf = (player: any) => roomOf(player).world;
const sessionOf = (player: any) => worldOf(player).sessions.get(player.room.sessionId);

/** Leaves and waits until the room is gone, so the next player opens a new one (modules set up again). */
async function leaveRoom(player: any) {
  const roomId = player.room.roomId;
  await player.room.leave();
  await until(() => !colyseus.getRoomById(roomId));
}

/** A scripted rng: these values in order, then 0. */
function scripted(values: number[]) {
  let used = 0;
  const rng = () => values[used++] ?? 0;
  return Object.assign(rng, { used: () => used });
}

/** Picks as text: species:rarity[:featured][:guaranteed]:pityCountAfter. */
const showPicks = (picks: ReturnType<typeof rollPulls>["picks"]) =>
  picks
    .map(
      pick =>
        `${pick.speciesId}:${pick.rarity}${pick.featured ? ":featured" : ""}` +
        `${pick.guaranteed ? ":guaranteed" : ""}:${pick.pityCount}`,
    )
    .join(" ");

/* ------------------------------------------- config and boot check ------------------------------------------- */

test("summon: registered with a schema whose defaults are test/module-defaults/summon.json", () => {
  assert.ok(registeredModules().some(module => module.name === "summon"));
  assert.deepEqual(defaultsOf(SummonConfig), {
    banners: [],
    pullCounts: [1, 10],
    announce: { minRarity: "Rare", shiny: true },
  });
  // Same literal as the harness (SummonConfigDef.Banner field defaults).
  assert.deepEqual(SummonBanner.parse({ id: "x" }), {
    id: "x",
    name: "",
    description: "",
    eggItemId: null,
    eggCost: 1,
    goldCost: 0,
    rarityWeights: { Common: 0, Uncommon: 0, Rare: 0, Epic: 0, Legendary: 0 },
    pity: null,
    featured: [],
    featuredMultiplier: 3,
    pool: [],
    petLevel: 5,
    startsAt: "",
    endsAt: "",
  });
  assert.deepEqual(SummonBanner.parse({ id: "x", pity: {} }).pity, { rarity: "Rare", every: 10 });
});

/** Banners with one problem each (index 0 has none); the harness checks the same texts offline. */
const BAD_BANNERS = [
  { id: "ok", eggItemId: "stinger", rarityWeights: { Common: 1 } },
  { id: "free", rarityWeights: { Common: 1 } },
  { id: "ghost", eggItemId: "nope", goldCost: 5, featured: [777], pool: [10, 888], rarityWeights: { Common: 1 } },
  { id: "empty", goldCost: 5, rarityWeights: { Epic: 5 } },
  { id: "pity", goldCost: 5, rarityWeights: { Common: 1 }, pity: { rarity: "Epic", every: 5 } },
  { id: "feat", goldCost: 5, rarityWeights: { Common: 1 }, pool: [10], featured: [4] },
  {
    id: "late",
    goldCost: 5,
    rarityWeights: { Common: 1 },
    startsAt: "2026-12-02T00:00:00Z",
    endsAt: "2026-12-01T00:00:00Z",
  },
  { id: "ok", goldCost: 5, rarityWeights: { Common: 1 } },
];
const BAD_BANNER_PROBLEMS = [
  "banners[1] (free): costs nothing (set eggItemId or goldCost)",
  "banners[2] (ghost): unknown item 'nope'",
  "banners[2] (ghost): unknown species 777",
  "banners[2] (ghost): unknown species 888",
  "banners[3] (empty): nothing to hatch (no species in a rarity with a weight)",
  "banners[4] (pity): no species of the pity rarity (Epic) or above",
  "banners[5] (feat): featured species 4 is not in the banner's pool",
  "banners[6] (late): endsAt is not after startsAt",
  "banners[7] (ok): duplicate id",
];

test("summon: the boot check refuses broken banners (unknown ids, free, nothing to hatch, pity, dates)", () => {
  const modules = gameData().config.modules;
  modules.summon = { banners: BAD_BANNERS };
  assert.deepEqual(
    checkModuleConfigs(gameData()).filter(problem => problem.startsWith("config.modules.summon")),
    BAD_BANNER_PROBLEMS.map(problem => `config.modules.summon: ${problem}`),
  );
  const usable = usableBanners(gameData(), SummonConfig.parse(modules.summon));
  assert.deepEqual(
    usable.banners.map(banner => banner.id),
    ["ok"],
  );
  assert.deepEqual(usable.problems, BAD_BANNER_PROBLEMS);

  modules.summon = { banners: [{ id: "bad id!", goldCost: 5 }], pullCounts: [] };
  const schema = checkModuleConfigs(gameData()).filter(problem => problem.startsWith("config.modules.summon"));
  assert.ok(
    schema.some(problem => problem.includes("banners.0.id")) && schema.some(problem => problem.includes("pullCounts")),
  );
  modules.summon = {
    banners: [{ id: "when", goldCost: 5, rarityWeights: { Common: 1 }, startsAt: "2026-02-30T00:00:00Z" }],
  };
  assert.ok(
    checkModuleConfigs(gameData()).some(problem => problem.includes("banners.0.startsAt")),
    "Feb 30 refused",
  );
  modules.summon = { enabled: false, banners: [{ id: "bad id!" }] };
  assert.deepEqual(
    checkModuleConfigs(gameData()).filter(problem => problem.startsWith("config.modules.summon")),
    [],
    "a module turned off is not checked",
  );
});

/* ------------------------------------------- pure rules (parity) ------------------------------------------- */

/** Scripted pulls: [name, banner, pity counter before, count, rng values, expected picks, counter after, rng calls]. */
const RULE_CASES: [string, object, number, number, number[], string, number, number][] = [
  [
    "rarity by weight, then species by id",
    { id: "a", goldCost: 1, rarityWeights: { Common: 70, Uncommon: 27, Rare: 3 } },
    0,
    3,
    [0.69, 0.5, 0.7, 0.4, 0.99, 0.95],
    "10:Common:0 2:Uncommon:0 12:Rare:0",
    0,
    6,
  ],
  [
    "a rarity without species is skipped (weights renormalised)",
    { id: "b", goldCost: 1, rarityWeights: { Uncommon: 50, Rare: 25, Epic: 25 } },
    0,
    2,
    [0.66, 0, 0.67, 0],
    "1:Uncommon:0 4:Rare:0",
    0,
    4,
  ],
  [
    "featured species weigh featuredMultiplier",
    { id: "c", goldCost: 1, rarityWeights: { Rare: 1 }, featured: [4] },
    0,
    2,
    [0.5, 0.4, 0.5, 0.5],
    "4:Rare:featured:0 5:Rare:0",
    0,
    4,
  ],
  [
    "pity: the 3rd pull in a row below Rare is a Rare; a natural Rare resets it",
    { id: "d", goldCost: 1, rarityWeights: { Common: 90, Rare: 10 }, pity: { rarity: "Rare", every: 3 } },
    0,
    5,
    [0.1, 0, 0.2, 0, 0.5, 0, 0.95, 0.99, 0.3, 0],
    "10:Common:1 10:Common:2 4:Rare:guaranteed:0 12:Rare:0 10:Common:1",
    1,
    10,
  ],
  [
    "pity on rarities without weight picks the lowest of them (no rng call)",
    { id: "e", goldCost: 1, rarityWeights: { Common: 1 }, pity: { rarity: "Rare", every: 2 } },
    1,
    1,
    [0],
    "4:Rare:guaranteed:0",
    0,
    1,
  ],
  [
    "a pool limits the species",
    { id: "g", goldCost: 1, rarityWeights: { Common: 1, Rare: 1 }, pool: [4, 10] },
    0,
    2,
    [0.25, 0.9, 0.75, 0.9],
    "10:Common:0 4:Rare:0",
    0,
    4,
  ],
];

test("summon: rules roll a rarity, then a species; featured weight, renormalised odds, pity (scripted rng)", () => {
  const gd = gameData();
  for (const [name, raw, pityBefore, count, values, expected, pityAfter, calls] of RULE_CASES) {
    const banner = SummonBanner.parse(raw);
    const rng = scripted(values);
    const rolled = rollPulls(bannerPool(gd, banner), banner.pity, pityBefore, count, rng);
    assert.equal(showPicks(rolled.picks), expected, name);
    assert.equal(rolled.pityCount, pityAfter, `${name}: counter`);
    assert.equal(rng.used(), calls, `${name}: rng calls`);
  }
  // Seeded: ten pulls with pity, from a saved counter of 2.
  const banner = SummonBanner.parse({
    id: "s",
    goldCost: 1,
    rarityWeights: { Common: 50, Uncommon: 30, Rare: 20 },
    featured: [4],
    pity: { rarity: "Rare", every: 4 },
  });
  const rng = seededRng(hashSeed("summon:rules"));
  const rolled = rollPulls(bannerPool(gd, banner), banner.pity, 2, 10, rng);
  assert.equal(
    showPicks(rolled.picks),
    "1:Uncommon:3 11:Rare:guaranteed:0 10:Common:1 10:Common:2 12:Rare:0 10:Common:1 10:Common:2 10:Common:3 " +
      "4:Rare:featured:guaranteed:0 10:Common:1",
  );
  assert.equal(rolled.pityCount, 1);
  assert.equal(rng(), 0.8564201728440821, "same number of rng calls as C#");
});

test("summon: rates (renormalised, featured), pool order and ISO windows", () => {
  const gd = gameData();
  const third = 0.3333333333333333;
  assert.deepEqual(
    bannerRates(bannerPool(gd, SummonBanner.parse({ id: "b", rarityWeights: { Uncommon: 50, Rare: 25, Epic: 25 } }))),
    [
      {
        rarity: "Uncommon",
        chance: 0.6666666666666666,
        species: [1, 2, 3].map(speciesId => ({ speciesId, chance: 0.2222222222222222, featured: false })),
      },
      {
        rarity: "Rare",
        chance: third,
        species: [4, 5, 6, 11, 12].map(speciesId => ({ speciesId, chance: 0.06666666666666667, featured: false })),
      },
    ],
  );
  const featured = bannerRates(
    bannerPool(gd, SummonBanner.parse({ id: "c", rarityWeights: { Rare: 1 }, featured: [4] })),
  );
  assert.deepEqual(
    featured[0].species.map(entry => [entry.speciesId, entry.chance, entry.featured]),
    [
      [4, 0.42857142857142855, true],
      [5, 0.14285714285714285, false],
      [6, 0.14285714285714285, false],
      [11, 0.14285714285714285, false],
      [12, 0.14285714285714285, false],
    ],
  );
  assert.deepEqual(bannerRates(bannerPool(gd, SummonBanner.parse({ id: "z" }))), [], "no weight: no odds");
  const dates: [string, number | null][] = [
    ["2026-12-01T00:00:00Z", 1796083200000],
    ["2026-12-01T09:30+02:00", 1796110200000],
    ["2026-12-01T00:00:00.5-03:00", 1796094000500],
    ["2028-02-29T12:00:00Z", 1835438400000],
    ["2026-02-29T00:00:00Z", null],
    ["2026-12-01T24:00:00Z", null],
    ["2026-12-01T00:00:00", null],
    ["1969-12-31T23:59:59Z", null],
    ["", null],
  ];
  for (const [text, ms] of dates) assert.equal(bannerDateMs(text), ms, text);
});

/* ----------------------------------------------- the module ----------------------------------------------- */

/** 2026-12-01T00:00:00Z: the wall clock of the window tests. */
const NOW = 1796083200000;

/** Reply fields (sorted): the harness checks the offline twin answers with the same ones. */
const BANNER_KEYS =
  "active,description,eggCost,eggItemId,eggsOwned,endsAt,featured,featuredMultiplier,goldCost,id,name,petLevel,pity," +
  "pulls,rates,startsAt";
const PULL_KEYS = "banner,gold,ok,results,spent";
const RESULT_KEYS = "featured,guaranteed,isNew,pet,rarity,shiny";
const PET_KEYS =
  "canEvolveTo,damage,defense,exp,expToNext,heldItemId,hp,ivs,level,location,maxHp,maxMp,moveSpeed,mp,nature," +
  "nickname,shiny,slot,speciesId,uid";
const keysOf = (value: object) => Object.keys(value).sort().join(",");

const SHOP_BANNERS = [
  {
    id: "egg_basic",
    name: "Basic Egg",
    description: "Mostly common.",
    eggItemId: "stinger",
    goldCost: 50,
    rarityWeights: { Common: 70, Uncommon: 27, Rare: 3 },
  },
  {
    id: "egg_lucky",
    name: "Lucky Egg",
    eggItemId: "leafstone",
    eggCost: 2,
    rarityWeights: { Uncommon: 40, Rare: 60 },
    featured: [4],
    pity: { rarity: "Rare", every: 10 },
    petLevel: 9,
  },
  { id: "egg_soon", goldCost: 10, rarityWeights: { Common: 1 }, startsAt: "2026-12-02T00:00:00Z" },
  { id: "egg_gone", goldCost: 10, rarityWeights: { Common: 1 }, endsAt: "2026-11-30T00:00:00Z" },
];

test("summon: get lists open and upcoming banners with price, eggs owned, pity and odds", async () => {
  gameData().config.modules.summon = { banners: SHOP_BANNERS };
  summonHooks.now = () => NOW;
  const player = await newPlayer("Sum_Get");
  try {
    const session = sessionOf(player);
    session.profile.addItem(worldOf(player).gd, "bag", "stinger", 3);
    const reply = await player.room.request(SUMMON.get, {});
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual([reply.pullCounts, reply.serverTime], [[1, 10], NOW]);
    assert.equal(keysOf(reply), "banners,ok,pullCounts,serverTime");
    assert.equal(keysOf(reply.banners[0]), BANNER_KEYS);
    assert.deepEqual(
      reply.banners.map((banner: any) => [banner.id, banner.active]),
      [
        ["egg_basic", true],
        ["egg_lucky", true],
        ["egg_soon", false],
      ],
      "the ended banner is left out",
    );
    const [basic, lucky, soon] = reply.banners;
    assert.deepEqual(
      [basic.name, basic.description, basic.eggItemId, basic.eggCost, basic.goldCost, basic.eggsOwned],
      ["Basic Egg", "Mostly common.", "stinger", 1, 50, 3],
    );
    assert.deepEqual([basic.pity, basic.pulls, basic.petLevel, basic.startsAt, basic.endsAt], [null, 0, 5, 0, 0]);
    assert.deepEqual(
      basic.rates.map((rate: any) => [rate.rarity, rate.chance]),
      [
        ["Common", 0.7],
        ["Uncommon", 0.27],
        ["Rare", 0.03],
      ],
    );
    assert.deepEqual([lucky.eggCost, lucky.goldCost, lucky.eggsOwned, lucky.petLevel], [2, 0, 0, 9]);
    assert.deepEqual(lucky.pity, { rarity: "Rare", every: 10, count: 0, left: 10 });
    assert.deepEqual([lucky.featured, lucky.featuredMultiplier], [[4], 3]);
    assert.deepEqual(
      lucky.rates.map((rate: any) => [rate.rarity, rate.chance]),
      [
        ["Uncommon", 0.4],
        ["Rare", 0.6],
      ],
    );
    assert.deepEqual(lucky.rates[1].species[0], { speciesId: 4, chance: (0.6 * 3) / 7, featured: true });
    assert.deepEqual([soon.startsAt, soon.endsAt, soon.eggItemId], [NOW + 86_400_000, 0, null]);
  } finally {
    await leaveRoom(player);
  }
});

test("summon: pull pays eggs or gold, x1 and x10, pets fill the party then storage; dex, events, saved", async () => {
  gameData().config.modules.summon = { banners: SHOP_BANNERS };
  const player = await newPlayer("Sum_Pull");
  const world = worldOf(player);
  const session = sessionOf(player);
  const seen: { name: string; event: any }[] = [];
  const stops = (["petGained", "summonPulled", "dexNew"] as (keyof GameEventMap)[]).map(name =>
    world.events.on(name, (event: unknown) => seen.push({ name, event })),
  );
  try {
    const profile = session.profile;
    const character = profile.character;
    profile.addItem(world.gd, "bag", "stinger", 5);
    character.gold = 1000;

    const one = await player.room.request(SUMMON.pull, { bannerId: "egg_basic", count: 1, pay: "item" });
    assert.equal(one.ok, true, JSON.stringify(one));
    assert.equal(one.results.length, 1);
    assert.deepEqual(
      [keysOf(one), keysOf(one.results[0]), keysOf(one.results[0].pet), keysOf(one.banner)],
      [PULL_KEYS, RESULT_KEYS, PET_KEYS, BANNER_KEYS],
    );
    const first = one.results[0];
    assert.deepEqual([first.pet.location, first.pet.slot, first.pet.level], ["party", 1, 5]);
    assert.equal(first.shiny, first.pet.shiny);
    assert.ok(["Common", "Uncommon", "Rare"].includes(first.rarity));
    assert.equal(first.isNew, first.pet.speciesId !== 1, "new unless it is the starter's species");
    assert.deepEqual([one.gold, one.spent], [1000, { gold: 0, items: [{ itemId: "stinger", quantity: 1 }] }]);
    assert.deepEqual([one.banner.id, one.banner.eggsOwned, one.banner.pulls], ["egg_basic", 4, 1]);
    assert.equal(profile.count("bag", "stinger"), 4);

    // Without pay: eggs when the banner has an egg item.
    const auto = await player.room.request(SUMMON.pull, { bannerId: "egg_basic" });
    assert.deepEqual([auto.ok, auto.results.length, auto.spent.items[0].quantity], [true, 1, 1]);

    const ten = await player.room.request(SUMMON.pull, { bannerId: "egg_basic", count: 10, pay: "gold" });
    assert.equal(ten.ok, true, JSON.stringify(ten));
    assert.deepEqual([ten.gold, ten.spent], [500, { gold: 500, items: [] }]);
    assert.deepEqual(
      ten.results.map((result: any) => `${result.pet.location}${result.pet.slot}`),
      [
        "party3",
        "party4",
        "party5",
        "storage0",
        "storage1",
        "storage2",
        "storage3",
        "storage4",
        "storage5",
        "storage6",
      ],
    );
    assert.equal(character.gold, 500);
    assert.equal(profile.party().length, 6);
    assert.equal(profile.storage().length, 7);
    for (const result of [...one.results, ...auto.results, ...ten.results])
      assert.ok(profile.dexCaught.has(result.pet.speciesId), "caught in the Monsterdex");
    assert.deepEqual(ten.banner.pulls, 12);

    const gained = seen.filter(entry => entry.name === "petGained");
    assert.equal(gained.length, 12);
    assert.ok(gained.every(entry => entry.event.source === "summon:egg_basic"));
    const pulled = seen.filter(entry => entry.name === "summonPulled").map(entry => entry.event);
    assert.deepEqual(
      pulled.map(event => [event.bannerId, event.pay, event.results.length]),
      [
        ["egg_basic", "item", 1],
        ["egg_basic", "item", 1],
        ["egg_basic", "gold", 10],
      ],
    );
    assert.equal(pulled[2].results[0].pet.id, ten.results[0].pet.uid);
    const newSpecies = new Set(
      [...one.results, ...auto.results, ...ten.results].map((result: any) => result.pet.speciesId),
    );
    newSpecies.delete(1);
    assert.deepEqual(
      seen
        .filter(entry => entry.name === "dexNew")
        .map(entry => entry.event.speciesId)
        .sort(),
      [...newSpecies].sort(),
    );
    assert.equal(
      [...one.results, ...auto.results, ...ten.results].filter((result: any) => result.isNew).length,
      newSpecies.size,
      "isNew once per new species",
    );
    await until(() => (player.inbox[S2C.Profile] ?? []).some((dto: any) => dto.character.gold === 500));
    await until(() => (player.inbox[S2C.Dex] ?? []).length >= newSpecies.size);

    // Saved at once (saveNow): state and the new pets.
    assert.deepEqual(character.moduleData.summon, { pulls: { egg_basic: 12 } });
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: character.id });
    assert.deepEqual([row.gold, row.moduleData.summon], [500, { pulls: { egg_basic: 12 } }]);
  } finally {
    stops.forEach(stop => stop());
    await leaveRoom(player);
  }
});

test("summon: every check comes before spending (unknown banner, payload, window, room, funds)", async () => {
  gameData().config.modules.summon = { banners: SHOP_BANNERS };
  summonHooks.now = () => NOW;
  const player = await newPlayer("Sum_Fail");
  const world = worldOf(player);
  const session = sessionOf(player);
  const pets = world.cfg.pets;
  const storage = pets.maxStorageSlots;
  // Many pulls in a row: more than the "action" rate limit lets through (8/s).
  session.limiter = { allow: () => true };
  const ask = async (payload: object, reason: string) => {
    const reply = await player.room.request(SUMMON.pull, payload);
    assert.deepEqual(reply, { ok: false, reason }, JSON.stringify(payload));
  };
  try {
    const profile = session.profile;
    const character = profile.character;
    profile.addItem(world.gd, "bag", "leafstone", 1);
    character.gold = 49;
    const before = () => JSON.stringify([character.gold, [...profile.bag], profile.pets.size, character.moduleData]);
    const snapshot = before();

    await ask({ bannerId: "nope" }, "UNKNOWN_BANNER");
    await ask({}, "UNKNOWN_BANNER");
    await ask({ bannerId: 7 }, "UNKNOWN_BANNER");
    await ask({ bannerId: "egg_basic", count: 3 }, "INVALID");
    await ask({ bannerId: "egg_basic", count: "10" }, "INVALID");
    await ask({ bannerId: "egg_basic", count: 1.5 }, "INVALID");
    await ask({ bannerId: "egg_basic", pay: "gems" }, "INVALID");
    await ask({ bannerId: "egg_lucky", pay: "gold" }, "INVALID");
    await ask({ bannerId: "egg_soon", pay: "item" }, "INVALID");
    await ask({ bannerId: "egg_soon" }, "NOT_ACTIVE");
    await ask({ bannerId: "egg_gone" }, "NOT_ACTIVE");
    await ask({ bannerId: "egg_basic", pay: "item" }, "NO_ITEM");
    await ask({ bannerId: "egg_lucky" }, "NO_ITEM");
    await ask({ bannerId: "egg_basic", pay: "gold" }, "NOT_ENOUGH_GOLD");
    // No room for ten (party 1 of 6, storage 4): STORAGE_FULL comes before the price.
    pets.maxStorageSlots = 4;
    await ask({ bannerId: "egg_basic", count: 10, pay: "gold" }, "STORAGE_FULL");
    assert.equal(before(), snapshot, "nothing spent, nothing given");

    character.gold = 50;
    const fits = await player.room.request(SUMMON.pull, { bannerId: "egg_basic", pay: "gold" });
    assert.deepEqual([fits.ok, fits.gold], [true, 0], "x1 fits");
  } finally {
    pets.maxStorageSlots = storage;
    await leaveRoom(player);
  }
});

test("summon: pity guarantees the rarity every N pulls, per banner, saved with the character", async () => {
  gameData().config.modules.summon = {
    banners: [
      { id: "pity", goldCost: 1, rarityWeights: { Common: 1000, Rare: 1 }, pity: { rarity: "Rare", every: 3 } },
      { id: "other", goldCost: 1, rarityWeights: { Common: 1 }, pity: { rarity: "Rare", every: 3 } },
    ],
  };
  summonHooks.rng = () => 0.5;
  const player = await newPlayer("Sum_Pity");
  const session = sessionOf(player);
  try {
    const character = session.profile.character;
    character.gold = 100;
    const pull = async (bannerId: string, count = 1) => {
      const reply = await player.room.request(SUMMON.pull, { bannerId, count, pay: "gold" });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      return reply;
    };
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const reply = await pull("pity");
      const result = reply.results[0];
      seen.push(`${result.rarity}:${result.guaranteed}:${reply.banner.pity.count}/${reply.banner.pity.left}`);
    }
    assert.deepEqual(seen, ["Common:false:1/2", "Common:false:2/1", "Rare:true:0/3"]);
    assert.equal((await pull("other")).banner.pity.count, 1, "each banner has its own counter");
    const ten = await pull("pity", 10);
    assert.deepEqual(
      ten.results.map((result: any) => (result.guaranteed ? "R" : "c")),
      ["c", "c", "R", "c", "c", "R", "c", "c", "R", "c"],
    );
    assert.deepEqual(ten.banner.pity, { rarity: "Rare", every: 3, count: 1, left: 2 });
    assert.deepEqual(character.moduleData.summon, { pity: { pity: 1, other: 1 }, pulls: { pity: 13, other: 1 } });
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: character.id });
    assert.deepEqual(row.moduleData.summon, character.moduleData.summon);
    const status = await player.room.request(SUMMON.get, {});
    assert.deepEqual(
      status.banners.map((banner: any) => [banner.id, banner.pity.count, banner.pulls]),
      [
        ["pity", 1, 13],
        ["other", 1, 1],
      ],
    );
  } finally {
    await leaveRoom(player);
  }
});

/** The seeded x10 of the parity test (same expectations in the harness). */
const PARITY_BANNER = {
  id: "parity",
  eggItemId: "stinger",
  goldCost: 100,
  rarityWeights: { Common: 50, Uncommon: 30, Rare: 20 },
  featured: [4],
  pity: { rarity: "Rare", every: 4 },
  petLevel: 7,
};
const PARITY_RESULTS = [
  "3:Uncommon:-:new:jolly/8/21/22/0:party1:L7",
  "1:Uncommon:-:-:hasty/18/21/3/0:party2:L7",
  "10:Common:-:new:brave/14/13/19/0:party3:L7",
  "5:Rare:g:new:gentle/15/30/15/0:party4:L7",
  "12:Rare:-:new:hasty/14/6/16/0:party5:L7",
  "10:Common:-:-:sturdy/17/9/11/0:storage0:L7",
  "3:Uncommon:-:-:jolly/23/20/14/0:storage1:L7",
  "10:Common:-:-:gentle/21/16/7/0:storage2:L7",
  "5:Rare:g:-:hasty/2/4/4/0:storage3:L7",
  "10:Common:-:-:adamant/13/21/4/0:storage4:L7",
];

test("summon: a seeded x10 hatches the same pets as the offline twin (species, traits, places)", async () => {
  gameData().config.modules.summon = { banners: [PARITY_BANNER] };
  summonHooks.rng = seededRng(hashSeed("summon:parity"));
  const player = await newPlayer("Sum_Par");
  const session = sessionOf(player);
  try {
    session.profile.addItem(worldOf(player).gd, "bag", "stinger", 10);
    const reply = await player.room.request(SUMMON.pull, { bannerId: "parity", count: 10, pay: "item" });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(
      reply.results.map((result: any) => {
        const pet = result.pet;
        const traits = `${pet.nature}/${pet.ivs.hp}/${pet.ivs.damage}/${pet.ivs.defense}/${pet.shiny ? 1 : 0}`;
        const flags = `${result.guaranteed ? "g" : "-"}:${result.isNew ? "new" : "-"}`;
        return `${pet.speciesId}:${result.rarity}:${flags}:${traits}:${pet.location}${pet.slot}:L${pet.level}`;
      }),
      PARITY_RESULTS,
    );
    assert.deepEqual(reply.banner.pity, { rarity: "Rare", every: 4, count: 1, left: 3 });
  } finally {
    await leaveRoom(player);
  }
});

test("summon: rare and shiny hatches are announced to the other players of the map (not to blockers)", async () => {
  gameData().config.modules.summon = {
    banners: [
      { id: "shine", goldCost: 1, rarityWeights: { Rare: 1 } },
      { id: "plain", goldCost: 1, rarityWeights: { Common: 1 } },
    ],
  };
  summonHooks.rng = () => 0.5;
  const hatcher = await newPlayer("Sum_AnA");
  const watcher = await newPlayer("Sum_AnB");
  try {
    assert.equal(hatcher.room.roomId, watcher.room.roomId, "same map channel");
    const character = sessionOf(hatcher).profile.character;
    character.gold = 10;
    assert.equal((await hatcher.room.request(SUMMON.pull, { bannerId: "shine" })).ok, true);
    await until(() => (watcher.inbox[SUMMON.announce] ?? []).length === 1);
    assert.deepEqual(watcher.inbox[SUMMON.announce][0], {
      name: "Sum_AnA",
      characterId: character.id,
      bannerId: "shine",
      pets: [{ speciesId: 6, rarity: "Rare", shiny: false }],
    });
    assert.equal((await hatcher.room.request(SUMMON.pull, { bannerId: "plain" })).ok, true, "a common is not told");
    sessionOf(watcher).profile.blocked.add(character.id);
    assert.equal((await hatcher.room.request(SUMMON.pull, { bannerId: "shine" })).ok, true, "blocked: not told");
    // A round trip on the watcher's own connection: anything sent to it before has arrived.
    await watcher.room.request(SUMMON.get, {});
    assert.equal((watcher.inbox[SUMMON.announce] ?? []).length, 1);
    assert.equal(hatcher.inbox[SUMMON.announce], undefined, "the hatcher sees their own results");
  } finally {
    await watcher.room.leave();
    await leaveRoom(hatcher);
  }
});

test("summon: config.modules.summon.enabled = false turns the requests off", async () => {
  gameData().config.modules.summon = { enabled: false, banners: SHOP_BANNERS };
  const player = await newPlayer("Sum_Off");
  try {
    const room = roomOf(player);
    assert.equal(room.requestTypes.has(SUMMON.get), false);
    assert.equal(room.requestTypes.has(SUMMON.pull), false);
  } finally {
    await leaveRoom(player);
  }
  delete gameData().config.modules.summon;
  const again = await newPlayer("Sum_On");
  try {
    assert.equal(roomOf(again).requestTypes.has(SUMMON.pull), true, "on by default");
  } finally {
    await leaveRoom(again);
  }
});
