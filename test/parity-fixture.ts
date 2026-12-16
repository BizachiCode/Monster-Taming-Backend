/**
 * Writes test/parity.fixture.json: rule outputs computed by the server code, on the fixture catalog. The C# port of
 * the rules (MonsterTaming.Rules, used by the offline backend) must give exactly the same values: recompute them in C#
 * and compare whenever you change a rule on either side, so offline keeps playing like online.
 *   npm run parity
 */
import fs from "node:fs";
import path from "node:path";
import { expToNext } from "../src/domain/rules/ExpRules.js";
import { petStats, statsAt, wildScaleOf, wildStats } from "../src/domain/rules/StatRules.js";
import { expShares, rollDrops } from "../src/domain/rules/LootRules.js";
import { listingFee, saleProceeds } from "../src/domain/rules/MarketRules.js";
import {
  dailyNext,
  dailyRewardIndex,
  dayIndex,
  dayStartMs,
  weekIndex,
  weekStartMs,
} from "../src/domain/rules/ProgressRules.js";
import { hashSeed, seededRng } from "../src/domain/rules/Rng.js";
import { DEFAULT_FOLLOW, followSlot, followStep, newFollowState } from "../src/domain/rules/FollowRules.js";
import { BitWriter } from "../src/domain/net/BitBuffer.js";
import {
  ActionId,
  EventType,
  readFrame,
  writeEntity,
  writeEvents,
  writeHeader,
  writeMove,
  type Baseline,
  type StreamEvent,
} from "../src/domain/net/StreamProtocol.js";
import {
  castMoveFactor,
  castRange,
  computeDamage,
  inCone,
  inLine,
  deliveryOf,
  effectiveCooldown,
  effectiveness,
  elementMultiplier,
  expReward,
  fanDirections,
} from "../src/domain/rules/CombatRules.js";
import { captureChance } from "../src/domain/rules/CaptureRules.js";
import {
  absorbDamage,
  dotTick,
  effectiveStats,
  healAmount,
  regenTick,
  shieldAmount,
  type CarriedStatus,
} from "../src/domain/rules/EffectRules.js";
import { loadGameData } from "../src/config/catalog.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";

const gd = loadGameData(FIXTURE_GAMEDATA);
const cfg = gd.config;
const out: any = {
  expToNext: [],
  stats: [],
  damage: [],
  capture: [],
  expReward: [],
  effectStats: [],
  effectValues: [],
  combat: [],
  fans: [],
  passiveStats: [],
  shapes: [],
  wildStats: [],
  petStats: [],
  drops: [],
  shares: [],
  market: [],
  daily: [],
  calendar: [],
  seeded: [],
  follow: [],
  netcodec: { frames: [], moves: [], uvars: [] },
};

// Pet follow (FollowRules): a tamer that walks, stops, turns, runs past a band of unwalkable ground and comes
// back; every tick of its pet. The C# side replays the same tamer path and must land on the same spots.
{
  const wall = { x0: 6, x1: 9, z0: 2, z1: 30 };
  const walkable = (x: number, z: number) => !(x > wall.x0 && x < wall.x1 && z > wall.z0 && z < wall.z1);
  // Uneven numbers: float (C#) and double (TS) must not sit exactly on a threshold.
  const dt = 0.05;
  let tx = 0.37;
  let tz = 0.21;
  let tyaw = 7;
  const slot = followSlot(tx, tz, tyaw, 2.5, walkable)!;
  const start = { x: slot.x, z: slot.z, tx, tz, tyaw };
  let px = slot.x;
  let pz = slot.z;
  let pyaw = tyaw;
  const state = newFollowState();
  for (let tick = 0; tick < 240; tick++) {
    const t = tick * dt;
    const [speed, yaw] =
      t < 3 ? [3.13, 7] : t < 4.5 ? [0, 7] : t < 6 ? [5.87, 93] : t < 8 ? [0, 93] : t < 10 ? [2.91, -87] : [0, -87];
    tyaw = yaw;
    tx += Math.sin((yaw * Math.PI) / 180) * speed * dt;
    tz += Math.cos((yaw * Math.PI) / 180) * speed * dt;
    const step = followStep(state, {
      petX: px,
      petZ: pz,
      petYaw: pyaw,
      tamerX: tx,
      tamerZ: tz,
      tamerYaw: tyaw,
      followDistance: 2.5,
      maxSpeed: 6,
      walkSpeed: 3,
      dt,
      walkable,
      config: DEFAULT_FOLLOW,
    });
    px = step.x;
    pz = step.z;
    pyaw = step.yaw;
    out.follow.push({ wall, start, dt, tx, tz, tyaw, x: px, z: pz, yaw: pyaw, anim: step.anim, speed: state.speed });
  }
}

for (const curve of [cfg.tamer, ...gd.species.values()]) {
  for (let level = 1; level <= curve.maxLevel; level += 7)
    out.expToNext.push({
      curve: "id" in curve ? (curve as any).id : "tamer",
      level: level,
      value: expToNext(curve, level),
    });
}
for (const sp of gd.species.values())
  for (const level of [1, 5, 13, 40]) out.stats.push({ speciesId: sp.id, level: level, ...statsAt(sp, level) });
for (const sk of gd.skills.values())
  for (const species of gd.species.values())
    for (const defender of gd.species.values()) {
      const el = sk.elementId ? gd.elements.get(sk.elementId) : undefined;
      const mul = elementMultiplier(cfg, el, defender.elements);
      for (const crit of [0, 1]) {
        const as = { ...statsAt(species, 7), critRate: crit };
        const ds = statsAt(defender, 9);
        const damage = computeDamage(cfg, sk, as, ds, mul, () => 0.5);
        out.damage.push({
          skill: sk.id,
          attacker: species.id,
          defender: defender.id,
          crit,
          mul,
          amount: damage.amount,
        });
      }
    }
// 254 is still capped by capture.maxChance; 255 (MASTER_CAPTURE_RATE) always catches.
for (const rarity of ["Common", "Rare", "Legendary"] as const)
  for (const hp of [100, 37, 1])
    for (const lv of [1, 20])
      for (const rate of [1, 1.5, 254, 255])
        out.capture.push({
          rarity: rarity,
          hp,
          maxHp: 100,
          level: lv,
          rate,
          chance: captureChance(cfg, rarity, hp, 100, lv, rate),
        });
for (const y of [15, 25])
  for (const dl of [2, 9])
    for (const wl of [1, 12]) out.expReward.push({ yieldv: y, dl, wl, value: expReward(y, dl, wl) });

const combos: CarriedStatus[][] = [
  [{ type: "attackUp", magnitude: 0.3 }],
  [{ type: "attackDown", magnitude: 0.45 }],
  [{ type: "defenseUp", magnitude: 0.5 }],
  [{ type: "defenseDown", magnitude: 0.9 }],
  [{ type: "slow", magnitude: 0.4 }],
  [{ type: "speedUp", magnitude: 0.2 }],
  [
    { type: "attackUp", magnitude: 0.3 },
    { type: "attackDown", magnitude: 0.3 },
    { type: "slow", magnitude: 5 },
    { type: "defenseUp", magnitude: 0.15 },
  ],
  [
    { type: "critUp", magnitude: 0.2 },
    { type: "haste", magnitude: 0.4 },
  ],
  [{ type: "paralyze", magnitude: 0.3 }],
  [
    { type: "bleed", magnitude: 0.1, stacks: 4 },
    { type: "freeze", magnitude: 1 },
    { type: "haste", magnitude: 12 },
  ],
];
for (const sp of gd.species.values())
  for (const level of [3, 17, 50])
    combos.forEach((combo, i) => {
      const effective = effectiveStats(statsAt(sp, level), combo, gd.statuses);
      out.effectStats.push({
        speciesId: sp.id,
        level: level,
        combo: i,
        damage: effective.damage,
        defense: effective.defense,
        moveSpeed: effective.moveSpeed,
        attackSpeed: effective.attackSpeed,
        critRate: effective.critRate,
        cooldownReduction: effective.cooldownReduction,
      });
    });
for (const magnitude of [0, 0.01, 0.2, 0.25, 0.333, 1.5])
  for (const value of [1, 7, 33, 250]) {
    const sk = { baseDamage: value / 2, percentPetDamage: magnitude };
    const st = statsAt([...gd.species.values()][0], Math.max(1, Math.round(value / 10)));
    out.effectValues.push({
      m: magnitude,
      v: value,
      dot: dotTick(magnitude, value),
      regen: regenTick(magnitude, value),
      shield: shieldAmount(magnitude, value),
      absorb: absorbDamage(magnitude * 100, value),
      heal: healAmount(sk, st),
      healLevel: Math.max(1, Math.round(value / 10)),
    });
  }

for (const sk of gd.skills.values())
  for (const species of gd.species.values()) {
    const st = statsAt(species, 11);
    for (const multiplier of [0.5, 1, 1.5, 2.25])
      out.combat.push({
        skill: sk.id,
        speciesId: species.id,
        delivery: deliveryOf(sk),
        range: castRange(sk),
        cooldown: effectiveCooldown(sk, st),
        basicCooldown: effectiveCooldown({ ...sk, category: "basic" }, { ...st, attackSpeed: 1.6 }),
        multiplier,
        effectiveness: effectiveness(multiplier),
      });
  }
for (const count of [1, 2, 3, 5, 8])
  for (const spread of [0, 30, 90, 360])
    for (const angle of [0, 1.1, 4])
      out.fans.push({
        count,
        spread,
        angle,
        dirs: fanDirections(Math.sin(angle), Math.cos(angle), count, spread).map(dir => [dir.dx, dir.dz]),
      });

const helds = [null, ...[...gd.items.values()].filter(i => i.held).map(i => i.id)];
for (const sp of gd.species.values())
  for (const level of [2, 25])
    for (const nature of [null, ...cfg.pets.natures])
      for (const [ivHp, ivDamage, ivDefense] of [
        [0, 0, 0],
        [31, 16, 7],
        [15, 31, 31],
      ])
        for (const held of helds) {
          const st = petStats(
            sp,
            level,
            {
              nature: nature,
              ivHp: ivHp,
              ivDamage: ivDamage,
              ivDefense: ivDefense,
              held: held ? gd.items.get(held)!.held : null,
            },
            cfg.pets,
          );
          out.petStats.push({
            speciesId: sp.id,
            level: level,
            nature: nature?.id ?? "",
            ivs: [ivHp, ivDamage, ivDefense],
            held: held ?? "",
            maxHp: st.maxHp,
            damage: st.damage,
            defense: st.defense,
            moveSpeed: st.moveSpeed,
            critRate: st.critRate,
            cooldownReduction: st.cooldownReduction,
          });
        }

// Passive skills' stat blocks folded in with a held item (a C# check must use the same blocks).
const passiveBlocks = [
  { maxHp: 0.1, damage: 0.12, critRate: 0.05 },
  { defense: 0.2, moveSpeed: 0.15, attackSpeed: 0.15, hpRegen: 0.01 },
  { maxMp: 0.25, cooldownReduction: 0.1, damage: -0.1 },
];
const passiveCombos = [[0], [1], [0, 1], [0, 1, 2]];
for (const sp of [...gd.species.values()].slice(0, 6))
  for (const level of [3, 20])
    passiveCombos.forEach((combo, i) => {
      const held = [...gd.items.values()].find(item => item.held)?.held ?? null;
      const passives = combo.map(index => ({
        maxHp: 0,
        maxMp: 0,
        damage: 0,
        defense: 0,
        moveSpeed: 0,
        attackSpeed: 0,
        critRate: 0,
        cooldownReduction: 0,
        hpRegen: 0,
        ...passiveBlocks[index],
      }));
      const st = petStats(sp, level, { ivHp: 20, ivDamage: 10, ivDefense: 5, held, passives }, cfg.pets);
      out.passiveStats.push({
        speciesId: sp.id,
        level,
        combo: i,
        maxHp: st.maxHp,
        maxMp: st.maxMp,
        hpRegen: st.hpRegen,
        damage: st.damage,
        defense: st.defense,
        moveSpeed: st.moveSpeed,
        attackSpeed: st.attackSpeed,
        critRate: st.critRate,
        cooldownReduction: st.cooldownReduction,
      });
    });

// Cone / line hit tests and the ranges of the area shapes.
for (const angle of [0, 0.7, 2.5])
  for (const [tx, tz] of [
    [0, 3],
    [1.2, 4.6],
    [-2, 2],
    [0.4, 7.9],
    [3, -1],
    [0.2, 0.3],
    [5.5, 5.5],
  ])
    out.shapes.push({
      angle,
      tx,
      tz,
      cone60: inCone(1, -1, Math.sin(angle), Math.cos(angle), 7, 60, tx, tz),
      cone150: inCone(1, -1, Math.sin(angle), Math.cos(angle), 5, 150, tx, tz),
      line: inLine(1, -1, Math.sin(angle), Math.cos(angle), 8, 1.4, tx, tz),
    });
const baseSkill = [...gd.skills.values()][0];
for (const areaShape of ["circle", "cone", "line"] as const)
  for (const areaCenter of ["caster", "target"] as const)
    for (const castMove of ["rooted", "slowed", "free"] as const)
      out.shapes.push({
        areaShape,
        areaCenter,
        castMove,
        range: castRange({ ...baseSkill, delivery: "area", areaShape, areaCenter, distance: 9, aoeRadius: 3.5 }),
        moveFactor: castMoveFactor({ ...baseSkill, castMove, castMoveSpeed: 0.35 }),
      });

// Wild stats: config.wild's multipliers, or the species' own (wildStats).
const wildConfigs = [
  { hpMultiplier: 0.45, damageMultiplier: 0.25, defenseMultiplier: 0.8, moveSpeedMultiplier: 0.9 },
  { hpMultiplier: 1, damageMultiplier: 1, defenseMultiplier: 1, moveSpeedMultiplier: 1 },
  { hpMultiplier: 0.33, damageMultiplier: 1.7, defenseMultiplier: 1.25, moveSpeedMultiplier: 1.1 },
];
const ownScale = { hp: 2.5, damage: 0.6, defense: 1.5, moveSpeed: 0.75 };
for (const sp of [...gd.species.values()].slice(0, 5))
  for (const level of [2, 17])
    wildConfigs.forEach((wild, config) =>
      [false, true].forEach(own => {
        const st = wildStats(
          petStats(sp, level, { ivHp: 7, ivDamage: 30, ivDefense: 12 }, cfg.pets),
          wildScaleOf({ wildStats: own ? ownScale : null }, wild),
        );
        out.wildStats.push({
          speciesId: sp.id,
          level,
          config,
          own,
          maxHp: st.maxHp,
          hpRegen: st.hpRegen,
          damage: st.damage,
          defense: st.defense,
          moveSpeed: st.moveSpeed,
        });
      }),
    );

// Drops with a scripted random sequence: the C# side must consume rng() in the same order.
let seed = 12345;
const lcg = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const tables = [...gd.dropTables.values()];
for (const sp of gd.species.values())
  for (const level of [1, 6, 12])
    for (const rate of [0.5, 1, 3]) {
      const values = Array.from({ length: 24 }, lcg);
      let i = 0;
      const rng = () => values[i++ % values.length];
      const items = rollDrops(sp.drops, tables, level, rng, rate);
      out.drops.push({ speciesId: sp.id, level, rate, values, items });
    }
for (const weights of [[1], [1, 1], [3, 1], [0, 0, 0], [12, 7, 2, 0.5], [100, 1]])
  for (const bonus of [0, 0.1, 0.35])
    out.shares.push({ weights: weights, bonus: bonus, shares: expShares(weights, bonus) });
for (const total of [1, 7, 49, 50, 99, 100, 149, 150, 1234, 99999, 1e6 + 1]) {
  for (const rates of [
    [0.02, 0.05],
    [0.07, 0.15],
    [0.1, 0.3],
    [0, 0],
  ]) {
    const fees = { ...gd.config.market, listingFeeRate: rates[0], saleTaxRate: rates[1] };
    out.market.push({
      total,
      feeRate: rates[0],
      taxRate: rates[1],
      minFee: fees.minListingFee,
      fee: listingFee(total, fees),
      proceeds: saleProceeds(total, fees),
    });
  }
}
for (const now of [
  0,
  3599_999,
  3600_000,
  86399_999,
  86400_000,
  1_700_000_000_000,
  1_761_350_400_000 - 1,
  1_761_350_400_000,
])
  for (const hour of [0, 3, 23])
    for (const [last, streak] of [
      [-1, 0],
      [0, 1],
      [19656, 3],
      [19657, 6],
      [20385, 9],
      [20386, 2],
    ])
      for (const breakOnMiss of [true, false]) {
        const today = dayIndex(now, hour);
        const next = dailyNext(last, streak, today, breakOnMiss);
        out.daily.push({
          now,
          hour,
          last,
          streak,
          breakOnMiss,
          today,
          available: next.available,
          next: next.streak,
          index7: dailyRewardIndex(next.streak, 7),
        });
      }

// Calendar windows of the modules (daily / weekly resets): every week start, around the reset hour.
for (const now of [
  0,
  3599_999,
  3600_000,
  86399_999,
  259_199_999,
  259_200_000,
  1_700_000_000_000,
  1_761_350_400_000 - 1,
  1_761_350_400_000,
  1_764_547_200_000 + 7_199_999,
])
  for (const hour of [0, 3, 23])
    for (const weekStartsOn of [0, 1, 4, 6]) {
      const day = dayIndex(now, hour);
      const week = weekIndex(now, hour, weekStartsOn);
      out.calendar.push({
        now,
        hour,
        weekStartsOn,
        day,
        dayStart: dayStartMs(day, hour),
        week,
        weekStart: weekStartMs(week, hour, weekStartsOn),
        nextWeek: weekStartMs(week + 1, hour, weekStartsOn),
      });
    }
// Seeded picks (hashSeed + seededRng): the same text gives the same sequence in C#.
for (const text of ["", "a", "missions:20412:17", "season:s1", "Ünïcödé ✓ 宝 𝄞", "x".repeat(300)]) {
  const seed = hashSeed(text);
  const rng = seededRng(seed);
  out.seeded.push({ text, seed, values: Array.from({ length: 12 }, () => rng()) });
}

// Binary stream: a scripted sequence of frames (full, deltas, gaps, actions, every
// event type, extreme values), the decoded values, and binary moves.
{
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  let sd = 777;
  const rnd = () => (sd = (sd * 1103515245 + 12345) % 2147483648) / 2147483648;
  const ri = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const enc = new Map<number, Baseline>();
  const dec = new Map<number, Baseline>();
  const live = new Map<number, { x: number; y: number; z: number; yaw: number; anim: number; action: any }>();
  for (const nid of [1, 2, 3, 7, 300, 65535])
    live.set(nid, {
      x: ri(-3e7, 3e7),
      y: ri(-5e5, 5e5),
      z: ri(-3e7, 3e7),
      yaw: ri(0, 255),
      anim: ri(0, 6),
      action: null,
    });
  let actionSeq = 0;
  for (let frame = 0; frame < 40; frame++) {
    const t = 1000 + frame * 50;
    const body = new BitWriter();
    let prev = -1;
    let count = 0;
    for (const [nid, entity] of live) {
      if (frame > 0) {
        if (rnd() < 0.7) {
          entity.x += ri(-60, 60);
          entity.z += ri(-60, 60);
        }
        if (rnd() < 0.1) entity.y += ri(-2000, 2000);
        if (rnd() < 0.3) entity.yaw = ri(0, 255);
        if (rnd() < 0.1) entity.anim = ri(0, 6);
        if (rnd() < 0.08)
          entity.action = { id: ri(1, 3), seq: ++actionSeq & 15, param: ri(0, 4095), startedAt: t - ri(0, 49) };
        if (rnd() < 0.03) entity.x += ri(-2e6, 2e6); // teleport: big delta
      }
      if (frame > 0 && rnd() < 0.2) continue; // LOD skip
      const base = enc.get(nid) ?? null;
      const pose = { x: entity.x, y: entity.y, z: entity.z, yaw: entity.yaw, anim: entity.anim };
      if (!writeEntity(body, prev < 0 ? nid : nid - prev - 1, pose, entity.action, base, t)) continue;
      enc.set(nid, { pose, action: entity.action ? { ...entity.action } : null });
      prev = nid;
      count++;
    }
    const events: StreamEvent[] = [];
    if (frame % 3 === 0)
      events.push({
        type: EventType.Hit,
        at: t - ri(0, 49),
        target: 300,
        src: 7,
        amount: ri(0, 5e6),
        hpAfter: ri(0, 9e5),
        crit: rnd() < 0.5,
        absorbed: ri(0, 70),
        eff: ri(0, 2),
        hit: ri(0, 19),
        hits: ri(1, 20),
        dot: frame % 6 === 0 ? ri(1, 32) : 0,
      });
    if (frame % 5 === 0)
      events.push({ type: EventType.Healed, at: t - 3, target: 2, src: 0, amount: ri(1, 500), hpAfter: ri(1, 900) });
    if (frame % 7 === 0)
      events.push({ type: EventType.Died, at: t - 10, target: 3, killer: 65535, downed: frame % 2 === 0 });
    if (frame % 3 === 1)
      events.push({
        type: EventType.Status,
        at: t - 5,
        target: ri(1, 65535),
        src: ri(0, 65535),
        status: ri(0, 31),
        on: rnd() < 0.5,
        stacks: ri(0, 10),
      });
    if (frame % 8 === 0) events.push({ type: EventType.Capture, at: t, target: 1, success: frame % 16 === 0 });
    if (frame % 4 === 0) {
      const angle = rnd() * 2 * Math.PI;
      events.push({
        type: EventType.Cast,
        at: t - 20,
        src: 7,
        skill: ri(0, 4095),
        target: frame % 8 ? 300 : 0,
        x: ri(-3e7, 3e7),
        z: ri(-3e7, 3e7),
        dirX: Math.sin(angle),
        dirZ: Math.cos(angle),
        speed: ri(0, 5000),
        dist: ri(0, 9000),
        delay: ri(0, 3000),
      });
    }
    if (frame % 9 === 0)
      events.push({
        type: EventType.Correction,
        at: t,
        target: frame % 2,
        seq: ri(0, 65535),
        x: ri(-3e7, 3e7),
        y: ri(-5e5, 5e5),
        z: ri(-3e7, 3e7),
      });
    const writer = new BitWriter();
    writeHeader(writer, t, frame % 6 === 0 ? { tamer: ri(0, 65535), pet: ri(0, 65535) } : null);
    writer.uvar(count);
    writer.append(body);
    writeEvents(writer, events, t);
    const bytes = writer.bytes().slice();
    const decoded = readFrame(bytes, dec);
    out.netcodec.frames.push({
      hex: hex(bytes),
      serverTime: decoded.serverTime,
      ack: decoded.ack,
      entities: decoded.entities.map(update => ({
        nid: update.nid,
        full: update.full,
        ...update.pose,
        actionChanged: update.actionChanged,
        action: update.action
          ? [update.action.id, update.action.seq, update.action.param, update.action.startedAt]
          : null,
      })),
      events: decoded.events.map(event => ({
        ...event,
        crit: (event as any).crit ?? false,
        success: (event as any).success ?? false,
        downed: (event as any).downed ?? false,
        on: (event as any).on ?? false,
      })),
      // Out of view after this frame: both sides drop it, the next time it comes in full.
      forget: frame === 25 ? [7] : [],
    });
    if (frame === 25) {
      enc.delete(7);
      dec.delete(7);
    }
  }
  for (let i = 0; i < 30; i++) {
    const move = {
      seq: ri(0, 4294967295),
      target: ri(0, 1),
      x: ri(-33554432, 33554431),
      y: ri(-524288, 524287),
      z: ri(-33554432, 33554431),
      yaw: ri(0, 255),
      mode: ri(0, 6),
    };
    out.netcodec.moves.push({ ...move, hex: hex(writeMove(move)) });
  }
  for (const value of [0, 1, 63, 64, 4095, 4096, 1048575, 1048576, 4294967295]) {
    const writer = new BitWriter();
    writer.uvar(value);
    out.netcodec.uvars.push({ v: value, hex: hex(writer.bytes()) });
  }
  void ActionId;
}

fs.writeFileSync(path.resolve("test/parity.fixture.json"), JSON.stringify(out));
/** Cases in one section of the fixture: a list, or a map of lists. */
const casesIn = (section: any): number =>
  section.length ?? Object.values(section).reduce((total: number, part: any) => total + part.length, 0);
const cases = Object.values(out).reduce((total: number, section) => total + casesIn(section), 0);
console.log(`parity fixture: ${cases} cases`);
