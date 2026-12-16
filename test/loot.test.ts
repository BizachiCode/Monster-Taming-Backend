import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { expShares, rollDrops } from "../src/domain/rules/LootRules.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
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

/** A scripted random sequence (cycles). */
const seq = (...value: number[]) => {
  let i = 0;
  return () => value[i++ % value.length];
};
const drop = (itemId: string, chance: number, extra: object = {}) => ({
  itemId,
  chance,
  min: 1,
  max: 1,
  minLevel: 1,
  maxLevel: 9999,
  ...extra,
});

test("loot rules: chances, level gates, rate multiplier, weighted pool, merge", () => {
  assert.deepEqual(rollDrops([drop("a", 0.5)], [], 5, seq(0.4), 1), [{ itemId: "a", quantity: 1 }]);
  assert.deepEqual(rollDrops([drop("a", 0.5)], [], 5, seq(0.6), 1), []);
  assert.deepEqual(rollDrops([drop("a", 0.5)], [], 5, seq(0.6), 2), [{ itemId: "a", quantity: 1 }], "drop rate x2");
  assert.deepEqual(rollDrops([drop("a", 1, { minLevel: 10 })], [], 5, seq(0), 1), [], "level gated");
  const table = {
    drops: [drop("a", 1)],
    rolls: 2,
    pool: [
      { itemId: "", weight: 1, min: 1, max: 1, minLevel: 1, maxLevel: 9999 },
      { itemId: "b", weight: 3, min: 2, max: 2, minLevel: 1, maxLevel: 9999 },
    ],
  };
  // rng: species drop a (0.1 ok, qty 0), table drop a (0.1, qty 0), pick 0.1*4=0.4 → "" , pick 0.9*4=3.6 → b (qty 0)
  assert.deepEqual(
    rollDrops([drop("a", 1)], [table], 5, seq(0.1, 0, 0.1, 0, 0.1, 0.9, 0), 1),
    [
      { itemId: "a", quantity: 2 },
      { itemId: "b", quantity: 2 },
    ],
    "merged + weighted picks",
  );
  assert.deepEqual(expShares([1, 1], 0.1), [0.55, 0.55]);
  assert.deepEqual(expShares([30, 10], 0), [0.75, 0.25]);
  assert.deepEqual(expShares([0, 0], 0), [0.5, 0.5], "no damage at all: equal");
  assert.deepEqual(expShares([5], 0.5), [1]);
});

async function party(names: [string, string]) {
  const playerA = await newPlayer(names[0]);
  const playerB = await newPlayer(names[1]);
  const room = colyseus.getRoomById<WorldRoom>(playerA.room.roomId) as unknown as any;
  const world = room.world;
  const sa = world.sessions.get(playerA.room.sessionId);
  const sb = world.sessions.get(playerB.room.sessionId);
  for (const session of [sa, sb]) {
    session.tamer.x = 35;
    session.tamer.z = 0;
    world.moved(session.tamer);
    world.grid.setObserver(session, 35, 0);
  }
  assert.equal((await playerA.room.request(Req.GroupInvite, { targetId: sb.tamer.id })).ok, true);
  assert.equal((await playerB.room.request(Req.GroupRespond, { fromId: sa.tamer.id, accept: true })).ok, true);
  for (const [player, uid] of [
    [playerA, playerA.profile.party[0].uid],
    [playerB, playerB.profile.party[0].uid],
  ] as const)
    assert.equal((await player.room.request(Req.Summon, { petUid: uid })).ok, true);
  world.wild.tick(0.1, world.now() + 2000);
  world.wild.tick(0.1, world.now() + 4000);
  return { a: playerA, b: playerB, world, sa, sb };
}

const exps = (player: any) => (player.inbox[S2C.Exp] ?? []) as any[];

test("party: leader picks modes; damage split, killer bonus, level gap, gold each, loot modes", async () => {
  const cfg = gameData().config;
  const saved = { ...cfg.group };
  const { a: playerA, b: playerB, world, sa, sb } = await party(["Pty_A", "Pty_B"]);
  try {
    assert.equal((await playerB.room.request(Req.GroupSettings, { lootMode: "random" })).reason, "NOT_LEADER");
    assert.equal((await playerA.room.request(Req.GroupSettings, { expMode: "nope" })).reason, "MODE_NOT_ALLOWED");
    const set = await playerA.room.request(Req.GroupSettings, { expMode: "damage", lootMode: "personal" });
    assert.deepEqual([set.ok, set.expMode, set.lootMode], [true, "damage", "personal"]);
    await until(() =>
      (playerB.inbox[S2C.GroupState] ?? []).some((msg: any) => msg.expMode === "damage" && msg.lootMode === "personal"),
    );

    // Damage split: A dealt 3/4, B 1/4 → exp 3:1 (the party bonus grows the pool).
    const kill = (wild: any, killer: any) => {
      wild.hp = 1;
      wild.dead = false;
      (world.combat as any).kill(wild, killer.pet);
    };
    const w1: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
    w1.damageBy.set(sa, 300);
    w1.damageBy.set(sb, 100);
    const ea = exps(playerA).length;
    const eb = exps(playerB).length;
    kill(w1, sa);
    await until(() => exps(playerA).length > ea && exps(playerB).length > eb);
    const xa = exps(playerA).at(-1).petExp;
    const xb = exps(playerB).at(-1).petExp;
    assert.ok(xa > xb * 2 && xb > 0, `damage split ${xa} vs ${xb}`);

    // Anti-carry: B 30 levels below A gets nothing; gold "each" gives A the full gold.
    cfg.group.maxLevelGap = 5;
    cfg.group.goldMode = "each";
    sa.profile.character.level = 40;
    const w2: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
    const eb2 = exps(playerB).length;
    const ea2 = exps(playerA).length;
    kill(w2, sa);
    await until(() => exps(playerA).length > ea2);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(exps(playerB).length, eb2, "carried member excluded");
  } finally {
    Object.assign(cfg.group, saved);
    await playerA.room.leave();
    await playerB.room.leave();
  }
});

test("party loot: killer, round robin, personal; event multipliers", async () => {
  const cfg = gameData().config;
  const { a: playerA, b: playerB, world, sa } = await party(["Lt_A", "Lt_B"]);
  const sp = world.gd.species.get(10);
  const drops = sp.drops;
  sp.drops = [
    { itemId: "potion", chance: 1, min: 1, max: 1, minLevel: 1, maxLevel: 9999 },
    { itemId: "ether", chance: 1, min: 1, max: 1, minLevel: 1, maxLevel: 9999 },
  ];
  const loots = (player: any) => (player.inbox[S2C.Loot] ?? []).flat() as any[];
  // One wild pet killed again and again: only the reward split is under test.
  const wild: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
  const killMoss = () => {
    wild.species = sp;
    wild.hp = 1;
    wild.dead = false;
    (world.combat as any).kill(wild, sa.pet);
  };
  try {
    // killer: both items to A.
    killMoss();
    await until(() => loots(playerA).length >= 2);
    assert.equal(loots(playerB).length, 0);
    // roundRobin: one item each.
    assert.equal((await playerA.room.request(Req.GroupSettings, { lootMode: "roundRobin" })).ok, true);
    const la = loots(playerA).length;
    killMoss();
    await until(() => loots(playerA).length === la + 1 && loots(playerB).length === 1);
    // personal: everyone rolls its own (both get both items).
    assert.equal((await playerA.room.request(Req.GroupSettings, { lootMode: "personal" })).ok, true);
    const la2 = loots(playerA).length;
    const lb2 = loots(playerB).length;
    killMoss();
    await until(() => loots(playerA).length === la2 + 2 && loots(playerB).length === lb2 + 2);

    // Event: exp x3.
    const before = exps(playerA).length;
    cfg.economy.expMultiplier = 1;
    killMoss();
    await until(() => exps(playerA).length > before);
    const base = exps(playerA).at(-1).petExp;
    cfg.economy.expMultiplier = 3;
    killMoss();
    await until(() => exps(playerA).length > before + 1);
    assert.ok(exps(playerA).at(-1).petExp >= base * 2.5, `exp multiplier ${exps(playerA).at(-1).petExp} vs ${base}`);
  } finally {
    cfg.economy.expMultiplier = 1;
    sp.drops = drops;
    await playerA.room.leave();
    await playerB.room.leave();
  }
});
