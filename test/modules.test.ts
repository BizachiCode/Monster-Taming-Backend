import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { overrideRules, resetRules, Rules } from "../src/domain/rules/RuleHooks.js";
import { registerModule, unregisterModule } from "../src/modules/extensions/world-module.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { CUSTOM_ACTION_BASE } from "../src/domain/net/StreamProtocol.js";
import { bootServer, base, newPlayer, until } from "./_helpers.js";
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

const worldOf = (player: any) => (colyseus.getRoomById(player.room.roomId) as any).world;

test("modules: the example kill streak listens to game events, adds a request and messages", async () => {
  gameData().config.modules.killStreak = { every: 2, goldBonus: 25 };
  const player = await newPlayer("Mod_K");
  try {
    const world = worldOf(player);
    const session = world.sessions.get(player.room.sessionId);
    assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
    session.tamer.x = 35;
    session.tamer.z = 0;
    world.moved(session.tamer);
    world.grid.setObserver(session, 35, 0);
    world.wild.tick(0.1, world.now() + 2000);
    world.wild.tick(0.1, world.now() + 4000);
    const wild: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild");
    const gold = session.profile.character.gold;
    for (let i = 0; i < 2; i++) {
      wild.dead = false;
      wild.hp = 1;
      world.combat.kill(wild, session.pet);
    }
    await until(() => (player.inbox.killStreak ?? []).some((msg: any) => msg.streak === 2 && msg.gold === 25));
    assert.ok(session.profile.character.gold >= gold + 25, "gold bonus paid (on top of the wild gold)");
    const reply = await player.room.request("killStreak.get", {});
    assert.deepEqual([reply.ok, reply.current, reply.best], [true, 2, 2]);
    // Fainting resets it; the best one is saved with the character.
    world.combat.kill(session.pet, wild);
    assert.equal((await player.room.request("killStreak.get", {})).current, 0);
    assert.deepEqual(session.profile.character.moduleData.killStreak, { best: 2 });
    await (colyseus.getRoomById(player.room.roomId) as any).save(session);
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: session.profile.character.id });
    assert.deepEqual(row.moduleData, { killStreak: { best: 2 } });
    // The module's REST route reads it (token required).
    const res = await fetch(base + "/api/m/killStreak/me", {
      headers: { authorization: `Bearer ${player.auth.token}` },
    });
    assert.deepEqual(await res.json(), { best: 2 });
    assert.equal((await fetch(base + "/api/m/killStreak/me")).status, 401);
    // The best streaks list: the REST route and the world request read the same saved bests.
    const top = await fetch(base + "/api/m/killStreak/top", {
      headers: { authorization: `Bearer ${player.auth.token}` },
    });
    const listed = ((await top.json()) as any).entries.find((entry: any) => entry.name === "Mod_K");
    assert.deepEqual([listed?.best, typeof listed?.rank, typeof listed?.characterIndex], [2, "number", "number"]);
    const inGame = await player.room.request("killStreak.top", {});
    assert.equal(inGame.ok, true);
    assert.equal(inGame.best, 2);
    assert.ok(inGame.entries.some((entry: any) => entry.name === "Mod_K" && entry.best === 2));
  } finally {
    delete gameData().config.modules.killStreak;
    await player.room.leave();
  }
});

test("modules: a module registered at boot can be turned off by config; duplicate requests are refused", async () => {
  const seen: string[] = [];
  registerModule({
    name: "probe",
    setup(ctx) {
      seen.push(String(ctx.config.tag ?? ""));
      ctx.request("probe.ping", () => ({ ok: true, pong: true }));
      // The game's own animation, replicated like casts and emotes.
      ctx.request(
        "probe.dig",
        session => {
          ctx.world.setCustomAction(session.tamer, "dig", 7);
          return { ok: true };
        },
        "action",
      );
    },
  });
  const cfg = gameData().config;
  const savedActions = cfg.actions;
  try {
    cfg.modules.probe = { tag: "on" };
    cfg.actions = ["fish", "dig"];
    const playerA = await newPlayer("Mod_P", 1);
    const playerB = await newPlayer("Mod_Q", 1);
    // A new map channel runs the setup with that channel's config.
    assert.deepEqual(seen.slice(-1), ["on"]);
    assert.equal((await playerA.room.request("probe.ping", {})).pong, true);
    assert.equal((await playerA.room.request("probe.dig", {})).ok, true);
    const aId = `t${playerA.profile.character.id}`;
    await until(() => (playerB.stream.poses.get(aId)?.action as any)?.id === CUSTOM_ACTION_BASE + 1);
    assert.equal((playerB.stream.poses.get(aId)!.action as any).param, 7);
    assert.deepEqual(playerB.inbox[S2C.NetDict][0].actions, ["fish", "dig"]);
    await playerA.room.leave();
    await playerB.room.leave();
    assert.throws(() => registerModule({ name: "probe", setup() {} }), /twice/);
  } finally {
    unregisterModule("probe");
    delete gameData().config.modules.probe;
    cfg.actions = savedActions;
  }
});

test("rule hooks: a game can replace a formula (here: every hit deals 1)", async () => {
  const player = await newPlayer("Mod_R");
  try {
    overrideRules({ damage: () => ({ amount: 1, crit: false }) as any });
    const world = worldOf(player);
    const session = world.sessions.get(player.room.sessionId);
    assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
    session.tamer.x = 35;
    session.tamer.z = 0;
    world.moved(session.tamer);
    world.grid.setObserver(session, 35, 0);
    world.wild.tick(0.1, world.now() + 2000);
    world.wild.tick(0.1, world.now() + 4000);
    const wild: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild");
    wild.state = "idle";
    wild.nextThinkAt = Number.MAX_SAFE_INTEGER;
    session.pet.x = wild.x - 1;
    session.pet.z = wild.z;
    world.moved(session.pet);
    wild.hp = wild.stats.maxHp;
    const before = wild.hp;
    assert.equal((await player.room.request(Req.Cast, { skillId: "tackle", targetId: wild.id })).ok, true);
    await until(() => (player.inbox[S2C.Hit] ?? []).some((msg: any) => msg[0] === wild.id));
    assert.equal(before - wild.hp, 1);
    assert.notEqual(Rules.damage.name, "computeDamage");
  } finally {
    resetRules();
    await player.room.leave();
  }
  assert.equal(Rules.damage.name, "computeDamage");
});
