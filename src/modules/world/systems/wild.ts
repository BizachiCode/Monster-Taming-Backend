import type { World } from "../world.js";
import type { SpotRuntime, SummonedPet, WildPet } from "../runtime.js";
import { NetEntity, EntityFlags, EntityKind } from "../schema/WorldState.js";
import { MoveMode } from "../protocol.js";
import type { SkillDef } from "../../../domain/catalog/types.js";
import { castRange, manaCost } from "../../../domain/rules/CombatRules.js";
import { rollIndividuality, statsOf } from "../../../domain/catalog/traits.js";
import { randomInt, weightedPick } from "../../../domain/rules/Rng.js";
import { wildScaleOf, wildStats } from "../../../domain/rules/StatRules.js";
import { deltaAngle, turnTowards } from "../../../domain/rules/FollowRules.js";

/** Seconds a spot keeps its wild pets after the last player left the activation radius. */

/**
 * Spawn spots and wild pet AI. A spot only simulates while a tamer is
 * inside its activation radius ("hibernation"), so an empty map costs ~0 CPU
 * and 0 bandwidth no matter how many spots it has.
 */
export class WildSystem {
  readonly spots: SpotRuntime[];
  private nextActivationCheck = 0;

  constructor(private readonly world: World) {
    this.spots = world.map.def.spawnSpots.map(def => ({
      def,
      alive: new Set<string>(),
      respawnAt: [],
      active: false,
      lastActiveAt: 0,
    }));
  }

  tick(dt: number, now: number) {
    if (now >= this.nextActivationCheck) {
      this.nextActivationCheck = now + this.world.cfg.wild.activationCheckMs;
      this.updateActivation(now);
    }
    for (const spot of this.spots) {
      if (!spot.active) continue;
      this.fillSpot(spot, now);
      for (const id of spot.alive) {
        const wp = this.world.fighters.get(id);
        if (wp && wp.kind === "wild") this.think(wp, dt, now);
      }
    }
  }

  private updateActivation(now: number) {
    for (const spot of this.spots) {
      const radius = spot.def.activationRadius;
      let near = false;
      for (const session of this.world.sessions.values()) {
        const dx = session.tamer.x - spot.def.x;
        const dz = session.tamer.z - spot.def.z;
        if (dx * dx + dz * dz <= radius * radius) {
          near = true;
          break;
        }
      }
      if (near) {
        spot.active = true;
        spot.lastActiveAt = now;
        continue;
      }
      if (spot.active) spot.active = false;
      if (spot.alive.size && now - spot.lastActiveAt > this.world.cfg.wild.hibernateDespawnSeconds * 1000) {
        for (const id of [...spot.alive]) this.world.despawnEntity(id);
        spot.alive.clear();
        spot.respawnAt = [];
      }
    }
  }

  private fillSpot(spot: SpotRuntime, now: number) {
    const def = spot.def;
    const pendingRespawns = spot.respawnAt.length;
    // Free slots without a pending timer spawn immediately (first activation).
    if (spot.alive.size + pendingRespawns < def.maxAlive) {
      for (let i = spot.alive.size + pendingRespawns; i < def.maxAlive; i++) this.spawn(spot);
    }
    if (pendingRespawns) {
      const due = spot.respawnAt.filter(t => t <= now);
      if (due.length) {
        spot.respawnAt = spot.respawnAt.filter(t => t > now);
        for (let i = 0; i < due.length; i++) this.spawn(spot);
      }
    }
  }

  private spawn(spot: SpotRuntime) {
    const entry = weightedPick(this.world.rng, spot.def.entries);
    if (!entry) return;
    const species = this.world.gd.species.get(entry.speciesId);
    if (!species) return;
    const level = randomInt(this.world.rng, entry.minLevel, Math.max(entry.minLevel, entry.maxLevel));
    const point = this.randomPointAround(spot.def.x, spot.def.z, spot.def.radius);
    const ind = rollIndividuality(this.world.gd, this.world.rng);
    const stats = wildStats(statsOf(this.world.gd, species, level, ind), wildScaleOf(species, this.world.cfg.wild));

    const net = new NetEntity();
    net.kind = EntityKind.Wild;
    if (ind.shiny) net.flags |= EntityFlags.Shiny;
    net.speciesId = species.id;
    net.level = level;
    net.maxHp = stats.maxHp;
    net.hp = stats.maxHp;
    net.maxMp = stats.maxMp;
    net.mp = stats.maxMp;

    const wp: WildPet = {
      kind: "wild",
      id: this.world.nextId("w"),
      net,
      spot,
      ind,
      damageBy: new Map(),
      fought: new Map(),
      x: point.x,
      y: spot.def.y,
      z: point.z,
      yaw: this.world.rng() * 360,
      species,
      level,
      stats,
      hp: stats.maxHp,
      mp: stats.maxMp,
      cooldowns: new Map(),
      gcdUntil: 0,
      rootedUntil: 0,
      lastHitAt: 0,
      dead: false,
      effects: [],
      immunities: new Map(),
      castingUntil: 0,
      state: "idle",
      targetId: null,
      destX: point.x,
      destZ: point.z,
      nextThinkAt: 0,
      diedAt: 0,
      downedUntil: 0,
      downedFor: null,
    };
    spot.alive.add(wp.id);
    this.world.spawnEntity(wp);
    this.world.fighters.set(wp.id, wp);
  }

  private randomPointAround(x: number, z: number, radius: number) {
    for (let i = 0; i < 8; i++) {
      const angle = this.world.rng() * Math.PI * 2;
      const dist = Math.sqrt(this.world.rng()) * radius;
      const px = x + Math.cos(angle) * dist;
      const pz = z + Math.sin(angle) * dist;
      if (this.world.map.isWalkable(px, pz)) return { x: px, z: pz };
    }
    return { x, z };
  }

  /* ------------------------------ AI ------------------------------ */

  private think(wp: WildPet, dt: number, now: number) {
    if (wp.dead) {
      // A downed pet waits on the ground for a capture; a plain corpse fades after corpseSeconds.
      const until = wp.downedUntil > 0 ? wp.downedUntil : wp.diedAt + this.world.cfg.combat.corpseSeconds * 1000;
      if (now >= until) this.removeCorpse(wp, now);
      return;
    }
    this.world.combat.regen(wp, dt, now);
    const def = wp.spot.def;

    if (now >= wp.nextThinkAt) {
      wp.nextThinkAt = now + this.world.cfg.wild.thinkMs;
      const distHome = Math.hypot(wp.x - def.x, wp.z - def.z);
      if (wp.state !== "return" && distHome > def.chaseRadius + def.radius) {
        wp.state = "return";
        wp.targetId = null;
        wp.destX = def.x;
        wp.destZ = def.z;
      }
      if (wp.state === "idle" || wp.state === "roam") {
        if (def.behavior === "Aggressive") {
          const t = this.nearestEnemyPet(wp, Math.max(4, def.chaseRadius * 0.5));
          if (t) {
            wp.state = "chase";
            wp.targetId = t.id;
          }
        }
        if (wp.state === "idle" && this.world.rng() < 0.08) {
          const point = this.randomPointAround(def.x, def.z, def.roamRadius);
          wp.destX = point.x;
          wp.destZ = point.z;
          wp.state = "roam";
        }
      }
      if (wp.state === "chase") this.chaseDecision(wp);
    }

    // movement
    if (now < wp.rootedUntil || !this.world.effects.can(wp, now).move) return;
    let speed = 0;
    // A "slowed" cast winding up walks slower.
    const ms = this.world.effects.stats(wp).moveSpeed * this.world.combat.moveFactor(wp, now);
    if (wp.state === "roam") speed = ms * 0.5;
    else if (wp.state === "return") speed = ms * 1.2;
    else if (wp.state === "chase") speed = ms;
    if (speed <= 0) return;

    if (wp.state === "chase") {
      const t = this.world.fighter(wp.targetId);
      if (t) {
        wp.destX = t.x;
        wp.destZ = t.z;
      }
    }
    const dx = wp.destX - wp.x;
    const dz = wp.destZ - wp.z;
    const dist = Math.hypot(dx, dz);
    const stopAt = wp.state === "chase" ? this.preferredRange(wp) * 0.8 : 0.3;
    if (dist <= stopAt) {
      // In reach of its target: keep facing it between attacks (it may circle round).
      if (wp.state === "chase" && dist > 0.05 && now >= wp.castingUntil) {
        const facing = (Math.atan2(dx, dz) * 180) / Math.PI;
        const yaw = turnTowards(wp.yaw, facing, this.world.cfg.combat.turnSpeed * dt);
        if (Math.abs(deltaAngle(wp.yaw, yaw)) > 1e-4) {
          wp.yaw = yaw;
          this.world.moved(wp);
        }
      }
      if (wp.state === "roam") wp.state = "idle";
      if (wp.state === "return") {
        wp.state = "idle";
        wp.hp = wp.stats.maxHp;
        this.world.syncVitals(wp);
        this.world.setFlag(wp.net, EntityFlags.Aggro, false);
      }
      if (wp.net.anim !== MoveMode.Idle) wp.net.anim = MoveMode.Idle;
      return;
    }
    const step = Math.min(dist - stopAt, speed * dt);
    const nx = wp.x + (dx / dist) * step;
    const nz = wp.z + (dz / dist) * step;
    if (!this.world.map.isWalkable(nx, nz)) {
      wp.state = "idle";
      return;
    }
    wp.x = nx;
    wp.z = nz;
    wp.yaw = (Math.atan2(dx, dz) * 180) / Math.PI;
    const anim = speed > ms * 0.75 ? MoveMode.Run : MoveMode.Walk;
    if (wp.net.anim !== anim) wp.net.anim = anim;
    this.world.moved(wp);
  }

  /** Distance it keeps from its target: the reach of a ready damage skill, else of its basic attack. */
  private preferredRange(wp: WildPet) {
    const now = this.world.now();
    let range = 0;
    for (const skill of this.world.combat.unlockedSkills(wp))
      if (skill.kind === "damage" && (wp.cooldowns.get(skill.id) ?? 0) <= now && wp.mp >= manaCost(skill))
        range = Math.max(range, Math.min(castRange(skill), 8));
    if (range > 0) return Math.max(1.2, range);
    const basic = this.world.gd.basicAttackOf(wp.species);
    if (basic) return Math.max(1.2, Math.min(castRange(basic), 8));
    let fallback = 2;
    for (const skill of this.world.combat.unlockedSkills(wp))
      if (skill.kind === "damage") fallback = Math.max(fallback, Math.min(castRange(skill), 8));
    return fallback;
  }

  private chaseDecision(wp: WildPet) {
    const t = this.world.fighter(wp.targetId);
    if (!t || t.dead || t.kind !== "pet") {
      wp.state = "return";
      wp.targetId = null;
      wp.destX = wp.spot.def.x;
      wp.destZ = wp.spot.def.z;
      return;
    }
    this.world.setFlag(wp.net, EntityFlags.Aggro, true);
    const dist = Math.hypot(t.x - wp.x, t.z - wp.z);
    const skills = this.world.combat.unlockedSkills(wp);
    const now = this.world.now();
    const ready = (skill: SkillDef) => (wp.cooldowns.get(skill.id) ?? 0) <= now && wp.mp >= manaCost(skill);
    const yaw = (wp.yaw * Math.PI) / 180;
    const self = { targetId: wp.id, dx: Math.sin(yaw), dz: Math.cos(yaw), aimX: wp.x, aimZ: wp.z };
    const len = dist || 1;
    const atTarget = { targetId: t.id, dx: (t.x - wp.x) / len, dz: (t.z - wp.z) / len, aimX: t.x, aimZ: t.z };
    // Hurt: heal itself. Then buffs it does not carry yet. Then its skills, then its basic attack.
    if (wp.hp < wp.stats.maxHp * 0.5) {
      const heal = skills.find(skill => skill.kind === "heal" && ready(skill));
      if (heal) {
        this.world.combat.tryCast(wp, heal, self);
        return;
      }
    }
    const buff = skills.find(
      skill =>
        skill.kind === "buff" &&
        ready(skill) &&
        skill.effects.some(effect => !wp.effects.some(x => x.type === effect.type)),
    );
    if (buff) {
      this.world.combat.tryCast(wp, buff, self);
      return;
    }
    // The first ready damage skill in reach.
    for (const skill of skills) {
      if (skill.kind !== "damage" && skill.kind !== "debuff") continue;
      if (dist > castRange(skill) || !ready(skill)) continue;
      // A debuff it already put on its target waits.
      if (skill.kind === "debuff" && skill.effects.every(effect => t.effects.some(x => x.type === effect.type)))
        continue;
      if (!this.world.combat.tryCast(wp, skill, atTarget)) return;
    }
    const basic = this.world.gd.basicAttackOf(wp.species);
    if (basic && ready(basic) && dist <= castRange(basic) + this.world.cfg.combat.rangeTolerance * 0.5)
      this.world.combat.tryCast(wp, basic, atTarget);
  }

  private nearestEnemyPet(wp: WildPet, radius: number): SummonedPet | null {
    let best: SummonedPet | null = null;
    let bestD = radius * radius;
    for (const id of this.world.grid.query(wp.x, wp.z, radius)) {
      const fighter = this.world.fighters.get(id);
      if (!fighter || fighter.kind !== "pet" || fighter.dead) continue;
      const distSq = (fighter.x - wp.x) ** 2 + (fighter.z - wp.z) ** 2;
      if (distSq < bestD) {
        bestD = distSq;
        best = fighter;
      }
    }
    return best;
  }

  /* --------------------------- callbacks -------------------------- */

  onDamaged(wp: WildPet, attacker: SummonedPet | WildPet) {
    if (wp.dead || wp.spot.def.behavior === "Allied") return;
    if (attacker.kind === "pet" && (wp.state !== "chase" || !wp.targetId)) {
      wp.state = "chase";
      wp.targetId = attacker.id;
    }
  }

  /** `downedFor`: the tamer who beat it when it stays down to be captured (null = a plain corpse). */
  onDied(wp: WildPet, downedFor: SummonedPet["owner"] | null = null) {
    const now = this.world.now();
    wp.diedAt = now;
    wp.state = "dead";
    wp.targetId = null;
    if (downedFor) {
      wp.downedUntil = now + this.world.cfg.capture.downedSeconds * 1000;
      wp.downedFor = downedFor;
      this.world.setFlag(wp.net, EntityFlags.Downed, true);
    }
    if (wp.net.anim !== MoveMode.Idle) wp.net.anim = MoveMode.Idle;
  }

  /** Still down and capturable at `now`. */
  isDowned(wp: WildPet, now = this.world.now()) {
    return wp.dead && wp.downedUntil > now;
  }

  /** Captured or corpse expired: frees the slot and schedules a respawn. */
  removeCorpse(wp: WildPet, now: number) {
    if (!wp.spot.alive.delete(wp.id)) return;
    wp.spot.respawnAt.push(now + wp.spot.def.respawnSeconds * 1000);
    this.world.despawnEntity(wp.id);
  }
}
