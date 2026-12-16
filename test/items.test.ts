import "./_setup.js";
import fs from "node:fs";
import path from "node:path";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Req } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { GameData } from "../src/domain/catalog/GameData.js";
import { GameDataFile, MapFile } from "../src/domain/catalog/types.js";
import { statsOf } from "../src/domain/catalog/traits.js";
import { itemCooldownGroup, itemRestore } from "../src/domain/rules/ItemRules.js";
import { bootServer, newPlayer } from "./_helpers.js";
import { setGameData } from "../src/config/catalog.js";

/**
 * Recovery items: a cooldown shared by the item's group (by type unless it names one), a share of the max restored on
 * top of the flat power, items that only work out of combat, and the config's auto-use flag.
 */
function fixtureWithPotions(): GameData {
  const json = JSON.parse(fs.readFileSync(path.join(FIXTURE_GAMEDATA, "gamedata.json"), "utf8"));
  const potion = json.items.find((item: any) => item.id === "potion");
  Object.assign(potion, { power: 10, restorePercent: 0.25, cooldown: 3 });
  const ether = json.items.find((item: any) => item.id === "ether");
  Object.assign(ether, { cooldown: 3 });
  // Same type as the potion, its own group: not blocked by the potion's cooldown. Only out of combat.
  json.items.push({ id: "picnic", name: "Picnic", type: "Heal", power: 5, cooldownGroup: "food", inCombat: false });
  // Shares the potion's group (by type): blocked by it.
  json.items.push({ id: "potion_big", name: "Big Potion", type: "Heal", power: 999 });
  const mapsDir = path.join(FIXTURE_GAMEDATA, "maps");
  const maps = fs
    .readdirSync(mapsDir)
    .filter(name => name.endsWith(".json"))
    .map(name => MapFile.parse(JSON.parse(fs.readFileSync(path.join(mapsDir, name), "utf8"))));
  return new GameData(GameDataFile.parse(json), maps);
}

let colyseus: ColyseusTestServer;

before(async () => {
  setGameData(fixtureWithPotions());
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

test("items: missing fields get their defaults (no cooldown, no percent, usable in combat, auto use on)", () => {
  const file = GameDataFile.parse(JSON.parse(fs.readFileSync(path.join(FIXTURE_GAMEDATA, "gamedata.json"), "utf8")));
  const revive = file.items.find(item => item.id === "revive")!;
  assert.deepEqual([revive.cooldown, revive.restorePercent, revive.cooldownGroup, revive.inCombat], [0, 0, "", true]);
  assert.equal(file.config.items.autoUse, true);
  assert.equal(itemCooldownGroup(revive), "Revive");
  assert.equal(itemCooldownGroup({ cooldownGroup: "food", type: "Heal" }), "food");
  assert.equal(itemRestore({ power: 10, restorePercent: 0.25 }, 200), 60);
});

test("items: potions heal power + a share of the max, share a cooldown by group, some only out of combat", async () => {
  const player = await newPlayer("It_A", 1);
  const room = colyseus.getRoomById<WorldRoom>(player.room.roomId) as unknown as WorldRoom;
  const world = (room as any).world;
  const session = world.sessions.get(player.room.sessionId);
  try {
    const uid = player.profile.party[0].uid;
    const model = session.profile.pets.get(uid);
    const species = world.gd.species.get(model.speciesId);
    const st = statsOf(world.gd, species, model.level, model);
    for (const id of ["potion", "ether", "picnic", "potion_big"]) session.profile.addItem(world.gd, "bag", id, 5);
    const use = (itemId: string) => player.room.request(Req.UseItem, { itemId, petUid: uid });

    model.hp = 1;
    const first = await use("potion");
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(model.hp, Math.min(st.maxHp, Math.round(1 + 10 + 0.25 * st.maxHp)), "power + 25 % of the max");
    assert.equal(first.cooldown, 3);
    assert.equal(first.group, "Heal");

    // The same group (every Heal item without a group of its own) waits; other groups do not.
    const potions = session.profile.count("bag", "potion");
    model.hp = 1;
    assert.equal((await use("potion")).reason, "ITEM_COOLDOWN");
    assert.equal((await use("potion_big")).reason, "ITEM_COOLDOWN", "shares the Heal group");
    model.mp = 0;
    assert.equal((await use("ether")).ok, true, "Mana has its own cooldown");
    assert.equal((await use("picnic")).ok, true, "its own group");
    assert.equal(session.profile.count("bag", "potion"), potions, "a refused use costs nothing");

    // The cooldown ends.
    session.itemCooldowns.set("Heal", world.now() - 1);
    assert.equal((await use("potion_big")).ok, true);

    // Out of combat only: refused while the pet out fights.
    assert.equal((await player.room.request(Req.Summon, { petUid: uid })).ok, true);
    session.pet.hp = 1;
    session.lastFightAt = world.now();
    session.itemCooldowns.clear();
    assert.equal((await use("picnic")).reason, "IN_COMBAT");
    assert.equal((await use("potion")).ok, true, "a potion works in combat");
    session.lastFightAt = world.now() - (world.cfg.combat.regenDelay + 1) * 1000;
    session.pet.hp = 1;
    assert.equal((await use("picnic")).ok, true, "after the fight");
  } finally {
    await player.room.leave();
  }
});
