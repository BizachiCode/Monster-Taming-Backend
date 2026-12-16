import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { expToNext, addExp } from "../src/domain/rules/ExpRules.js";
import { statsAt } from "../src/domain/rules/StatRules.js";
import { computeDamage, elementMultiplier, manaCost } from "../src/domain/rules/CombatRules.js";
import { MASTER_CAPTURE_RATE, captureChance } from "../src/domain/rules/CaptureRules.js";
import { seededRng } from "../src/domain/rules/Rng.js";
import { validateMove, newMoveState, tamerSpeeds } from "../src/modules/world/systems/movement.js";
import { SpatialGrid } from "../src/domain/world/SpatialGrid.js";
import { WalkGrid } from "../src/domain/catalog/WalkGrid.js";
import { MoveMode } from "../src/modules/world/protocol.js";
import { loadGameData } from "../src/config/catalog.js";
import { GameData, MapData } from "../src/domain/catalog/GameData.js";
import { GameDataFile, MapFile } from "../src/domain/catalog/types.js";
import { CUSTOM_EFFECTS } from "../src/domain/rules/EffectRules.js";

const gd = loadGameData(FIXTURE_GAMEDATA);
const cfg = gd.config;

test("exp curve is monotonic and level ups carry over", () => {
  let prev = 0;
  for (let level = 1; level < cfg.tamer.maxLevel; level++) {
    const value = expToNext(cfg.tamer, level);
    assert.ok(value >= prev, `level ${level}`);
    prev = value;
  }
  assert.equal(expToNext(cfg.tamer, 1), 100);
  assert.equal(expToNext(cfg.tamer, cfg.tamer.maxLevel - 1), 50000);
  const st = { level: 1, exp: 0 };
  assert.equal(addExp(cfg.tamer, st, 150), 1);
  assert.equal(st.level, 2);
  assert.equal(st.exp, 50);
});

test("stats scale with level", () => {
  const sp = gd.species.get(1)!;
  assert.equal(statsAt(sp, 1).maxHp, 60);
  assert.equal(statsAt(sp, 11).maxHp, Math.floor(60 * 1.8));
  assert.equal(statsAt(sp, 1).critMultiplier, 1.5);
});

test("element multipliers and damage", () => {
  const fire = gd.elements.get("fire");
  assert.equal(elementMultiplier(cfg, fire, ["grass"]), 1.5);
  assert.equal(elementMultiplier(cfg, fire, ["water"]), 0.5);
  assert.equal(elementMultiplier(cfg, fire, []), 1);
  const attacker = statsAt(gd.species.get(1)!, 5);
  const defender = statsAt(gd.species.get(10)!, 3);
  const noCrit = computeDamage(cfg, gd.skills.get("ember")!, { ...attacker, critRate: 0 }, defender, 1.5, seededRng(1));
  const raw = (12 + attacker.damage) * (100 / (100 + defender.defense)) * 1.5;
  assert.equal(noCrit.amount, Math.round(raw));
  const crit = computeDamage(cfg, gd.skills.get("ember")!, { ...attacker, critRate: 1 }, defender, 1.5, seededRng(1));
  assert.equal(crit.amount, Math.round(raw * 1.5));
});

test("capture chance grows as hp drops and respects bounds", () => {
  const full = captureChance(cfg, "Common", 100, 100, 1, 1);
  const low = captureChance(cfg, "Common", 1, 100, 1, 1);
  assert.ok(low > full);
  assert.ok(Math.abs(full - 1 / 3) < 1e-9);
  assert.equal(captureChance(cfg, "Common", 0, 100, 1, 10), cfg.capture.maxChance);
  assert.equal(captureChance(cfg, "Legendary", 100, 100, 50, 0.01), cfg.capture.minChance);
  // A master orb always catches: capture.maxChance does not cap it, whatever the pet.
  assert.equal(captureChance(cfg, "Legendary", 100, 100, 99, MASTER_CAPTURE_RATE), 1);
  assert.equal(captureChance(cfg, "Legendary", 0, 100, 1, MASTER_CAPTURE_RATE - 1), cfg.capture.maxChance);
});

test("basic attacks cost no mana; species HP leech is a share of the damage", () => {
  const basic = { ...gd.skills.get("bite")!, category: "basic" as const, mpCost: 12 };
  const skill = { ...gd.skills.get("ember")!, category: "skill" as const, mpCost: 12 };
  assert.equal(manaCost(basic), 0);
  assert.equal(manaCost(skill), 12);
  const sp = gd.species.get(1)!;
  assert.equal(statsAt(sp, 1).hpLeech, 0);
  assert.equal(
    statsAt({ ...sp, stats: { ...sp.stats, BaseHPLeech: 15 } }, 30).hpLeech,
    0.15,
    "a percent, not scaled by level",
  );
  assert.equal(statsAt({ ...sp, stats: { ...sp.stats, BaseHPLeech: 250 } }, 1).hpLeech, 1);
});

/** Builds a catalog from a changed copy of the fixture (throws "Invalid game data" when the references are wrong). */
const catalogWith = (change: (file: GameDataFile) => void) => {
  const file = structuredClone(gd.file);
  change(file);
  return new GameData(
    GameDataFile.parse(file),
    [...gd.maps.values()].map(map => map.def),
  );
};

test("game data: duplicate ids are refused with the id and how many use it", () => {
  assert.throws(
    () => catalogWith(file => file.species.push({ ...file.species[0], name: "Copy" })),
    new RegExp(`pet id ${gd.file.species[0].id} is used by 2 species`),
  );
  assert.throws(
    () => catalogWith(file => file.skills.push({ ...file.skills[1] })),
    new RegExp(`skill id '${gd.file.skills[1].id}' is used by 2 skills`),
  );
  assert.throws(
    () => catalogWith(file => file.items.push({ ...file.items[0] }, { ...file.items[0] })),
    new RegExp(`item id '${gd.file.items[0].id}' is used by 3 items`),
  );
  assert.throws(
    () => catalogWith(file => file.quests.push({ ...file.quests[0] })),
    new RegExp(`quest id '${gd.file.quests[0].id}' is used by 2 quests`),
  );
  assert.throws(
    () => catalogWith(file => file.statuses.push({ ...file.statuses[0] })),
    new RegExp(`status id '${gd.file.statuses[0].id}' is used by 2 statuses`),
  );
});

test("game data: held items may block instant effects; custom effects must be registered", () => {
  const held = gd.file.items.findIndex(item => item.held);
  assert.doesNotThrow(() => catalogWith(file => file.items[held].held!.immune.push("knockback")));
  const pull = { type: "pull", chance: 1, duration: 0, magnitude: 2, target: "target" as const, everyHit: false };
  assert.throws(() => catalogWith(file => file.skills[0].effects.push(pull)), /registerEffect\("pull"\)/);
  CUSTOM_EFFECTS.add("pull");
  try {
    assert.doesNotThrow(() => catalogWith(file => file.skills[0].effects.push(pull)));
  } finally {
    CUSTOM_EFFECTS.delete("pull");
  }
});

test("downed chance: a species' own, or capture.downedChance when it has none (null or negative)", () => {
  const sp = gd.species.get(1)!;
  assert.equal(gd.downedChanceOf({ ...sp, downedChance: null }), cfg.capture.downedChance);
  assert.equal(gd.downedChanceOf({ ...sp, downedChance: -1 }), cfg.capture.downedChance);
  assert.equal(gd.downedChanceOf({ ...sp, downedChance: 0 }), 0);
  assert.equal(gd.downedChanceOf({ ...sp, downedChance: 0.8 }), 0.8);
  assert.equal(gd.downedChanceOf({ ...sp, downedChance: -1, catchable: false }), 0);
  const parsed = catalogWith(file => (file.species[0].downedChance = -1));
  assert.equal(parsed.downedChanceOf(parsed.species.get(gd.file.species[0].id)!), cfg.capture.downedChance);
});

test("movement: honest movement accepted, speed hack clamped, dash cooldown enforced", () => {
  const map = gd.maps.get("world")!;
  const body = { id: "t", net: null as never, x: 0, y: 0, z: 0, yaw: 0 };
  const st = newMoveState(0);
  const speeds = tamerSpeeds(cfg);
  // 100 ms at run speed (6 m/s) = 0.6 m
  let t = 0;
  let seq = 0;
  for (let i = 0; i < 10; i++) {
    t += 100;
    const result = validateMove(
      cfg,
      map,
      body,
      st,
      { seq: ++seq, x: body.x + 0.6, y: 0, z: 0, yaw: 90, mode: MoveMode.Run },
      speeds,
      t,
      false,
    );
    assert.equal(result.corrected, false, `step ${i}`);
  }
  assert.ok(Math.abs(body.x - 6) < 1e-6);

  // speed hack: 5 m in 100 ms
  t += 100;
  const hack = validateMove(
    cfg,
    map,
    body,
    st,
    { seq: ++seq, x: body.x + 5, y: 0, z: 0, yaw: 90, mode: MoveMode.Run },
    speeds,
    t,
    false,
  );
  assert.equal(hack.corrected, true);
  assert.ok(hack.violation);
  assert.ok(body.x < 6 + 5);

  // stale sequence is ignored
  const stale = validateMove(
    cfg,
    map,
    body,
    st,
    { seq: 1, x: 100, y: 0, z: 0, yaw: 0, mode: MoveMode.Run },
    speeds,
    t + 100,
    false,
  );
  assert.equal(stale.applied, false);

  // dash then immediate second dash: the second one is downgraded to run
  const st2 = newMoveState(0);
  validateMove(
    cfg,
    map,
    body,
    st2,
    { seq: 1, x: body.x, y: 0, z: 0, yaw: 0, mode: MoveMode.Dash },
    speeds,
    1000,
    false,
  );
  assert.equal(st2.mode, MoveMode.Dash);
  validateMove(
    cfg,
    map,
    body,
    st2,
    { seq: 2, x: body.x, y: 0, z: 0, yaw: 0, mode: MoveMode.Dash },
    speeds,
    1600,
    false,
  );
  assert.equal(st2.mode, MoveMode.Run);
});

test("movement: swim speed, jump height cap and gliders that never climb", () => {
  const map = gd.maps.get("world")!;
  const speeds = tamerSpeeds(cfg);
  const move = cfg.movement;
  const body = { id: "t", net: null as never, x: 0, y: 0, z: 0, yaw: 0 };
  const st = newMoveState(0);
  let t = 0;
  let seq = 0;
  const claim = (x: number, y: number, mode: number) => {
    t += 100;
    return validateMove(cfg, map, body, st, { seq: ++seq, x, y, z: 0, yaw: 0, mode }, speeds, t, false);
  };

  // Swimming at swim speed is fine; running speed in the water is clamped.
  for (let i = 0; i < 5; i++) assert.equal(claim(body.x + move.swimSpeed * 0.1, 0, MoveMode.Swim).corrected, false);
  t += 2000; // let the burst budget drain back to its cap
  claim(body.x, 0, MoveMode.Swim);
  let clamped = false;
  for (let i = 0; i < 12; i++) clamped ||= claim(body.x + move.runSpeed * 0.1, 0, MoveMode.Swim).corrected;
  assert.ok(clamped, "running speed while swimming is clamped");

  // A jump from the ground rises freely up to its height; a fly hack is capped and reported.
  claim(body.x, 0, MoveMode.Idle);
  assert.equal(claim(body.x, move.jumpHeight, MoveMode.Air).corrected, false);
  const fly = claim(body.x, move.jumpHeight + 1.5, MoveMode.Air);
  assert.equal(fly.corrected, true);
  assert.equal(fly.violation?.kind, "fly");
  assert.ok(body.y <= move.jumpHeight * move.speedTolerance + 0.35 + 1e-6);

  // A glider sinks; climbing with it is refused.
  assert.equal(claim(body.x, body.y - 0.2, MoveMode.Glide).corrected, false);
  const before = body.y;
  const up = claim(body.x, before + 2, MoveMode.Glide);
  assert.equal(up.corrected, true);
  assert.ok(body.y <= before + 0.3 + 1e-6);
});

test("movement: tamers swim across water, pets (and walkers) are kept out of it", () => {
  // 6x1 strip: land, land, water, water, land, land (1 m cells)
  const grid = (rle: number[]) => ({ originX: 0, originZ: 0, cellSize: 1, width: 6, height: 1, rle });
  const map = new MapData(
    MapFile.parse({
      id: "lake",
      bounds: { minX: 0, minZ: 0, maxX: 6, maxZ: 1 },
      walkable: grid([0, 2, 2, 2]),
      swimmable: grid([2, 2, 2]),
    }),
  );
  assert.equal(map.segmentPassable(0.5, 0.5, 5.5, 0.5, false), false);
  assert.equal(map.segmentPassable(0.5, 0.5, 5.5, 0.5, true), true);

  const speeds = tamerSpeeds(cfg);
  const across = (canSwim: boolean) => {
    const body = { id: "t", net: null as never, x: 1.5, y: 0, z: 0.5, yaw: 0 };
    const st = newMoveState(0);
    st.budget = 10;
    return validateMove(
      cfg,
      map,
      body,
      st,
      { seq: 1, x: 3, y: 0, z: 0.5, yaw: 0, mode: MoveMode.Swim }, // from land into the water
      speeds,
      1000,
      false,
      canSwim,
    );
  };
  assert.equal(across(true).corrected, false);
  assert.equal(across(false).corrected, true);
});

test("walk grid blocks walls", () => {
  // 4x1 grid: walkable, walkable, blocked, walkable
  const grid = WalkGrid.fromRle({ originX: 0, originZ: 0, cellSize: 1, width: 4, height: 1, rle: [0, 2, 1, 1] });
  assert.equal(grid.isWalkable(0.5, 0.5), true);
  assert.equal(grid.isWalkable(2.5, 0.5), false);
  assert.equal(grid.segmentWalkable(0.5, 0.5, 1.5, 0.5), true);
  assert.equal(grid.segmentWalkable(0.5, 0.5, 3.5, 0.5), false);
});

test("walls: brushing one holds the body without penalty, going through is a violation, above passes", () => {
  // 6x1 grid of 1 m: walkable x 0-3, a rock at x 3-4 (top 1.2 m), walkable x 4-6.
  const map = new MapData(
    MapFile.parse({
      id: "wall-test",
      bounds: { minX: 0, minZ: 0, maxX: 6, maxZ: 1 },
      walkable: {
        originX: 0,
        originZ: 0,
        cellSize: 1,
        width: 6,
        height: 1,
        rle: [0, 3, 1, 2],
        tops: [-32768, 3, 12, 1, -32768, 2],
      },
    }),
  );
  const speeds = tamerSpeeds(cfg);
  const move = (from: { x: number; y: number }, x: number, y: number, mode: MoveMode) => {
    const body = { id: "t", net: null as never, x: from.x, y: from.y, z: 0.5, yaw: 0 };
    const st = newMoveState(0);
    st.budget = 100;
    const result = validateMove(cfg, map, body, st, { seq: 1, x, y, z: 0.5, yaw: 90, mode }, speeds, 1000, false);
    return { result, body };
  };
  // Walking into the rock: stopped at its edge, no violation.
  const brush = move({ x: 2.2, y: 0 }, 3.4, 0, MoveMode.Run);
  assert.equal(brush.result.corrected, true);
  assert.equal(brush.result.violation, undefined);
  assert.ok(brush.body.x > 2.2 && brush.body.x < 3, `held at ${brush.body.x}`);
  // Walking through it to the other side: a wall violation, not moved.
  const through = move({ x: 2.5, y: 0 }, 4.5, 0, MoveMode.Run);
  assert.equal(through.result.violation?.kind, "wall");
  assert.equal(through.body.x, 2.5);
  // Gliding over it, above its top: fine.
  const over = move({ x: 2.5, y: 1.6 }, 4.5, 1.5, MoveMode.Glide);
  assert.equal(over.result.corrected, false);
  assert.equal(over.body.x, 4.5);
  // Gliding into it below its top: held at its edge, but still sinking (no hovering in place).
  const low = move({ x: 2.5, y: 0.9 }, 3.6, 0.8, MoveMode.Glide);
  assert.ok(low.body.x < 3 && low.body.y < 0.9, `held at ${low.body.x}, ${low.body.y}`);
  // Standing in a blocked cell (on the rock, below an inexact top): stepping out is allowed.
  const out = move({ x: 3.5, y: 0.5 }, 4.2, 0.5, MoveMode.Walk);
  assert.equal(out.body.x, 4.2);
  assert.equal(out.result.violation, undefined);
});

test("spatial grid notifies enter/leave on cell changes only", () => {
  const grid = new SpatialGrid(32, 1);
  const seen = new Set<string>();
  const obs = { onEnterView: (id: string) => seen.add(id), onLeaveView: (id: string) => seen.delete(id) };
  grid.upsertEntity("near", 10, 10);
  grid.upsertEntity("far", 500, 500);
  grid.setObserver(obs, 0, 0);
  assert.deepEqual([...seen].sort(), ["near"]);
  grid.upsertEntity("far", 40, 0); // moves into view
  assert.ok(seen.has("far"));
  grid.setObserver(obs, 1000, 1000); // observer leaves
  assert.equal(seen.size, 0);
  grid.upsertEntity("near", -500, -500);
  grid.setObserver(obs, -510, -510);
  assert.deepEqual([...seen], ["near"]);
  grid.removeEntity("near");
  assert.equal(seen.size, 0);
});
