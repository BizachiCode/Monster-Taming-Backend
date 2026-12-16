import "./_setup.js";
import fs from "node:fs";
import path from "node:path";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { statsAt } from "../src/domain/rules/StatRules.js";
import { castMoveFactor, castRange, inCone, inLine } from "../src/domain/rules/CombatRules.js";
import { statsOf, NEUTRAL } from "../src/domain/catalog/traits.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { EntityFlags } from "../src/modules/world/schema/WorldState.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { GameData } from "../src/domain/catalog/GameData.js";
import { GameDataFile, MapFile } from "../src/domain/catalog/types.js";
import { bootServer, newPlayer, until } from "./_helpers.js";
import { gameData, setGameData } from "../src/config/catalog.js";

/**
 * Active / passive skills, area shapes (cones, lines), skillshots that miss, cast movement (rooted, slowed, free) and
 * the wild pets' pacing. Runs on the fixture game data plus a few skills added here (species 4 gets them).
 */
const BAT = 4;

function fixtureWithSkills(): GameData {
  const json = JSON.parse(fs.readFileSync(path.join(FIXTURE_GAMEDATA, "gamedata.json"), "utf8"));
  const effect = (type: string, extra: Record<string, unknown> = {}) => ({
    type,
    chance: 1,
    duration: 4,
    magnitude: 0.3,
    ...extra,
  });
  json.skills.push(
    {
      id: "test_cone",
      cooldown: 1,
      baseDamage: 20,
      percentPetDamage: 0,
      delivery: "area",
      areaShape: "cone",
      coneAngle: 60,
      distance: 5,
    },
    {
      id: "test_line",
      cooldown: 1,
      baseDamage: 20,
      percentPetDamage: 0,
      delivery: "area",
      areaShape: "line",
      width: 1,
      distance: 8,
      castTime: 0.4,
      castMove: "free",
    },
    {
      id: "test_slowed",
      cooldown: 1,
      baseDamage: 5,
      delivery: "area",
      areaCenter: "caster",
      aoeRadius: 2,
      castTime: 0.5,
      castMove: "slowed",
      castMoveSpeed: 0.5,
    },
    {
      id: "thick_hide",
      category: "passive",
      passive: { stats: { defense: 0.5, maxHp: 0.2 }, thorns: 0.5, immune: ["sleep"] },
    },
    {
      id: "vampire_fang",
      category: "passive",
      passive: { lifesteal: 0.5, triggers: [{ on: "hit", source: "skill", effect: effect("burn") }] },
    },
    {
      id: "last_stand",
      category: "passive",
      passive: {
        lowHp: 0.3,
        triggers: [{ on: "lowHp", cooldown: 20, effect: effect("attackUp", { target: "self" }) }],
      },
    },
  );
  const bat = json.species.find((sp: any) => sp.id === BAT);
  // The test actives first (within the 10 slots), the passives anywhere: they take no slot.
  bat.skills.unshift(...["test_cone", "test_line", "test_slowed"].map(skillId => ({ skillId, unlockLevel: 1 })));
  for (const id of ["thick_hide", "vampire_fang", "last_stand"]) bat.skills.push({ skillId: id, unlockLevel: 1 });
  json.config.combat.maxSkillSlots = 10;
  json.config.combat.maxPassiveSlots = 3;
  json.config.wild = {
    skillWindup: 0.5,
    skillCooldownMultiplier: 2,
    attackSpeedMultiplier: 0.5,
    outOfCombatRegen: 0.02,
  };
  const mapsDir = path.join(FIXTURE_GAMEDATA, "maps");
  const maps = fs
    .readdirSync(mapsDir)
    .filter(name => name.endsWith(".json"))
    .map(name => MapFile.parse(JSON.parse(fs.readFileSync(path.join(mapsDir, name), "utf8"))));
  return new GameData(GameDataFile.parse(json), maps);
}

let colyseus: ColyseusTestServer;

before(async () => {
  setGameData(fixtureWithSkills());
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

/** A player with a summoned (driven) pet of species 4 in the meadow and live, tough, idle wild pets. */
async function arena(name: string, level = 30) {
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
  pet.species = world.gd.species.get(BAT);
  pet.level = level;
  pet.stats = statsAt(pet.species, level);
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
  return { p: player, world, s: session, pet, wilds };
}

const place = (world: any, fighter: any, x: number, z: number) => {
  fighter.x = x;
  fighter.z = z;
  world.moved(fighter);
};

const advance = (world: any, ms: number, step = 50) => {
  const start = world.now();
  for (let t = step; t <= ms; t += step) world.combat.tick(step / 1000, start + t);
};

test("skills: passives take no slot, add their stats and validate their effects", () => {
  const gd = gameData();
  const bat = gd.species.get(BAT)!;
  assert.deepEqual(
    gd.passivesOf(bat, 30).map(skill => skill.id),
    ["thick_hide", "vampire_fang", "last_stand"],
  );
  const base = statsOf(gd, bat, 30, NEUTRAL);
  const plain = statsAt(bat, 30);
  assert.ok(base.defense > plain.defense && base.maxHp > plain.maxHp, "the passives' stats count");
  assert.equal(castRange(gd.skills.get("test_cone")!), 5, "a cone reaches its length");
  assert.equal(castRange(gd.skills.get("test_line")!), 8);
  assert.equal(castMoveFactor(gd.skills.get("test_line")!), 1);
  assert.equal(castMoveFactor(gd.skills.get("test_slowed")!), 0.5);
  assert.equal(castMoveFactor(gd.skills.get("ember")!), 0, "rooted by default");
  assert.ok(
    inCone(0, 0, 0, 1, 5, 60, 0.5, 3) && !inCone(0, 0, 0, 1, 5, 60, 3, 0.5) && !inCone(0, 0, 0, 1, 5, 60, 0, 6),
  );
  assert.ok(inLine(0, 0, 0, 1, 8, 1, 0.8, 7) && !inLine(0, 0, 0, 1, 8, 1, 1.2, 4) && !inLine(0, 0, 0, 1, 8, 1, 0, -1));

  const broken = structuredClone(gd.file);
  broken.skills.find(skill => skill.id === "vampire_fang")!.passive!.triggers[0].effect.type = "petrify";
  assert.throws(
    () =>
      new GameData(
        GameDataFile.parse(broken),
        [...gd.maps.values()].map(map => map.def),
      ),
    /petrify/,
  );
});

test("skills: passives are not cast; cones and lines hit what is inside; a dodged skillshot misses", async () => {
  const { p: player, world, pet, wilds } = await arena("Sk_A");
  try {
    const [w1, w2, w3, ...rest] = wilds();
    rest.forEach((wild: any, i: number) => place(world, wild, 70 + i * 3, 30));
    place(world, pet, 30, 0);
    place(world, w1, 30.4, 3); // ahead (+z)
    place(world, w2, 34, 0.6); // to the side
    place(world, w3, 30.3, 7); // far ahead, on the line only
    const hitsOn = (id: string) => (player.inbox[S2C.Hit] ?? []).filter((msg: any) => msg[0] === id && msg[9] === 0);

    assert.equal(
      (await player.room.request(Req.Cast, { skillId: "thick_hide" })).reason,
      "SKILL_LOCKED",
      "passives are never cast",
    );
    assert.ok(!world.combat.unlockedSkills(pet).some((skill: any) => skill.category === "passive"));

    const cone = await player.room.request(Req.Cast, { skillId: "test_cone", dx: 0, dz: 1 });
    assert.equal(cone.ok, true, JSON.stringify(cone));
    await until(() => hitsOn(w1.id).length >= 1);
    assert.equal(hitsOn(w2.id).length, 0, "beside the cone: missed");
    assert.equal(hitsOn(w3.id).length, 0, "beyond the cone: missed");

    pet.gcdUntil = 0;
    const line = await player.room.request(Req.Cast, { skillId: "test_line", dx: 0, dz: 1 });
    assert.equal(line.ok, true, JSON.stringify(line));
    assert.equal((pet.net.flags & EntityFlags.Rooted) !== 0, false, "a free cast does not root its caster");
    advance(world, 600);
    await until(() => hitsOn(w3.id).length >= 1);
    assert.equal(hitsOn(w2.id).length, 0, "beside the line: missed");

    // A skillshot (no homing) aimed away flies past.
    pet.gcdUntil = 0;
    pet.castingUntil = 0;
    pet.cooldowns.clear();
    const before = hitsOn(w2.id).length;
    const shot = await player.room.request(Req.Cast, { skillId: "ember", dx: -1, dz: 0 });
    assert.equal(shot.ok, true, JSON.stringify(shot));
    advance(world, 1500);
    assert.equal(hitsOn(w2.id).length, before, "aimed the other way: no hit");
  } finally {
    await player.room.leave();
  }
});

test("skills: rooted, slowed and free cast times; wild pets wind up longer and cast less often", async () => {
  const { p: player, world, pet, wilds } = await arena("Sk_B");
  try {
    const [w1] = wilds();
    place(world, pet, 30, 0);
    place(world, w1, 31, 0);
    const now = world.now();
    assert.equal((await player.room.request(Req.Cast, { skillId: "test_slowed" })).ok, true);
    assert.equal(world.combat.moveFactor(pet), 0.5, "a slowed cast halves its speed while it winds up");
    assert.ok(pet.rootedUntil < now + 100, "and does not root it");
    assert.equal(world.combat.moveFactor(pet, world.now() + 800), 1, "full speed once it went off");

    // Wild pets: extra wind-up (shown to players) and longer cooldowns.
    const skill = world.gd.skills.get("ember");
    const aim = { targetId: pet.id, dx: -1, dz: 0, aimX: pet.x, aimZ: pet.z };
    w1.mp = 999;
    const t0 = world.now();
    assert.equal(world.combat.tryCast(w1, skill, aim), null);
    assert.ok(Math.abs(w1.castingUntil - t0 - 500) < 20, "skillWindup is added to the cast time");
    assert.ok((w1.net.flags & EntityFlags.Rooted) !== 0, "a rooted wind-up holds the wild pet still");
    const cooldown = w1.cooldowns.get("ember") - t0;
    assert.ok(Math.abs(cooldown - skill.cooldown * 2 * 1000) < 20, `skillCooldownMultiplier: ${cooldown}`);
  } finally {
    await player.room.leave();
  }
});

test("skills: lifesteal, thorns, on-hit, low-HP and immunity passives", async () => {
  const { p: player, world, pet, wilds } = await arena("Sk_C");
  try {
    const [w1] = wilds();
    place(world, pet, 30, 0);
    place(world, w1, 31, 0);
    const gd = world.gd;

    // Lifesteal + on-hit burn (skills only).
    pet.hp = pet.stats.maxHp / 2;
    const hpBefore = pet.hp;
    world.combat.applyHit(pet, w1, gd.skills.get("tackle"));
    assert.ok(pet.hp > hpBefore, "lifesteal heals");
    assert.ok(
      w1.effects.some((effect: any) => effect.type === "burn"),
      "the on-hit trigger burns the target",
    );

    // Thorns: the attacker takes half of its hit back.
    const wildHp = w1.hp;
    pet.hp = pet.stats.maxHp;
    world.combat.applyHit(w1, pet, gd.skills.get("bite"));
    assert.ok(w1.hp < wildHp, "thorns hurt the attacker");

    // Low HP: crossing 30 % fires attackUp once (cooldown 20 s).
    world.effects.clear(pet);
    pet.hp = pet.stats.maxHp * 0.31;
    world.combat.applyTickDamage(w1, pet, Math.ceil(pet.stats.maxHp * 0.05));
    assert.ok(
      pet.effects.some((effect: any) => effect.type === "attackUp"),
      "low HP trigger",
    );
    world.effects.clear(pet);
    pet.hp = pet.stats.maxHp * 0.31;
    world.combat.applyTickDamage(w1, pet, Math.ceil(pet.stats.maxHp * 0.05));
    assert.ok(!pet.effects.some((effect: any) => effect.type === "attackUp"), "then on cooldown");

    // Immunity: sleep never lands.
    world.effects.apply(w1, pet, {
      type: "sleep",
      chance: 1,
      duration: 3,
      magnitude: 0,
      target: "target",
      everyHit: false,
    });
    assert.ok(!pet.effects.some((effect: any) => effect.type === "sleep"), "passive immunity");
  } finally {
    await player.room.leave();
  }
});

test("skills: out-of-combat regeneration follows the config", async () => {
  const { p: player, world, pet, wilds } = await arena("Sk_D");
  try {
    const [w1] = wilds();
    world.cfg.combat.outOfCombatRegen = 0.1;
    world.cfg.combat.regenDelay = 2;
    pet.stats = { ...pet.stats, hpRegen: 0 };
    pet.hp = 10;
    pet.lastHitAt = world.now();
    world.combat.regen(pet, 1, world.now() + 1000);
    assert.equal(pet.hp, 10, "in combat: no regeneration without an HP regen stat");
    world.combat.regen(pet, 1, world.now() + 2500);
    assert.ok(Math.abs(pet.hp - (10 + pet.stats.maxHp * 0.1)) < 1e-6, "out of combat: 10 % per second");
    w1.hp = 10;
    w1.lastHitAt = 0;
    world.combat.regen(w1, 1, world.now());
    assert.ok(Math.abs(w1.hp - (10 + w1.stats.maxHp * 0.02)) < 1e-6, "wild pets: wild.outOfCombatRegen");
  } finally {
    world.cfg.combat.outOfCombatRegen = 0.01;
    world.cfg.combat.regenDelay = 5;
    await player.room.leave();
  }
});
