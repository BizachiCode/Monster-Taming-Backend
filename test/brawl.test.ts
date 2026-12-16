import "./_setup.js";
import fs from "node:fs";
import path from "node:path";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { statsAt, wildScaleOf, wildStats } from "../src/domain/rules/StatRules.js";
import { NEUTRAL, statsOf } from "../src/domain/catalog/traits.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { GameData } from "../src/domain/catalog/GameData.js";
import { GameDataFile, MapFile } from "../src/domain/catalog/types.js";
import { bootServer, newPlayer, until } from "./_helpers.js";
import { gameData, setGameData } from "../src/config/catalog.js";

/**
 * Brawl rules: a melee basic attack swung at the air (no target, out of range) that misses or hits what stands in
 * front, the wild pets' basic wind-up, pet changes in combat (allowed or not, cooldown, after a faint), the exp split
 * among the pets that fought, and wild-only stats. Species 4 gets the test swing as its basic attack.
 */
const BAT = 4;

function fixtureWithSwing(): GameData {
  const json = JSON.parse(fs.readFileSync(path.join(FIXTURE_GAMEDATA, "gamedata.json"), "utf8"));
  json.skills.push({
    id: "test_swing",
    category: "basic",
    cooldown: 0.5,
    baseDamage: 10,
    percentPetDamage: 0,
    delivery: "area",
    areaCenter: "caster",
    areaShape: "cone",
    coneAngle: 90,
    distance: 2.2,
  });
  const bat = json.species.find((sp: any) => sp.id === BAT);
  bat.basicAttackId = "test_swing";
  bat.wildStats = { hp: 3, damage: 0.5, defense: 2, moveSpeed: 0.5 };
  json.config.wild = { ...json.config.wild, basicWindup: 0.3, hpMultiplier: 0.5, damageMultiplier: 0.4 };
  const mapsDir = path.join(FIXTURE_GAMEDATA, "maps");
  const maps = fs
    .readdirSync(mapsDir)
    .filter(name => name.endsWith(".json"))
    .map(name => MapFile.parse(JSON.parse(fs.readFileSync(path.join(mapsDir, name), "utf8"))));
  return new GameData(GameDataFile.parse(json), maps);
}

let colyseus: ColyseusTestServer;

before(async () => {
  setGameData(fixtureWithSwing());
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

/** A player with a summoned pet of species 4 (driven) in the meadow, a second party pet, and idle wild pets. */
async function arena(name: string) {
  const player = await newPlayer(name, 1);
  const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;
  const session = world.sessions.get(player.room.sessionId);
  session.tamer.x = 35;
  session.tamer.z = 0;
  world.moved(session.tamer);
  world.grid.setObserver(session, 35, 0);
  const second = session.profile.addPet(world.gd, 1, 5, "world", NEUTRAL, 1);
  assert.ok(second && second.location === "party");
  assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
  const pet = session.pet;
  pet.species = world.gd.species.get(BAT);
  pet.stats = statsAt(pet.species, pet.level);
  pet.hp = pet.stats.maxHp;
  pet.mp = 9999;
  pet.manual = true;
  world.wild.tick(0.1, world.now() + 2000);
  world.wild.tick(0.1, world.now() + 4000);
  const wilds = () => [...world.fighters.values()].filter((fighter: any) => fighter.kind === "wild" && !fighter.dead);
  for (const wild of wilds()) {
    wild.stats = { ...wild.stats, maxHp: 99999, defense: 0 };
    wild.hp = 99999;
    wild.state = "idle";
    wild.nextThinkAt = Number.MAX_SAFE_INTEGER;
  }
  const [w1, ...rest] = wilds();
  rest.forEach((wild: any, i: number) => place(world, wild, 70 + i * 3, 30));
  return { p: player, world, s: session, pet, w1, second };
}

const place = (world: any, fighter: any, x: number, z: number) => {
  fighter.x = x;
  fighter.z = z;
  world.moved(fighter);
};

const hitsOn = (player: any, id: string) =>
  (player.inbox[S2C.Hit] ?? []).filter((msg: any) => msg[0] === id && msg[9] === 0).length;

test("brawl: a driven pet swings at the air out of range (a miss) and hits what stands in front", async () => {
  const { p: player, world, pet, w1 } = await arena("Br_A");
  try {
    place(world, pet, 30, 0);
    place(world, w1, 30, 9);
    // Nothing near, even aimed at a far target: the swing still goes off (no OUT_OF_RANGE) and misses.
    const far = await player.room.request(Req.Cast, { skillId: "test_swing", targetId: w1.id });
    assert.equal(far.ok, true, JSON.stringify(far));
    const air = await (async () => {
      pet.cooldowns.clear();
      return player.room.request(Req.Cast, { skillId: "test_swing", dx: 1, dz: 0 });
    })();
    assert.equal(air.ok, true, JSON.stringify(air));
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(hitsOn(player, w1.id), 0, "out of reach: missed");

    // In front: hit. Behind: missed.
    place(world, w1, 30.3, 1.6);
    pet.cooldowns.clear();
    assert.equal((await player.room.request(Req.Cast, { skillId: "test_swing", dx: 0, dz: 1 })).ok, true);
    await until(() => hitsOn(player, w1.id) >= 1);
    pet.cooldowns.clear();
    const hits = hitsOn(player, w1.id);
    assert.equal((await player.room.request(Req.Cast, { skillId: "test_swing", dx: 0, dz: -1 })).ok, true);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(hitsOn(player, w1.id), hits, "swung the other way: missed");

    // Wild pets wind their basic attack up (wild.basicWindup) so players can step away.
    const t0 = world.now();
    w1.cooldowns.clear();
    const aim = { targetId: pet.id, dx: 0, dz: -1, aimX: pet.x, aimZ: pet.z };
    assert.equal(world.combat.tryCast(w1, world.gd.skills.get("test_swing"), aim), null);
    assert.ok(Math.abs(w1.castingUntil - t0 - 300) < 20, "basicWindup is added to the wild basic attack");
  } finally {
    await player.room.leave();
  }
});

test("brawl: a single-target basic attack swings at the air without a target, driven or following", async () => {
  const { p: player, world, pet, w1 } = await arena("Br_T");
  try {
    // "bite" is a target-delivery basic: it swings without an enemy, or with one out of reach.
    pet.species = { ...pet.species, basicAttackId: "bite" };
    place(world, pet, 30, 0);
    place(world, w1, 30, 9);
    // Driven, nothing near: the swing goes off along the aim and misses.
    const air = await player.room.request(Req.Cast, { skillId: "bite", dx: 1, dz: 0 });
    assert.equal(air.ok, true, JSON.stringify(air));
    // Driven, aimed at an enemy out of reach: it goes off too (checked when it lands: a miss).
    pet.cooldowns.clear();
    const far = await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id });
    assert.equal(far.ok, true, JSON.stringify(far));
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(hitsOn(player, w1.id), 0, "nothing in reach: missed");
    // In reach: it bites.
    place(world, w1, 30, 1.5);
    pet.cooldowns.clear();
    assert.equal((await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id })).ok, true);
    await until(() => hitsOn(player, w1.id) >= 1);

    // Following its tamer with nothing near: it swings where it stands at once (not queued, not refused).
    pet.manual = false;
    place(world, w1, 70, 30);
    pet.cooldowns.clear();
    const follow = await player.room.request(Req.Cast, { skillId: "bite", dx: 0, dz: 1 });
    assert.equal(follow.ok, true, JSON.stringify(follow));
    assert.notEqual(follow.queued, true, "swung at once, not walked anywhere");
    // A skill that is not a basic attack still needs its target.
    const skill = world.combat
      .unlockedSkills(pet)
      .find((def: any) => def.delivery === "target" || def.delivery === "auto");
    const support = skill && (skill.kind === "heal" || skill.kind === "buff");
    if (skill && !support && (skill.delivery === "target" || !(skill.speed > 0))) {
      const refused = await player.room.request(Req.Cast, { skillId: skill.id, dx: 0, dz: 1 });
      assert.equal(refused.ok, false);
      assert.equal(refused.reason, "NO_TARGET");
    }
  } finally {
    await player.room.leave();
  }
});

test("brawl: pet changes in combat follow swapInCombat, swapCooldown and swapAfterFaint", async () => {
  const { p: player, world, s: session, pet, w1, second } = await arena("Br_B");
  const combat = world.cfg.combat;
  const first = player.profile.party[0].uid;
  try {
    combat.swapInCombat = false;
    combat.swapCooldown = 8;
    // Out of combat: free.
    assert.equal(world.inCombat(session), false);
    world.combat.applyHit(w1, pet, world.gd.skills.get("bite"));
    assert.equal(world.inCombat(session), true, "hit = in combat");
    assert.equal((await player.room.request(Req.Summon, { petUid: second.id })).reason, "SWAP_IN_COMBAT");
    // A recall does not open the door: the last pet's fight still counts.
    assert.equal((await player.room.request(Req.Recall, {})).ok, true);
    assert.equal((await player.room.request(Req.Summon, { petUid: second.id })).reason, "SWAP_IN_COMBAT");

    combat.swapInCombat = true;
    const swapped = await player.room.request(Req.Summon, { petUid: second.id });
    assert.equal(swapped.ok, true, JSON.stringify(swapped));
    assert.ok(
      swapped.swapCooldown > 7.5 && swapped.swapCooldown <= 8,
      `cooldown in the reply: ${swapped.swapCooldown}`,
    );
    world.combat.applyHit(w1, session.pet, world.gd.skills.get("bite"));
    assert.equal((await player.room.request(Req.Summon, { petUid: first })).reason, "SWAP_COOLDOWN");

    // Fainted: the next one comes out at once, cooldown or not.
    world.combat.applyTickDamage(w1, session.pet, 999999);
    assert.equal(session.pet.dead, true);
    const after = await player.room.request(Req.Summon, { petUid: first });
    assert.equal(after.ok, true, JSON.stringify(after));

    // Out of combat (regenDelay later): no cooldown left to wait for once it ran out.
    session.pet.lastHitAt = 0;
    session.lastFightAt = 0;
    session.swapReadyAt = 0;
    assert.equal(world.inCombat(session), false);
  } finally {
    combat.swapInCombat = true;
    combat.swapCooldown = 0;
    await player.room.leave();
  }
});

test("brawl: the exp of a defeated wild pet is split among the pets that fought it", async () => {
  const { p: player, world, s: session, pet, w1, second } = await arena("Br_C");
  const combat = world.cfg.combat;
  const first = player.profile.party[0].uid;
  try {
    const tackle = world.gd.skills.get("bite");
    place(world, pet, 30, 0);
    place(world, w1, 30, 1);
    world.combat.applyHit(pet, w1, tackle);
    assert.equal((await player.room.request(Req.Summon, { petUid: second.id })).ok, true);
    const beforeA = session.profile.pets.get(first).exp;
    const beforeB = second.exp;
    w1.hp = 1;
    world.combat.applyHit(session.pet, w1, tackle);
    assert.equal(w1.dead, true);
    await until(() => (player.inbox[S2C.Exp] ?? []).length >= 1);
    const exp = player.inbox[S2C.Exp].at(-1);
    assert.deepEqual(exp.pets.map((share: any) => share.uid).sort(), [first, second.id].sort(), "both pets share");
    assert.equal(exp.petUid, second.id, "the pet fields are the pet out's part");
    assert.ok(session.profile.pets.get(first).exp !== beforeA || session.profile.pets.get(first).level > 1);
    assert.ok(second.exp !== beforeB || second.level > 5);

    // "active": the pet out only.
    combat.expSplit = "active";
    const [w2] = [...world.fighters.values()].filter((fighter: any) => fighter.kind === "wild" && !fighter.dead);
    w2.stats = { ...w2.stats, maxHp: 99999, defense: 0 };
    place(world, w2, 30, 1);
    world.combat.applyHit(session.pet, w2, tackle);
    session.pet.cooldowns.clear();
    w2.hp = 1;
    w2.fought.set(first, { session, damage: 50 });
    world.combat.applyHit(session.pet, w2, tackle);
    await until(() => player.inbox[S2C.Exp].length >= 2);
    assert.deepEqual(
      player.inbox[S2C.Exp].at(-1).pets.map((share: any) => share.uid),
      [second.id],
    );
  } finally {
    combat.expSplit = "equal";
    await player.room.leave();
  }
});

test("brawl: wild pets have their own stats; captured, they have their full stats", () => {
  const gd = gameData();
  const bat = gd.species.get(BAT)!;
  const other = gd.species.get(1)!;
  const full = statsOf(gd, bat, 10, NEUTRAL);
  const own = wildStats(full, wildScaleOf(bat, gd.config.wild));
  assert.equal(own.maxHp, Math.round(full.maxHp * 3), "the species' own wild stats win");
  assert.equal(own.defense, Math.round(full.defense * 2));
  assert.ok(Math.abs(own.moveSpeed - Math.max(0.5, full.moveSpeed * 0.5)) < 1e-9);
  const base = statsOf(gd, other, 10, NEUTRAL);
  const scaled = wildStats(base, wildScaleOf(other, gd.config.wild));
  assert.equal(scaled.maxHp, Math.round(base.maxHp * 0.5), "else config.wild");
  assert.equal(scaled.damage, Math.max(1, Math.round(base.damage * 0.4)));
  assert.equal(scaled.defense, base.defense, "defenseMultiplier defaults to 1");
});
