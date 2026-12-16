import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import {
  absorbDamage,
  dotTick,
  effectiveStats,
  healAmount,
  regenTick,
  shieldAmount,
} from "../src/domain/rules/EffectRules.js";
import { statsAt } from "../src/domain/rules/StatRules.js";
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

test("effect rules: modifiers, ticks, shield split, heal", () => {
  const base = statsAt(gameData().species.get(1)!, 10);
  const statuses = gameData().statuses;
  const mod = effectiveStats(
    base,
    [
      { type: "attackUp", magnitude: 0.5 },
      { type: "defenseDown", magnitude: 2 },
      { type: "slow", magnitude: 0.5 },
    ],
    statuses,
  );
  assert.equal(mod.damage, Math.floor(base.damage * 1.5 + 1e-9));
  assert.equal(mod.defense, (Math.round(base.defense * 0.1 * 1e6) / 1e6) | 0, "reductions cap at 90%");
  assert.equal(mod.moveSpeed, Math.max(0.5, base.moveSpeed * 0.5));
  assert.equal(effectiveStats(base, [], statuses), base);
  assert.equal(dotTick(0.25, 20), 5);
  assert.equal(dotTick(0.01, 10), 1, "at least 1");
  assert.equal(regenTick(0.03, 200), 6);
  assert.equal(shieldAmount(0.2, 105), 21);
  assert.deepEqual(absorbDamage(10, 25), { absorbed: 10, shieldLeft: 0, toHp: 15 });
  assert.deepEqual(absorbDamage(30, 25), { absorbed: 25, shieldLeft: 5, toHp: 0 });
  assert.equal(healAmount({ baseDamage: 20, percentPetDamage: 0.5 }, base), Math.round(20 + base.damage * 0.5));
});

/** A player with a summoned pet in the meadow (outside the safe zone) and live wild pets. */
async function arena(name: string, species: number, level: number) {
  const player = await newPlayer(name, 1);
  const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;
  const session = world.sessions.get(player.room.sessionId);
  session.tamer.x = 35;
  session.tamer.z = 0;
  world.moved(session.tamer);
  world.grid.setObserver(session, 35, 0);
  assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
  const pet = session.pet;
  pet.species = world.gd.species.get(species);
  pet.level = level;
  pet.stats = statsAt(pet.species, level);
  pet.hp = pet.stats.maxHp;
  pet.mp = 9999;
  world.wild.tick(0.1, world.now() + 2000);
  world.wild.tick(0.1, world.now() + 4000);
  const wilds = () => [...world.fighters.values()].filter((fighter: any) => fighter.kind === "wild" && !fighter.dead);
  return { p: player, world, s: session, pet, wilds };
}

/** Puts a wild pet somewhere and keeps its AI from wandering off (a projectile flies straight). */
const place = (world: any, fighter: any, x: number, z: number) => {
  fighter.x = x;
  fighter.z = z;
  world.moved(fighter);
  if (fighter.kind === "wild") {
    fighter.state = "idle";
    fighter.nextThinkAt = Number.MAX_SAFE_INTEGER;
  }
};

test("effects: poison ticks and its kill pays the caster; stun blocks and grants immunity", async () => {
  const { p: player, world, pet, wilds } = await arena("Eff_A", 3, 20);
  try {
    const [w1, w2, ...rest] = wilds();
    assert.ok(w1 && w2, "two wild pets");
    // The others spawned at random spots: keep them off the projectile's line.
    rest.forEach((wild: any, i: number) => place(world, wild, 60 + i * 3, 25));
    place(world, pet, 30, 0);
    place(world, w1, 33, 0);
    place(world, w2, 33, 12);
    w1.hp = w1.stats.maxHp;
    assert.equal((await player.room.request(Req.Cast, { skillId: "poison_sting", targetId: w1.id })).ok, true);
    await until(() => w1.effects.some((effect: any) => effect.type === "poison") || w1.dead);
    assert.ok(w1.net.status & world.gd.statusBits.get("poison"), "status bit replicated");
    const tick = w1.effects.find((effect: any) => effect.type === "poison").tick;
    const hp = w1.hp;
    world.effects.tick(world.now() + 1100);
    assert.equal(w1.hp, hp - tick, "one poison tick");
    // The tick that kills credits the caster.
    w1.hp = 1;
    const exps = (player.inbox[S2C.Exp] ?? []).length;
    world.effects.tick(world.now() + 2200);
    assert.ok(w1.dead && w1.effects.length === 0, "dead, effects cleared");
    await until(() => (player.inbox[S2C.Exp] ?? []).length > exps);

    // Stun: the wild pet cannot act, then is immune for a while.
    place(world, w2, 33, 0);
    w2.hp = w2.stats.maxHp;
    pet.gcdUntil = 0;
    assert.equal((await player.room.request(Req.Cast, { skillId: "stun_spore", targetId: w2.id })).ok, true);
    await until(() => w2.effects.some((effect: any) => effect.type === "stun"));
    const tackle = world.gd.skills.get("tackle");
    assert.equal(
      world.combat.tryCast(w2, tackle, { targetId: pet.id, dx: -1, dz: 0, aimX: w2.x, aimZ: w2.z }),
      "STUNNED",
    );
    assert.ok(w2.rootedUntil > world.now(), "rooted while stunned");
    const stun = w2.effects.find((effect: any) => effect.type === "stun");
    world.effects.tick(stun.until + 1);
    assert.ok(
      !w2.effects.some((effect: any) => effect.type === "stun") && w2.immunities.get("control:stun") > world.now(),
    );
    world.effects.apply(pet, w2, { type: "stun", chance: 1, duration: 2, magnitude: 0, target: "target" });
    assert.ok(!w2.effects.some((effect: any) => effect.type === "stun"), "immune right after a stun");
  } finally {
    await player.room.leave();
  }
});

test("effects: heal + regen, buff + shield absorbs, area slow + knockback", async () => {
  const { p: player, world, pet, wilds } = await arena("Eff_B", 4, 30);
  try {
    // Heal Pulse (Infernhound does not have it: switch to Tidalgator).
    pet.species = world.gd.species.get(5);
    pet.stats = statsAt(pet.species, 30);
    pet.hp = 10;
    const heal = await player.room.request(Req.Cast, { skillId: "heal_pulse" });
    assert.equal(heal.ok, true, JSON.stringify(heal));
    await until(() => (player.inbox[S2C.Healed] ?? []).some((msg: any) => msg[0] === pet.id));
    assert.ok(pet.hp > 10 && pet.effects.some((effect: any) => effect.type === "regen"));

    // Iron Guard: defense up + a shield that eats the next hits.
    pet.gcdUntil = 0;
    assert.equal((await player.room.request(Req.Cast, { skillId: "iron_guard" })).ok, true);
    assert.ok(
      pet.effects.some((effect: any) => effect.type === "defenseUp") &&
        pet.effects.some((effect: any) => effect.type === "shield"),
    );
    assert.equal(world.effects.stats(pet).defense, Math.floor(pet.stats.defense * 1.5 + 1e-9));
    const [w1, w2, w3] = wilds();
    place(world, w1, pet.x + 1, pet.z);
    const hpBefore = pet.hp;
    const hit = (player.inbox[S2C.Hit] ?? []).length;
    world.combat.applyHit(w1, pet, world.gd.skills.get("tackle"));
    await until(() => (player.inbox[S2C.Hit] ?? []).length > hit);
    const last = player.inbox[S2C.Hit].at(-1);
    assert.ok(last[5] > 0, "absorbed by the shield");
    assert.equal(pet.hp, hpBefore - (last[1] - last[5]));

    // Quake (area): every wild pet around the target is hit and slowed; the target is pushed.
    pet.species = world.gd.species.get(4);
    pet.stats = statsAt(pet.species, 30);
    pet.gcdUntil = 0;
    place(world, pet, 30, 0);
    place(world, w1, 33, 0);
    place(world, w2, 34, 1.5);
    place(world, w3, 33, -2);
    // Tough targets: a dead pet takes no effects.
    for (const wild of [w1, w2, w3]) {
      wild.stats = { ...wild.stats, maxHp: 99999 };
      wild.hp = 99999;
      wild.effects.length = 0;
    }
    const x0 = w1.x;
    const quake = await player.room.request(Req.Cast, { skillId: "quake", targetId: w1.id });
    assert.equal(quake.ok, true, JSON.stringify(quake));
    for (const wild of [w1, w2, w3]) {
      assert.ok(wild.hp < wild.stats.maxHp, `${wild.id} hit by the area`);
      assert.ok(
        wild.effects.some((effect: any) => effect.type === "slow"),
        `${wild.id} slowed`,
      );
      assert.ok(world.effects.stats(wild).moveSpeed < wild.stats.moveSpeed);
    }
    assert.ok(w1.x > x0 + 1, "knocked back away from the caster");
  } finally {
    await player.room.leave();
  }
});

test("effects: a stunned player pet cannot cast; the wild AI heals and buffs itself", async () => {
  const { p: player, world, pet, wilds } = await arena("Eff_C", 1, 10);
  try {
    world.effects.apply(null, pet, { type: "stun", chance: 1, duration: 3, magnitude: 0, target: "target" });
    const reply = await player.room.request(Req.Cast, { skillId: "tackle", dx: 1, dz: 0 });
    assert.equal(reply.reason, "STUNNED");

    // A wild Mossking (heal at 10, iron guard at 15) chasing our pet.
    const wild = wilds()[0];
    wild.species = world.gd.species.get(12);
    wild.level = 20;
    wild.stats = statsAt(wild.species, 20);
    wild.mp = 9999;
    wild.state = "chase";
    wild.targetId = pet.id;
    wild.hp = 5;
    place(world, wild, pet.x + 1, pet.z);
    (world.wild as any).chaseDecision(wild);
    assert.ok(wild.hp > 5, "healed itself when hurt");
    wild.gcdUntil = 0;
    (world.wild as any).chaseDecision(wild);
    assert.ok(
      wild.effects.some((effect: any) => effect.type === "shield"),
      "then buffed itself",
    );
  } finally {
    await player.room.leave();
  }
});
