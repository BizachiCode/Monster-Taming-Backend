import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { PetInstance } from "../src/infrastructure/database/entities/PetInstance.js";
import { statsOf } from "../src/domain/catalog/traits.js";
import { petStats, statsAt } from "../src/domain/rules/StatRules.js";
import { EntityFlags } from "../src/modules/world/schema/WorldState.js";
import { Req } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { bootServer, newPlayer, until, knockDown } from "./_helpers.js";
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

const worldOf = (roomId: string) => (colyseus.getRoomById<WorldRoom>(roomId) as unknown as any).world;

test("traits: nature, IVs and held items shape the stats", () => {
  const gd = gameData();
  const sp = gd.species.get(1)!;
  const cfg = gd.config.pets;
  const base = statsAt(sp, 20);
  assert.deepEqual(
    petStats(sp, 20, { ivHp: 0, ivDamage: 0, ivDefense: 0 }, cfg),
    base,
    "neutral + IV 0 = species stats",
  );
  const brave = petStats(
    sp,
    20,
    { nature: { up: "damage", down: "moveSpeed" }, ivHp: 31, ivDamage: 31, ivDefense: 0 },
    cfg,
  );
  assert.equal(brave.damage, Math.floor(base.damage * 1.1 * 1.1 + 1e-9), "IV 31 (+10%) and Brave (+10%)");
  assert.equal(brave.maxHp, Math.floor(base.maxHp * 1.1 + 1e-9));
  assert.equal(brave.defense, base.defense);
  assert.ok(Math.abs(brave.moveSpeed - Math.max(0.5, base.moveSpeed * 0.9)) < 1e-9);
  const banded = statsOf(gd, sp, 20, {
    nature: "",
    ivHp: 0,
    ivDamage: 0,
    ivDefense: 0,
    shiny: false,
    heldItemId: "power_band",
  });
  assert.equal(banded.damage, Math.floor(base.damage * 1.1 + 1e-9), "Power Band +10% damage");
});

test("traits: wild pets are born with them, capture keeps them, shiny shows", async () => {
  const gd = gameData();
  const prev = gd.config.pets.shinyChance;
  gd.config.pets.shinyChance = 1;
  const player = await newPlayer("Trait_A", 1);
  try {
    assert.ok(
      player.profile.party[0].nature && player.profile.party[0].ivs.hp >= 0 && player.profile.party[0].shiny === true,
      "starter rolled (shiny forced)",
    );
    const world = worldOf(player.room.roomId);
    const session = world.sessions.get(player.room.sessionId);
    session.tamer.x = 35;
    session.tamer.z = 0;
    world.moved(session.tamer);
    world.grid.setObserver(session, 35, 0);
    assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
    assert.ok(session.pet.net.flags & EntityFlags.Shiny, "summoned shiny flag");
    world.wild.tick(0.1, world.now() + 2000);
    world.wild.tick(0.1, world.now() + 4000);
    const wild: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
    assert.ok(wild.net.flags & EntityFlags.Shiny, "wild shiny flag");
    assert.equal(wild.stats.maxHp, statsOf(gd, wild.species, wild.level, wild.ind).maxHp, "wild stats use its traits");
    wild.x = session.tamer.x + 3;
    wild.z = session.tamer.z;
    world.moved(wild);
    knockDown(world, session, wild);
    let pet: any = null;
    for (let i = 0; i < 10 && !pet; i++) {
      const reply = await player.room.request(Req.Capture, { targetId: wild.id, itemId: "captureball" });
      if (reply.success) pet = reply.pet;
    }
    assert.ok(pet, "captured");
    assert.equal(pet.nature, wild.ind.nature);
    assert.deepEqual(pet.ivs, { hp: wild.ind.ivHp, damage: wild.ind.ivDamage, defense: wild.ind.ivDefense });
    assert.equal(pet.shiny, true);

    // Saved with the pet.
    await player.room.leave();
    let row: PetInstance | null = null;
    for (let i = 0; i < 50 && !row; i++) {
      row = await dataSource().getRepository(PetInstance).findOneBy({ id: pet.uid });
      if (!row) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(row);
    assert.equal(row!.nature, pet.nature);
    assert.equal(row!.ivDamage, pet.ivs.damage);
    assert.equal(row!.shiny, true);
  } finally {
    gd.config.pets.shinyChance = prev;
  }
});

test("held items: equip / swap / unequip, live stats, on-hit effect, immunity, flag", async () => {
  const gd = gameData();
  const player = await newPlayer("Trait_B", 1);
  try {
    const world = worldOf(player.room.roomId);
    const session = world.sessions.get(player.room.sessionId);
    const uid = player.profile.party[0].uid;
    for (const id of ["power_band", "iron_shell", "poison_barb", "clear_charm"])
      session.profile.addItem(gd, "bag", id, 1);
    assert.equal(
      (await player.room.request(Req.PetEquip, { petUid: uid, itemId: "potion" })).reason,
      "NOT_A_HELD_ITEM",
    );
    assert.equal(
      (await player.room.request(Req.PetEquip, { petUid: "nope", itemId: "power_band" })).reason,
      "UNKNOWN_PET",
    );

    session.tamer.x = 35;
    session.tamer.z = 0;
    world.moved(session.tamer);
    world.grid.setObserver(session, 35, 0);
    assert.equal((await player.room.request(Req.Summon, { petUid: uid })).ok, true);
    const plain = session.pet.stats.damage;
    const eq = await player.room.request(Req.PetEquip, { petUid: uid, itemId: "power_band" });
    assert.equal(eq.ok, true, JSON.stringify(eq));
    assert.equal(eq.pet.heldItemId, "power_band");
    assert.ok(session.pet.stats.damage > plain, "live stats updated");
    assert.equal(session.profile.count("bag", "power_band"), 0);
    assert.equal((await player.room.request(Req.PetEquip, { petUid: uid, itemId: "iron_shell" })).ok, true);
    assert.equal(session.profile.count("bag", "power_band"), 1, "swapped item back in the bag");
    assert.equal((await player.room.request(Req.PetRelease, { petUid: uid })).reason, "LAST_PARTY_PET");
    assert.equal((await player.room.request(Req.PetUnequip, { petUid: uid })).ok, true);
    assert.equal(session.profile.count("bag", "iron_shell"), 1);
    assert.equal((await player.room.request(Req.PetUnequip, { petUid: uid })).reason, "NOT_EQUIPPED");

    // Poison Barb (forced to always proc) poisons on hit.
    const barb = gd.items.get("poison_barb")!.held!;
    const chance = barb.onHit!.chance;
    barb.onHit!.chance = 1;
    try {
      assert.equal((await player.room.request(Req.PetEquip, { petUid: uid, itemId: "poison_barb" })).ok, true);
      world.wild.tick(0.1, world.now() + 2000);
      world.wild.tick(0.1, world.now() + 4000);
      const wild: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild" && !fighter.dead);
      wild.stats = { ...wild.stats, maxHp: 99999 };
      wild.hp = 99999;
      world.combat.applyHit(session.pet, wild, gd.skills.get("tackle"));
      assert.ok(
        wild.effects.some((effect: any) => effect.type === "poison"),
        "barb poisoned the target",
      );

      // Clear Charm: immune to stun.
      assert.equal((await player.room.request(Req.PetEquip, { petUid: uid, itemId: "clear_charm" })).ok, true);
      world.effects.apply(wild, session.pet, { type: "stun", chance: 1, duration: 3, magnitude: 0, target: "target" });
      assert.ok(!session.pet.effects.some((effect: any) => effect.type === "stun"), "immune");
    } finally {
      barb.onHit!.chance = chance;
    }

    // A pet holding an item cannot be released.
    const extra = session.profile.addPet(gd, 10, 4, "world", {
      nature: "",
      ivHp: 0,
      ivDamage: 0,
      ivDefense: 0,
      shiny: false,
    });
    assert.equal((await player.room.request(Req.PetEquip, { petUid: extra.id, itemId: "power_band" })).ok, true);
    assert.equal((await player.room.request(Req.PetRelease, { petUid: extra.id })).reason, "UNEQUIP_FIRST");

    gd.config.features.heldItems = false;
    try {
      assert.equal((await player.room.request(Req.PetUnequip, { petUid: extra.id })).reason, "FEATURE_DISABLED");
    } finally {
      gd.config.features.heldItems = true;
    }
    await until(() => true);
  } finally {
    await player.room.leave();
  }
});
