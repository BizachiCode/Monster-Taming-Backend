import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { gameData, loadGameData, setGameData } from "../src/config/catalog.js";
import {
  checkModuleConfigs,
  parseModuleConfig,
  registerModule,
  registeredModules,
  unregisterModule,
  type WorldModule,
} from "../src/modules/extensions/world-module.js";
import { defaultsOf, rewardProblems, rewardSchema } from "../src/modules/extensions/module-kit.js";
import { dayIndex, dayStartMs, weekIndex, weekStartMs } from "../src/domain/rules/ProgressRules.js";
import { hashSeed, seededRng } from "../src/domain/rules/Rng.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import type { GameEventMap, GameEventName } from "../src/modules/world/game-events.js";
import { bootServer, newPlayer, until } from "./_helpers.js";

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

const worldOf = (player: any) => (colyseus.getRoomById(player.room.roomId) as any).world;
const sessionOf = (player: any) => worldOf(player).sessions.get(player.room.sessionId);

/** Records every event of these kinds raised by a world. */
function record<K extends GameEventName>(world: any, names: K[]) {
  const seen: { name: K; event: unknown }[] = [];
  const stops: (() => void)[] = names.map(name =>
    world.events.on(name, (event: unknown) => seen.push({ name, event })),
  );
  return {
    seen,
    of: <N extends K>(name: N) =>
      seen.filter(entry => entry.name === name).map(entry => entry.event as GameEventMap[N]),
    stop: () => stops.forEach(stop => stop()),
  };
}

/** Leaves and waits until the room is gone, so the next player opens a new one (modules set up again). */
async function leaveRoom(player: any) {
  const roomId = player.room.roomId;
  await player.room.leave();
  await until(() => !colyseus.getRoomById(roomId));
}

test("modules: missions, season and summon are registered like killStreak and pass the boot check", () => {
  const names = registeredModules().map(module => module.name);
  for (const name of ["killStreak", "missions", "season", "summon"]) assert.ok(names.includes(name), name);
  assert.deepEqual(checkModuleConfigs(gameData()), []);
});

test("modules: a config schema fills defaults; bad config or unknown items stop the boot and keep it off", async () => {
  const schema = z.object({
    every: z.number().int().min(1).default(5),
    reward: rewardSchema.default({ gold: 10, items: [], tamerExp: 0 }),
  });
  const configs: z.infer<typeof schema>[] = [];
  const probe: WorldModule<z.infer<typeof schema>> = {
    name: "probeKit",
    config: schema,
    validate: (config, gd) => rewardProblems(gd, config.reward, "reward"),
    setup(ctx) {
      configs.push(ctx.config);
    },
  };
  registerModule(probe);
  const modules = gameData().config.modules;
  try {
    assert.deepEqual(defaultsOf(schema), { every: 5, reward: { gold: 10, items: [], tamerExp: 0 } });
    modules.probeKit = { every: 3, reward: { items: [{ itemId: "potion" }] } };
    const parsed = parseModuleConfig(probe, gameData());
    assert.deepEqual(parsed, {
      ok: true,
      config: { every: 3, reward: { gold: 0, items: [{ itemId: "potion", quantity: 1 }], tamerExp: 0 } },
    });
    assert.deepEqual(checkModuleConfigs(gameData()), []);

    modules.probeKit = { every: 0, reward: { items: [{ itemId: "nope" }] } };
    const problems = checkModuleConfigs(gameData());
    assert.equal(problems.length, 1, problems.join("; "));
    assert.match(problems[0], /config\.modules\.probeKit\.every/);
    modules.probeKit = { reward: { items: [{ itemId: "nope" }] } };
    assert.deepEqual(checkModuleConfigs(gameData()), ["config.modules.probeKit: reward: unknown item 'nope'"]);
    modules.probeKit = { enabled: false, every: -1 };
    assert.deepEqual(checkModuleConfigs(gameData()), [], "a module turned off is not checked");

    // A config broken at runtime (after the boot check) leaves the module off in new rooms.
    modules.probeKit = { every: "often" };
    const player = await newPlayer("Kit_Cfg");
    assert.equal(configs.length, 0, "setup skipped");
    await leaveRoom(player);
    modules.probeKit = { every: 2 };
    const again = await newPlayer("Kit_Cfg2");
    assert.equal(configs.at(-1)?.every, 2);
    assert.equal(configs.at(-1)?.reward.gold, 10, "defaults in ctx.config");
    await leaveRoom(again);
  } finally {
    unregisterModule("probeKit");
    delete modules.probeKit;
  }
});

test("rewards: gold, items and tamer exp all or nothing (GOLD_CAP, CONTAINER_FULL), announced", async () => {
  const player = await newPlayer("Kit_Pay");
  const world = worldOf(player);
  const session = sessionOf(player);
  const events = record(world, ["itemsGained", "tamerLevelUp"]);
  try {
    const character = session.profile.character;
    const potions = session.profile.count("bag", "potion");
    const paid = world.rewards.grant(
      session,
      { gold: 120, items: [{ itemId: "potion", quantity: 3 }], tamerExp: 150 },
      { source: "test:pay" },
    );
    assert.equal("error" in paid, false, JSON.stringify(paid));
    assert.deepEqual(
      [paid.gold, paid.items, paid.mailed, paid.tamerExp, paid.tamerLevelUp],
      [120, [{ itemId: "potion", quantity: 3 }], null, 150, true],
    );
    assert.equal(character.gold, 120);
    assert.equal(session.profile.count("bag", "potion"), potions + 3);
    assert.equal(character.level, 2, "100 exp to level 2");
    assert.equal(paid.tamerLevel, 2);
    assert.equal(session.tamer.net.level, 2, "replicated");
    assert.equal(events.of("itemsGained")[0].source, "test:pay");
    assert.equal(events.of("tamerLevelUp").length, 1);
    await until(() => (player.inbox[S2C.Profile] ?? []).some((dto: any) => dto.character.gold === 120));

    assert.deepEqual(world.rewards.grant(session, { gold: -1 }, { source: "x" }), { error: "INVALID" });
    assert.deepEqual(world.rewards.grant(session, { items: [{ itemId: "nope", quantity: 1 }] }, { source: "x" }), {
      error: "UNKNOWN_ITEM",
    });
    character.gold = world.cfg.economy.maxGold - 10;
    assert.equal(world.rewards.check(session, { gold: 50 }), "GOLD_CAP");
    assert.deepEqual(world.rewards.grant(session, { gold: 50 }, { source: "x" }), { error: "GOLD_CAP" });
    assert.equal(character.gold, world.cfg.economy.maxGold - 10, "nothing given");
    character.gold = 0;

    // Bag full: nothing at all is given.
    character.inventorySlots = session.profile.usedSlots(world.gd, "bag");
    const bag = JSON.stringify([...session.profile.bag]);
    const full = { gold: 5, items: [{ itemId: "stinger", quantity: 2 }] };
    assert.equal(world.rewards.check(session, full), "CONTAINER_FULL");
    assert.deepEqual(world.rewards.grant(session, full, { source: "x" }), { error: "CONTAINER_FULL" });
    assert.equal(JSON.stringify([...session.profile.bag]), bag);
    assert.equal(character.gold, 0);
    assert.equal(world.rewards.check(session, { gold: 5 }), null);
  } finally {
    events.stop();
    await leaveRoom(player);
  }
});

test("rewards: overflow 'mail' gives what fits and mails the rest; without the mail feature it fails", async () => {
  const player = await newPlayer("Kit_Mail");
  const world = worldOf(player);
  const session = sessionOf(player);
  const features = world.cfg.features;
  try {
    const character = session.profile.character;
    character.inventorySlots = session.profile.usedSlots(world.gd, "bag");
    character.gold = world.cfg.economy.maxGold - 5;
    const reward = { gold: 30, items: [{ itemId: "stinger", quantity: 2 }] };
    const paid = world.rewards.grant(session, reward, {
      source: "test:mail",
      overflow: "mail",
      mail: { from: "Season", subject: "Season rewards" },
    });
    assert.equal("error" in paid, false, JSON.stringify(paid));
    assert.equal(paid.gold, 5, "up to the gold cap");
    assert.deepEqual(paid.mailed, { gold: 25, items: [{ itemId: "stinger", quantity: 2 }] });
    assert.equal(character.gold, world.cfg.economy.maxGold);
    await until(() => (player.inbox[S2C.MailNew] ?? []).some((mail: any) => mail.subject === "Season rewards"));
    const box = await player.room.request(Req.MailList, {});
    const mail = box.mails.find((entry: any) => entry.subject === "Season rewards");
    assert.deepEqual([mail.kind, mail.from, mail.gold, mail.items], ["system", "Season", 25, reward.items]);
    assert.equal(mail.key, "", "a subject of its own is shown as written");

    // Without a header of its own: the "reward_overflow" system mail, written by each client in its language.
    character.gold = 0;
    const plain = world.rewards.grant(
      session,
      { items: [{ itemId: "stinger", quantity: 1 }] },
      {
        source: "test:plain",
        overflow: "mail",
      },
    );
    assert.equal("error" in plain, false, JSON.stringify(plain));
    await until(() => (player.inbox[S2C.MailNew] ?? []).some((mail: any) => mail.key === "reward_overflow"));
    const plainMail = (await player.room.request(Req.MailList, {})).mails.find(
      (entry: any) => entry.key === "reward_overflow",
    );
    assert.deepEqual([plainMail.from, plainMail.subject], ["Postmaster", "Reward (bag full)"]);

    features.mail = false;
    character.gold = 0;
    assert.deepEqual(world.rewards.grant(session, reward, { source: "x", overflow: "mail" }), {
      error: "CONTAINER_FULL",
    });
  } finally {
    features.mail = true;
    await leaveRoom(player);
  }
});

test("rewards: bag upgrades add slots up to config.inventory.maxSlots", async () => {
  const player = await newPlayer("Kit_Bag");
  const world = worldOf(player);
  const session = sessionOf(player);
  const inventory = world.cfg.inventory;
  const saved = { ...inventory };
  try {
    const character = session.profile.character;
    character.inventorySlots = 20;
    inventory.maxSlots = 26;
    assert.deepEqual(world.rewards.addBagSlots(session, 4), { slots: 24, added: 4 });
    assert.deepEqual(world.rewards.addBagSlots(session, 10), { slots: 26, added: 2 }, "capped at maxSlots");
    assert.deepEqual(world.rewards.addBagSlots(session, 1), { error: "BAG_MAX" });
    assert.deepEqual(world.rewards.addBagSlots(session, 0), { error: "INVALID" });
    assert.equal(session.profile.capacity("bag"), 26);
  } finally {
    Object.assign(inventory, saved);
    await leaveRoom(player);
  }
});

test("rewards: grantPet places a pet like a capture, registers the dex, refuses when full", async () => {
  const player = await newPlayer("Kit_Pet", 1);
  const world = worldOf(player);
  const session = sessionOf(player);
  const pets = world.cfg.pets;
  const limits = { party: pets.maxPartySlots, storage: pets.maxStorageSlots };
  const events = record(world, ["petGained", "dexNew"]);
  try {
    assert.equal(world.rewards.petRoom(session), limits.party - 1 + limits.storage);
    const ind = { nature: "bold", ivHp: 31, ivDamage: 0, ivDefense: 7, shiny: true };
    const got = world.rewards.grantPet(session, 10, 5, { source: "summon:test", ind, hpFraction: 0.5 });
    assert.equal("error" in got, false, JSON.stringify(got));
    assert.deepEqual([got.dto.location, got.dto.slot, got.dto.level, got.newEntry], ["party", 1, 5, true]);
    assert.deepEqual([got.pet.nature, got.pet.ivHp, got.pet.shiny, got.pet.caughtMapId], ["bold", 31, true, "world"]);
    assert.equal(got.dto.hp, Math.max(1, Math.round(got.dto.maxHp * 0.5)));
    assert.ok(session.profile.dexCaught.has(10));
    assert.deepEqual(
      events.seen.map(entry => entry.name),
      ["dexNew", "petGained"],
    );
    assert.equal(events.of("petGained")[0].source, "summon:test");
    await until(() => (player.inbox[S2C.Dex] ?? []).some((entry: any) => entry.speciesId === 10 && entry.caught));

    const rolled = world.rewards.grantPet(session, 10, 999, { source: "summon:test" });
    assert.equal(rolled.newEntry, false, "already caught");
    assert.equal(rolled.dto.level, world.gd.species.get(10).maxLevel, "level capped by the species curve");
    assert.deepEqual(world.rewards.grantPet(session, 777, 5, { source: "x" }), { error: "UNKNOWN_SPECIES" });
    assert.deepEqual(world.rewards.grantPet(session, 10, 0, { source: "x" }), { error: "INVALID" });

    // Party full and no storage: STORAGE_FULL, nothing added.
    pets.maxPartySlots = session.profile.party().length;
    pets.maxStorageSlots = 0;
    assert.equal(world.rewards.petRoom(session), 0);
    const count = session.profile.pets.size;
    assert.deepEqual(world.rewards.grantPet(session, 10, 5, { source: "x" }), { error: "STORAGE_FULL" });
    assert.equal(session.profile.pets.size, count);
    pets.maxStorageSlots = limits.storage;
    const stored = world.rewards.grantPet(session, 11, 5, { source: "x" });
    assert.deepEqual([stored.dto.location, stored.dto.slot], ["storage", 0]);
  } finally {
    pets.maxPartySlots = limits.party;
    pets.maxStorageSlots = limits.storage;
    events.stop();
    await leaveRoom(player);
  }
});

test("events: items used, evolutions, shops, healer, daily, achievement and dex claims, new dex entries", async () => {
  const cfg = gameData().config;
  const milestones = cfg.dex.milestones;
  cfg.dex.milestones = [{ caught: 1, gold: 10, items: [{ itemId: "ether", quantity: 1 }] }];
  const player = await newPlayer("Kit_Evt", 1);
  const world = worldOf(player);
  const session = sessionOf(player);
  const names: GameEventName[] = [
    "itemUsed",
    "evolved",
    "shopBought",
    "shopSold",
    "healed",
    "dailyClaimed",
    "achievementClaimed",
    "dexClaimed",
    "dexNew",
    "itemsGained",
  ];
  const events = record(world, names);
  const ask = async (type: string, msg: object = {}) => {
    const reply = await player.room.request(type, msg);
    assert.equal(reply.ok, true, `${type}: ${JSON.stringify(reply)}`);
    return reply;
  };
  try {
    const pet = session.profile.party()[0];
    pet.hp = 1;
    await ask(Req.UseItem, { itemId: "potion", petUid: pet.id });
    assert.equal(events.of("itemUsed")[0].itemId, "potion");
    assert.equal(events.of("itemUsed")[0].pet.id, pet.id);

    pet.level = 16;
    await ask(Req.PetEvolve, { petUid: pet.id, toSpeciesId: 4 });
    const evolved = events.of("evolved")[0];
    assert.deepEqual([evolved.fromSpeciesId, evolved.toSpeciesId, evolved.pet.speciesId], [1, 4, 4]);
    assert.deepEqual(
      events.of("dexNew").map(entry => entry.speciesId),
      [4],
    );

    session.tamer.x = -5;
    session.tamer.z = 4;
    world.moved(session.tamer);
    session.profile.character.gold = 100;
    await ask(Req.ShopBuy, { shopId: "mart", itemId: "captureball", quantity: 2 });
    await ask(Req.ShopSell, { shopId: "mart", itemId: "potion", quantity: 1 });
    const bought = events.of("shopBought")[0];
    const sold = events.of("shopSold")[0];
    assert.deepEqual([bought.shopId, bought.itemId, bought.quantity, bought.gold], ["mart", "captureball", 2, 40]);
    assert.deepEqual([sold.itemId, sold.quantity, sold.gold], ["potion", 1, 7]);

    session.tamer.x = 5;
    session.tamer.z = 5;
    world.moved(session.tamer);
    await ask(Req.Heal, { healerId: "center" });
    assert.equal(events.of("healed")[0].healerId, "center");

    await ask(Req.DailyClaim);
    const daily = events.of("dailyClaimed")[0];
    assert.deepEqual([daily.streak, daily.gold], [1, 50]);

    session.profile.character.statCaptures = 1;
    await ask(Req.AchievementClaim, { id: "first_catch" });
    const achievement = events.of("achievementClaimed")[0];
    assert.deepEqual([achievement.achievementId, achievement.gold], ["first_catch", 50]);

    await ask(Req.DexClaim);
    const dex = events.of("dexClaimed")[0];
    assert.deepEqual([dex.milestone, dex.gold, dex.items], [0, 10, [{ itemId: "ether", quantity: 1 }]]);

    // Claims pay through world.rewards, so their items are announced with their source.
    assert.deepEqual(
      events.of("itemsGained").map(entry => entry.source),
      ["achievement:first_catch", "dex:0"],
    );
  } finally {
    cfg.dex.milestones = milestones;
    events.stop();
    await leaveRoom(player);
  }
});

test("calendar and seeded picks: week windows and a stable seed per text", () => {
  const hour = 3600_000;
  const day = 24 * hour;
  // 1970-01-05 was a Monday: with weeks starting on Monday (1) it starts week 1.
  assert.equal(weekIndex(4 * day - 1, 0, 1), 0);
  assert.equal(weekIndex(4 * day, 0, 1), 1);
  assert.equal(weekIndex(4 * day + 2 * hour, 3, 1), 0, "before the reset hour it is still the previous week");
  assert.equal(weekStartMs(1, 0, 1), 4 * day);
  assert.equal(weekStartMs(weekIndex(1_761_350_400_000, 3, 1), 3, 1) <= 1_761_350_400_000, true);
  assert.equal(dayStartMs(dayIndex(1_761_350_400_000, 3), 3) <= 1_761_350_400_000, true);
  assert.equal(hashSeed("missions:1:2"), hashSeed("missions:1:2"));
  assert.notEqual(hashSeed("missions:1:2"), hashSeed("missions:1:3"));
  const first = seededRng(hashSeed("same"));
  const second = seededRng(hashSeed("same"));
  for (let i = 0; i < 5; i++) assert.equal(first(), second());
});
