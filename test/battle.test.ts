import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { statsAt } from "../src/domain/rules/StatRules.js";
import { castRange, deliveryOf, effectiveCooldown, fanDirections } from "../src/domain/rules/CombatRules.js";
import { effectiveStats } from "../src/domain/rules/EffectRules.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { EntityFlags } from "../src/modules/world/schema/WorldState.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { GameData } from "../src/domain/catalog/GameData.js";
import { GameDataFile } from "../src/domain/catalog/types.js";
import { hashSeed, seededRng } from "../src/domain/rules/Rng.js";
import { bootServer, knockDown, newPlayer, until } from "./_helpers.js";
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

/** A player with a summoned pet in the meadow (outside the safe zone) and live, tough, idle wild pets. */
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

/** Runs the combat tick (pending hits, projectiles) up to `ms` of simulated time ahead. */
const advance = (world: any, ms: number, step = 50) => {
  const start = world.now();
  for (let t = step; t <= ms; t += step) world.combat.tick(step / 1000, start + t);
};

test("battle rules: deliveries, ranges, fans, basic attack cooldowns, data-driven statuses", () => {
  const gd = gameData();
  const sk = (id: string) => gd.skills.get(id)!;
  assert.equal(deliveryOf(sk("tackle")), "target", "auto: a damage skill without speed lands on its target");
  assert.equal(deliveryOf(sk("ember")), "projectile", "auto: a damage skill with a speed flies");
  assert.equal(deliveryOf(sk("heal_pulse")), "target", "auto: a heal lands on its target");
  assert.equal(deliveryOf(sk("flame_nova")), "area");
  assert.equal(castRange(sk("flame_nova")), 4, "an area around the caster reaches its radius");
  assert.equal(castRange(sk("rain_burst")), 10);
  assert.equal(castRange(sk("focus")), 0);

  const st = { ...statsAt(gd.species.get(1)!, 10), attackSpeed: 2, cooldownReduction: 0.5 };
  assert.equal(effectiveCooldown(sk("bite"), st), 0.5, "basic: cooldown / attack speed");
  assert.equal(effectiveCooldown(sk("ember_volley"), st), 3, "skill: cooldown - cooldown reduction");

  const fan = fanDirections(0, 1, 3, 90);
  assert.equal(fan.length, 3);
  assert.ok(Math.abs(fan[1].dx) < 1e-9 && Math.abs(fan[1].dz - 1) < 1e-9, "the middle shot goes straight");
  assert.ok(
    Math.abs(fan[0].dx + Math.SQRT1_2) < 1e-9 && Math.abs(fan[2].dx - Math.SQRT1_2) < 1e-9,
    "45 degrees each side",
  );
  const ring = fanDirections(0, 1, 4, 360);
  assert.ok(Math.abs(ring[2].dz + 1) < 1e-9, "a full circle spreads evenly");

  assert.equal(gd.statuses.size, gd.file.statuses.length, "every status of the data");
  assert.equal(gd.statusBits.get("stun"), 1, "bits follow the catalog order");
  assert.equal(gd.statusBits.get("regen"), 1 << 10);
  const base = statsAt(gd.species.get(1)!, 20);
  const stacked = effectiveStats(base, [{ type: "paralyze", magnitude: 0.3 }], gd.statuses);
  assert.ok(Math.abs(stacked.attackSpeed - base.attackSpeed * 0.7) < 1e-9 && stacked.moveSpeed < base.moveSpeed);
  const focus = effectiveStats(base, [{ type: "critUp", magnitude: 0.25 }], gd.statuses);
  assert.ok(Math.abs(focus.critRate - Math.min(1, base.critRate + 0.25)) < 1e-9, "critRate adds");

  // A skill effect must name a known status (or an instant effect).
  const broken = structuredClone(gd.file);
  broken.skills[0].effects = [
    { type: "petrify", chance: 1, duration: 1, magnitude: 0, target: "target", everyHit: false },
  ];
  assert.throws(
    () =>
      new GameData(
        GameDataFile.parse(broken),
        [...gd.maps.values()].map(map => map.def),
      ),
    /petrify/,
  );
});

test("battle: multi-hit target skill, projectile fan, piercing shot, pulsing area", async () => {
  const { p: player, world, pet, wilds } = await arena("Bat_A", 4, 30);
  try {
    const [w1, w2, w3, ...rest] = wilds();
    rest.forEach((wild: any, i: number) => place(world, wild, 70 + i * 3, 30));
    place(world, pet, 30, 0);
    place(world, w1, 31.5, 0);
    place(world, w2, 40, 10);
    place(world, w3, 40, -10);
    const hitsOn = (id: string) => (player.inbox[S2C.Hit] ?? []).filter((msg: any) => msg[0] === id && msg[9] === 0);

    // Fury Swipes: three hits on the same target, hitInterval apart, each one numbered.
    const swipes = await player.room.request(Req.Cast, { skillId: "fury_swipes", targetId: w1.id });
    assert.equal(swipes.ok, true, JSON.stringify(swipes));
    assert.equal(swipes.queued, false, "in range: cast at once");
    advance(world, 500);
    await until(() => hitsOn(w1.id).length >= 3);
    assert.deepEqual(
      hitsOn(w1.id).map((msg: any) => [msg[7], msg[8]]),
      [
        [0, 3],
        [1, 3],
        [2, 3],
      ],
    );

    // Ember Volley: three projectiles in a 30 degree fan; aimed straight ahead, the middle one hits w1.
    pet.gcdUntil = 0;
    pet.cooldowns.clear();
    const before = hitsOn(w1.id).length;
    assert.equal((await player.room.request(Req.Cast, { skillId: "ember_volley", targetId: w1.id })).ok, true);
    assert.equal((world.combat as any).projectiles.length, 3, "three projectiles in flight");
    advance(world, 1000);
    await until(() => hitsOn(w1.id).length > before);

    // Flame Nova: area around the caster, three pulses, every enemy inside on every pulse.
    pet.gcdUntil = 0;
    place(world, w2, 32, 2);
    place(world, w3, 28, -2);
    const nova = await player.room.request(Req.Cast, { skillId: "flame_nova" });
    assert.equal(nova.ok, true, JSON.stringify(nova));
    advance(world, 1200);
    await until(() =>
      [w1, w2, w3].every((wild: any) => hitsOn(wild.id).filter((msg: any) => msg[8] === 3).length >= 3),
    );
  } finally {
    await player.room.leave();
  }
});

test("battle: basic attack ignores the global cooldown and works while silenced; skills do not", async () => {
  const { p: player, world, pet, wilds } = await arena("Bat_B", 1, 20);
  try {
    const [w1] = wilds();
    place(world, pet, 30, 0);
    place(world, w1, 31.2, 0);
    pet.manual = true; // cast on the spot, no walking
    assert.equal((await player.room.request(Req.Cast, { skillId: "ember", targetId: w1.id })).ok, true);
    const bite = await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id });
    assert.equal(bite.ok, true, `basic attack during the global cooldown: ${JSON.stringify(bite)}`);
    assert.equal((await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id })).reason, "COOLDOWN");

    world.effects.apply(null, pet, {
      type: "silence",
      chance: 1,
      duration: 5,
      magnitude: 0,
      target: "target",
      everyHit: false,
    });
    pet.cooldowns.clear();
    pet.gcdUntil = 0;
    assert.equal((await player.room.request(Req.Cast, { skillId: "ember", targetId: w1.id })).reason, "SILENCED");
    assert.equal((await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id })).ok, true);
    assert.equal(
      (await player.room.request(Req.Cast, { skillId: "tackle", targetId: "nope" })).reason,
      "SILENCED",
      "crowd control is checked first",
    );
    // A basic attack never costs mana, whatever its mpCost says.
    const biteDef = world.gd.skills.get("bite");
    const biteCost = biteDef.mpCost;
    biteDef.mpCost = 50;
    try {
      pet.cooldowns.clear();
      pet.mp = 0;
      const free = await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id });
      assert.equal(free.ok, true, `basic attack without mana: ${JSON.stringify(free)}`);
      assert.ok(pet.mp < 50, "nothing was charged");
    } finally {
      biteDef.mpCost = biteCost;
    }
    // A skill of another species, or past the skill slots, is refused.
    assert.equal((await player.room.request(Req.Cast, { skillId: "spit", targetId: w1.id })).reason, "SKILL_LOCKED");
  } finally {
    await player.room.leave();
  }
});

test("battle: in follow mode the pet walks into range, auto attacks, and stops when told", async () => {
  const { p: player, world, s: session, pet, wilds } = await arena("Bat_C", 1, 20);
  try {
    const [w1] = wilds();
    place(world, pet, 33, 0);
    place(world, w1, 43, 0);
    const reply = await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id, auto: true });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.queued, true);
    assert.equal(pet.order.repeat, true);
    const start = world.now();
    for (let t = 50; t <= 4000; t += 50) {
      (world as any).updatePet(session, pet, 0.05, start + t);
      world.combat.tick(0.05, start + t);
    }
    assert.ok(Math.hypot(pet.x - w1.x, pet.z - w1.z) <= 2.2 + 0.1, "walked into bite range");
    await until(() => (player.inbox[S2C.Hit] ?? []).filter((msg: any) => msg[0] === w1.id).length >= 2);
    assert.ok(pet.order, "still auto attacking");

    // A skill ordered meanwhile goes first, then the auto attack resumes.
    pet.gcdUntil = 0;
    const swipes = await player.room.request(Req.Cast, { skillId: "fury_swipes", targetId: w1.id });
    assert.equal(swipes.ok, true);
    assert.equal(pet.order?.repeat ?? true, true, "in range: cast at once, the auto attack stays");

    assert.equal((await player.room.request(Req.PetStop, {})).ok, true);
    assert.equal(pet.order, null);

    // Too far from the tamer: refused instead of running off.
    place(world, w1, 35 + 80, 0);
    world.combat.tick(0.05, world.now());
    assert.equal((await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id })).reason, "OUT_OF_RANGE");
  } finally {
    await player.room.leave();
  }
});

test("battle: a defeated wild pet may stay down; only its defeater captures it, until it fades", async () => {
  const { p: player, world, s: session, pet, wilds } = await arena("Bat_D", 1, 30);
  const other = await newPlayer("Bat_D2", 1);
  try {
    const [w1, w2] = wilds();
    place(world, pet, 30, 0);
    place(world, w1, 31, 0);
    // Deterministic: certain to stay down, a seeded world rng, and one HP that cannot grow back. (The flake: the room
    // ticks while the Cast request is in flight, and out-of-combat regen (1% of the 99999 max HP per second) healed
    // w1 past the bite's damage before it landed.)
    const species = w1.species;
    const chance = species.downedChance;
    const rng = world.rng;
    species.downedChance = 1;
    world.rng = seededRng(hashSeed("battle:downed"));
    w1.stats = { ...w1.stats, maxHp: 1, hpRegen: 0 };
    w1.hp = 1;
    world.syncVitals(w1);
    pet.manual = true;
    try {
      assert.equal((await player.room.request(Req.Cast, { skillId: "bite", targetId: w1.id })).ok, true);
    } finally {
      species.downedChance = chance;
      world.rng = rng;
    }
    assert.ok(w1.dead && w1.net.flags & EntityFlags.Downed, "down, flagged");
    await until(() => (player.inbox[S2C.Died] ?? []).some((msg: any) => msg[0] === w1.id && msg[2] === 1));
    await until(() => (player.inbox[S2C.Exp] ?? []).length > 0, 3000);

    // A living wild pet cannot be captured (capture.downedOnly), another tamer cannot take this one.
    place(world, w2, session.tamer.x + 2, 0);
    assert.equal(
      (await player.room.request(Req.Capture, { targetId: w2.id, itemId: "captureball" })).reason,
      "NOT_DOWNED",
    );
    const otherSession = [...world.sessions.values()].find((one: any) => one.client.sessionId === other.room.sessionId);
    if (otherSession) {
      otherSession.tamer.x = 33;
      otherSession.tamer.z = 0;
      world.moved(otherSession.tamer);
      assert.equal(
        (await other.room.request(Req.Capture, { targetId: w1.id, itemId: "captureball" })).reason,
        "NOT_YOUR_CATCH",
      );
    }

    // The defeater captures it (a downed pet counts as 0 HP); it joins with downedCaptureHp.
    // (The species is random: rare ones have low odds, so the odds are forced for the test.)
    const { minChance, maxChance } = world.cfg.capture;
    world.cfg.capture.minChance = world.cfg.capture.maxChance = 1;
    let captured: any = null;
    try {
      const reply = await player.room.request(Req.Capture, { targetId: w1.id, itemId: "captureball" });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      if (reply.success) captured = reply.pet;
    } finally {
      world.cfg.capture.minChance = minChance;
      world.cfg.capture.maxChance = maxChance;
    }
    assert.ok(captured, "captured while down");
    const model = session.profile.pets.get(captured.uid);
    assert.ok(model.hp > 0, "joins the party able to fight (capture.downedCaptureHp)");
    assert.ok(!world.fighters.has(w1.id), "removed from the world");

    // Downed time runs out: the body fades and the spot respawns it later.
    const w3 = wilds()[0];
    knockDown(world, session, w3);
    world.wild.tick(0.1, w3.downedUntil - 10);
    assert.ok(world.fighters.has(w3.id), "still down");
    world.wild.tick(0.1, w3.downedUntil + 10);
    assert.ok(!world.fighters.has(w3.id), "faded");
  } finally {
    await player.room.leave();
    await other.room.leave();
  }
});

test("battle: sleep breaks on damage, bleed stacks, cleanse / dispel, debuff skills deal no damage", async () => {
  const { p: player, world, pet, wilds } = await arena("Bat_E", 3, 30);
  try {
    const [w1] = wilds();
    place(world, pet, 30, 0);
    place(world, w1, 31.5, 0);
    pet.manual = true;
    const hp = w1.hp;
    assert.equal((await player.room.request(Req.Cast, { skillId: "lullaby", targetId: w1.id })).ok, true);
    assert.equal(w1.hp, hp, "a debuff skill deals no damage");
    assert.ok(world.effects.has(w1, "sleep") && world.effects.isStunned(w1), "asleep: cannot act");
    await until(() => (player.inbox[S2C.Status] ?? []).some((msg: any) => msg[0] === w1.id && msg[3] === 1));
    world.combat.applyHit(pet, w1, world.gd.skills.get("tackle"));
    assert.ok(!world.effects.has(w1, "sleep"), "woken up by the hit");
    // Any damage wakes it (damage over time, thorns...), except the ticks of the sleep status itself.
    w1.immunities.clear();
    const sleep = { type: "sleep", chance: 1, duration: 5, magnitude: 0, target: "target", everyHit: false };
    world.effects.apply(pet, w1, sleep);
    assert.ok(world.effects.has(w1, "sleep"));
    world.combat.applyTickDamage(pet, w1, 3, "sleep");
    assert.ok(world.effects.has(w1, "sleep"), "its own damage over time does not wake it");
    world.combat.applyTickDamage(pet, w1, 3, "burn");
    assert.ok(!world.effects.has(w1, "sleep"), "woken up by damage over time");

    const bleed = { type: "bleed", chance: 1, duration: 5, magnitude: 0.05, target: "target", everyHit: false };
    for (let i = 0; i < 7; i++) world.effects.apply(pet, w1, bleed);
    const effect = w1.effects.find((x: any) => x.type === "bleed");
    assert.equal(effect.stacks, 5, "stacks up to maxStacks");
    const status = w1.net.status;
    assert.ok(status & world.gd.statusBits.get("bleed"));

    world.effects.apply(pet, w1, { ...bleed, type: "attackUp", magnitude: 0.2 });
    world.effects.apply(pet, w1, { ...bleed, type: "cleanse" });
    assert.ok(!world.effects.has(w1, "bleed") && world.effects.has(w1, "attackUp"), "cleanse: debuffs only");
    world.effects.apply(pet, w1, { ...bleed, type: "dispel" });
    assert.ok(!world.effects.has(w1, "attackUp"), "dispel: buffs");

    // A custom instant effect registered by a game module (src/game-modules/extra-effects.ts).
    w1.stats = { ...w1.stats, maxMp: 100 };
    w1.mp = 100;
    pet.mp = 0;
    world.effects.apply(pet, w1, { ...bleed, type: "manaDrain", magnitude: 0.25 });
    assert.equal(w1.mp, 75, "drained");
    assert.equal(pet.mp, Math.min(pet.stats.maxMp, 25), "given to the caster");
    assert.ok(world.gd.isEffectType("manaDrain"), "custom effects pass the data validation");

    // Immunities come first: a held item immune to knockback (ItemData › Immune To) stops the push.
    const charm = world.gd.items.get("clear_charm");
    charm.held.immune.push("knockback");
    pet.model.heldItemId = "clear_charm";
    try {
      const x = pet.x;
      world.effects.apply(w1, pet, { ...bleed, type: "knockback", magnitude: 2 });
      assert.equal(pet.x, x, "not pushed");
      pet.model.heldItemId = null;
      world.effects.apply(w1, pet, { ...bleed, type: "knockback", magnitude: 2 });
      assert.ok(pet.x < x, "pushed without the item");
    } finally {
      charm.held.immune.pop();
      pet.model.heldItemId = null;
    }
  } finally {
    await player.room.leave();
  }
});
