import { Rules } from "../../../domain/rules/RuleHooks.js";
import { logger } from "../../../shared/logging/logger.js";
import { sendSystemMail, systemMailText } from "../../mail/mail.service.js";
import type { World } from "../world.js";
import type { Fighter, PlayerSession, Projectile, SummonedPet, WildPet } from "../runtime.js";
import type { PassiveTriggerDef, SkillDef } from "../../../domain/catalog/types.js";
import type { PetModel } from "../../../domain/player/PlayerProfile.js";
import { EntityFlags } from "../schema/WorldState.js";
import { MoveMode, S2C } from "../protocol.js";
import { addExp } from "../../../domain/rules/ExpRules.js";
import { statsOf } from "../../../domain/catalog/traits.js";
import { randomInt } from "../../../domain/rules/Rng.js";
import { healAmount } from "../../../domain/rules/EffectRules.js";
import { deltaAngle, moveTowards, turnTowards } from "../../../domain/rules/FollowRules.js";
import {
  areaOnCaster,
  areaShapeOf,
  castMoveFactor,
  castRange,
  deliveryOf,
  effectiveness,
  fanDirections,
  inCone,
  inLine,
  isPassive,
  isSupport,
  manaCost,
  BODY_RADIUS,
} from "../../../domain/rules/CombatRules.js";
import type { RolledItem } from "../../../domain/rules/LootRules.js";

type Unit = SummonedPet | WildPet;

/** A cast as the client sent it: every field is validated by playerCast. */
export interface CastRequest {
  skillId: unknown;
  targetId?: string;
  /** Direction (projectiles, area skills without a target). */
  dx?: unknown;
  dz?: unknown;
  /** Aimed ground point in metres (area skills without a target). */
  x?: unknown;
  z?: unknown;
  /** Basic attack in follow mode: keep attacking the target (auto attack). */
  auto?: unknown;
}

/** null = refused with `error`; queued = the pet (follow mode) walks into range first. */
export interface CastOutcome {
  error: string | null;
  queued: boolean;
}

interface Aim {
  targetId: string | null;
  dx: number;
  dz: number;
  /** Area centre (area skills) or the caster's position. */
  aimX: number;
  aimZ: number;
}

interface PendingCast extends Aim {
  at: number;
  caster: Unit;
  skill: SkillDef;
}

/**
 * One hit of a skill, due at `at`. A skill with `hits` > 1 queues one per hit, `hitInterval` apart; each
 * looks for its targets again when it lands (the primary target if still there, plus the area).
 */
interface PendingHit {
  at: number;
  caster: Unit;
  skill: SkillDef;
  /** The fighter it was aimed at / struck (null = an area at x, z). */
  primaryId: string | null;
  x: number;
  z: number;
  /** Aim direction (cones and lines). */
  dx: number;
  dz: number;
  /** Also strikes everyone inside aoeRadius of the primary (or of x, z). */
  area: boolean;
  /** Heal / buff: allies instead of enemies. */
  support: boolean;
  hit: number;
  hits: number;
  /** Fighters that already received the skill's once-per-skill effects. */
  affected: Set<string>;
}

/**
 * Real-time pet combat: basic attacks and skills delivered on a target, as projectiles, as areas or on the
 * caster; multi-hit skills; heals, buffs and debuffs; pets that walk into range when their tamer gives the
 * order (follow mode); defeated wild pets that stay down to be captured; rewards.
 * Port: Assets/MonsterTaming/Core/Backend/Offline/OfflineWorld.Combat.cs (keep both in step).
 */
export class CombatSystem {
  private projectiles: Projectile[] = [];
  private pending: PendingCast[] = [];
  private hits: PendingHit[] = [];

  constructor(private readonly world: World) {}

  private get cfg() {
    return this.world.cfg;
  }

  /**
   * Active skill slots of the fighter: the first combat.maxSkillSlots skills (not passives) unlocked at its level,
   * in species order.
   */
  unlockedSkills(fighter: Fighter): SkillDef[] {
    const out: SkillDef[] = [];
    for (const skill of fighter.species.skills) {
      if (out.length >= this.cfg.combat.maxSkillSlots) break;
      if (skill.unlockLevel <= fighter.level) {
        const def = this.world.gd.skills.get(skill.skillId);
        if (def && !isPassive(def)) out.push(def);
      }
    }
    return out;
  }

  /** Passive skills of the fighter (combat.maxPassiveSlots, unlocked at its level). */
  passivesOf(fighter: Fighter): SkillDef[] {
    return this.world.gd.passivesOf(fighter.species, fighter.level);
  }

  /** Share of its speed a fighter keeps right now: below 1 while a "slowed" cast winds up. */
  moveFactor(fighter: Fighter, now = this.world.now()) {
    return now < (fighter.castSlowUntil ?? 0) ? (fighter.castSlow ?? 1) : 1;
  }

  /** The fighter's basic attack, or one of its skill slots, by id. */
  usableSkill(fighter: Fighter, skillId: string): SkillDef | undefined {
    const basic = this.world.gd.basicAttackOf(fighter.species);
    if (basic && basic.id === skillId) return basic;
    return this.unlockedSkills(fighter).find(unlocked => unlocked.id === skillId);
  }

  /* --------------------------- player casts --------------------------- */

  playerCast(session: PlayerSession, req: CastRequest): CastOutcome {
    const refuse = (error: string): CastOutcome => ({ error, queued: false });
    const pet = session.pet;
    if (!pet) return refuse("NO_PET");
    if (typeof req.skillId !== "string" || !req.skillId) return refuse("INVALID");
    // Only the species' basic attack and the skills unlocked at its level can be cast.
    const skill = this.usableSkill(pet, req.skillId);
    if (!skill) return refuse("SKILL_LOCKED");
    if (this.world.map.inSafeZone(pet.x, pet.z)) return refuse("SAFE_ZONE");
    // Crowd control first: a stunned pet cannot act whatever it aims at.
    const can = this.world.effects.can(pet);
    if (!can.attack) return refuse("STUNNED");
    if (!can.skills && skill.category !== "basic") return refuse("SILENCED");

    const aim = this.resolveAim(pet, skill, req);
    if (typeof aim === "string") return refuse(aim);
    const repeat = req.auto === true && skill.category === "basic" && !pet.manual && !!aim.targetId;

    // Follow mode: out of range (or an auto attack) = the pet walks there and attacks on its own.
    if (!pet.manual && (repeat || !this.inRange(pet, skill, aim))) {
      if (aim.targetId && !this.inEngageReach(pet, skill, aim)) return refuse("OUT_OF_RANGE");
      const previous = pet.order;
      pet.order = {
        skillId: skill.id,
        targetId: aim.targetId,
        aimX: aim.aimX,
        aimZ: aim.aimZ,
        repeat,
        expiresAt: this.world.now() + 8000,
        // A skill ordered during an auto attack resumes the auto attack afterwards.
        then: repeat ? null : previous?.repeat ? previous : (previous?.then ?? null),
      };
      return { error: null, queued: true };
    }
    if (!this.inRange(pet, skill, aim)) return refuse("OUT_OF_RANGE");
    if (pet.order && !pet.order.repeat) pet.order = pet.order.then;
    return { error: this.tryCast(pet, skill, aim), queued: false };
  }

  /** The pet stops what it was ordered to do (follow mode). */
  stopOrder(session: PlayerSession) {
    if (session.pet) session.pet.order = null;
  }

  /**
   * Target, direction and area centre of a cast. Damage skills aim at enemies (wild pets, the duel
   * opponent's pet); heals and buffs at allies (or the caster).
   */
  private resolveAim(pet: SummonedPet, skill: SkillDef, req: CastRequest): Aim | string {
    const delivery = deliveryOf(skill);
    const support = isSupport(skill);
    const yaw = (pet.yaw * Math.PI) / 180;
    let dx = Number(req.dx);
    let dz = Number(req.dz);
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.hypot(dx, dz) < 1e-3) {
      dx = Math.sin(yaw);
      dz = Math.cos(yaw);
    }
    let target: Unit | undefined;
    if (req.targetId) {
      const t = this.world.fighter(req.targetId);
      if (!t || t.dead || !(support ? this.isAlly(pet, t) : this.isEnemy(pet, t))) return "INVALID_TARGET";
      target = t;
    }
    if (delivery === "self") return { targetId: pet.id, dx, dz, aimX: pet.x, aimZ: pet.z };
    if (delivery === "target" && !target) {
      // A basic attack without a target is swung at the air along the aim (action style: it just misses).
      if (!support && skill.category !== "basic") return "NO_TARGET";
      if (support) target = pet; // heal / buff without a target: the caster itself
    }
    if (target && target !== pet) {
      dx = target.x - pet.x;
      dz = target.z - pet.z;
    }
    const len = Math.hypot(dx, dz);
    if (!Number.isFinite(len)) return "INVALID_DIRECTION";
    if (len >= 1e-3) {
      dx /= len;
      dz /= len;
    } else {
      dx = Math.sin(yaw);
      dz = Math.cos(yaw);
    }
    let aimX = pet.x;
    let aimZ = pet.z;
    if (delivery === "area" && !areaOnCaster(skill)) {
      if (target) {
        aimX = target.x;
        aimZ = target.z;
      } else {
        const px = Number(req.x);
        const pz = Number(req.z);
        if (Number.isFinite(px) && Number.isFinite(pz)) {
          // An aimed point beyond the range is pulled back onto it.
          const ox = px - pet.x;
          const oz = pz - pet.z;
          const reach = Math.hypot(ox, oz);
          const scale = reach > skill.distance ? skill.distance / reach : 1;
          aimX = pet.x + ox * scale;
          aimZ = pet.z + oz * scale;
          if (reach > 1e-3) {
            dx = ox / reach;
            dz = oz / reach;
          }
        } else {
          const ahead = Math.min(skill.distance, Math.max(1, skill.aoeRadius));
          aimX = pet.x + dx * ahead;
          aimZ = pet.z + dz * ahead;
        }
      }
    }
    return { targetId: target?.id ?? null, dx, dz, aimX, aimZ };
  }

  /** Is the aimed target (or point) within the skill's reach of the caster? */
  private inRange(caster: Unit, skill: SkillDef, aim: Aim) {
    const target = aim.targetId && aim.targetId !== caster.id ? this.world.fighter(aim.targetId) : undefined;
    const delivery = deliveryOf(skill);
    if (!target) return true; // a direction / an aimed point (already pulled into range)
    // A driven pet's projectile still flies and its swing (an area on itself: cone, line, circle) still goes off at a
    // target out of range: it just misses. So does its single-target basic attack (the reach is checked again when it
    // lands: out of reach = a miss). Only target skills and aimed areas need the distance.
    const range = castRange(skill) + this.cfg.combat.rangeTolerance;
    if (
      caster.kind === "pet" &&
      caster.manual &&
      ((delivery === "target" && skill.category === "basic") ||
        delivery === "projectile" ||
        (delivery === "area" && areaOnCaster(skill)))
    )
      return true;
    return Math.hypot(target.x - caster.x, target.z - caster.z) <= range;
  }

  /** A follow-mode pet only walks to targets near its tamer. */
  private inEngageReach(pet: SummonedPet, skill: SkillDef, aim: Aim) {
    const target = this.world.fighter(aim.targetId);
    if (!target) return false;
    const tamer = pet.owner.tamer;
    return (
      Math.hypot(target.x - tamer.x, target.z - tamer.z) <=
      this.cfg.pets.maxTamerDistance + castRange(skill) + this.cfg.combat.rangeTolerance
    );
  }

  /* ----------------------------- pet orders ----------------------------- */

  /**
   * Follow mode with an order: walk into range of the target and use the skill (again and again for an
   * auto attack). Returns false when the order is over (the pet goes back to following its tamer).
   */
  driveOrder(pet: SummonedPet, dt: number, now: number): boolean {
    const order = pet.order;
    if (!order || pet.manual || pet.dead) return false;
    const done = () => {
      pet.order = order.then;
      return pet.order !== null;
    };
    const skill = this.usableSkill(pet, order.skillId);
    if (!skill) return done();
    if (!order.repeat && now >= order.expiresAt) return done();
    const tamer = pet.owner.tamer;
    // The tamer walked away: the pet comes back.
    if (Math.hypot(pet.x - tamer.x, pet.z - tamer.z) > this.cfg.pets.maxTamerDistance) return done();
    let tx = order.aimX;
    let tz = order.aimZ;
    let target: Unit | undefined;
    if (order.targetId && order.targetId !== pet.id) {
      target = this.world.fighter(order.targetId);
      const valid =
        !!target && !target.dead && (isSupport(skill) ? this.isAlly(pet, target) : this.isEnemy(pet, target));
      if (!valid || !target) return done();
      tx = target.x;
      tz = target.z;
    }
    const dx = tx - pet.x;
    const dz = tz - pet.z;
    const dist = Math.hypot(dx, dz);
    const range = deliveryOf(skill) === "area" && !areaOnCaster(skill) && !target ? skill.distance : castRange(skill);
    if (dist > range + this.cfg.combat.engageGiveUpDistance) return done();
    const facing = (Math.atan2(dx, dz) * 180) / Math.PI;
    if (dist > Math.max(0.6, range * 0.85)) {
      if (now < pet.rootedUntil || !this.world.effects.can(pet, now).move) return true;
      const maxSpeed =
        Math.max(this.world.effects.stats(pet).moveSpeed, this.cfg.movement.runSpeed) * this.moveFactor(pet, now);
      // Eased like the follow walk: no instant sprint, a soft stop on arrival.
      const remaining = dist - Math.max(0.5, range * 0.75);
      const follow = this.cfg.pets.follow;
      const wanted = Math.min(maxSpeed, remaining * follow.gain * 2);
      pet.follow.speed = moveTowards(pet.follow.speed, wanted, follow.acceleration * dt);
      const step = Math.min(remaining, pet.follow.speed * dt);
      if (step > 0) {
        const nx = pet.x + (dx / dist) * step;
        const nz = pet.z + (dz / dist) * step;
        if (!this.world.map.isWalkable(nx, nz)) return done();
        pet.x = nx;
        pet.z = nz;
        pet.yaw = turnTowards(pet.yaw, facing, this.cfg.combat.turnSpeed * dt);
        const anim = pet.follow.speed > this.cfg.movement.walkSpeed * 1.15 ? MoveMode.Run : MoveMode.Walk;
        if (pet.net.anim !== anim) pet.net.anim = anim;
        this.world.moved(pet);
      }
      return true;
    }
    if (pet.net.anim !== MoveMode.Idle) pet.net.anim = MoveMode.Idle;
    pet.follow.speed = 0;
    // Waiting for a cooldown: keep facing the target (a cast also snaps the facing to its aim).
    if (dist > 1e-3 && now >= pet.castingUntil) {
      const yaw = turnTowards(pet.yaw, facing, this.cfg.combat.turnSpeed * dt);
      if (Math.abs(deltaAngle(pet.yaw, yaw)) > 1e-4) {
        pet.yaw = yaw;
        this.world.moved(pet);
      }
    }
    const len = dist || 1;
    const aim: Aim = {
      targetId: order.targetId,
      dx: dist > 1e-3 ? dx / len : Math.sin((pet.yaw * Math.PI) / 180),
      dz: dist > 1e-3 ? dz / len : Math.cos((pet.yaw * Math.PI) / 180),
      aimX: order.aimX,
      aimZ: order.aimZ,
    };
    const error = this.tryCast(pet, skill, aim);
    if (!error && !order.repeat) return done();
    if (error === "NO_MP" || error === "SILENCED") return done();
    return true;
  }

  /* ------------------------------ casting ------------------------------ */

  /** Shared by players, pet orders and the wild AI: every rule check happens here. */
  tryCast(caster: Unit, skill: SkillDef, aim: Aim): string | null {
    const now = this.world.now();
    if (caster.dead) return "DEAD";
    const can = this.world.effects.can(caster, now);
    if (!can.attack) return "STUNNED";
    const basic = skill.category === "basic";
    if (!basic && !can.skills) return "SILENCED";
    if (now < caster.castingUntil) return "CASTING";
    if (!basic && now < caster.gcdUntil) return "GLOBAL_COOLDOWN";
    if ((caster.cooldowns.get(skill.id) ?? 0) > now) return "COOLDOWN";
    // A basic attack never costs mana (whatever its mpCost says).
    const mpCost = manaCost(skill);
    if (caster.mp < mpCost) return "NO_MP";

    caster.mp -= mpCost;
    // Wild pets wind their skills and basic attacks up for longer (config.wild.skillWindup / basicWindup: the zone
    // shows meanwhile) and may use them less often, so players can dodge and farm.
    const wild = caster.kind === "wild";
    const castTime = skill.castTime + (wild ? (basic ? this.cfg.wild.basicWindup : this.cfg.wild.skillWindup) : 0);
    let cooldown = Rules.cooldown(skill, this.world.effects.stats(caster));
    if (wild) cooldown *= basic ? 1 / this.cfg.wild.attackSpeedMultiplier : this.cfg.wild.skillCooldownMultiplier;
    caster.cooldowns.set(skill.id, now + cooldown * 1000);
    if (!basic) caster.gcdUntil = now + this.cfg.combat.globalCooldown * 1000;
    if (castTime > 0) caster.castingUntil = now + castTime * 1000;
    // While it winds up the caster stands still (rooted), walks slower (slowed) or freely (free).
    const moveShare = castTime > 0 ? castMoveFactor(skill) : 1;
    const rootFor = Math.max(moveShare <= 0 ? castTime : 0, skill.timeStopped);
    if (rootFor > 0) {
      caster.rootedUntil = Math.max(caster.rootedUntil, now + rootFor * 1000);
      this.world.setFlag(caster.net, EntityFlags.Rooted, true);
    }
    if (moveShare > 0 && moveShare < 1) {
      caster.castSlowUntil = now + castTime * 1000;
      caster.castSlow = moveShare;
    }
    if (aim.targetId !== caster.id || deliveryOf(skill) !== "self")
      caster.yaw = (Math.atan2(aim.dx, aim.dz) * 180) / Math.PI;
    // A tamer's pet keeps facing who it attacks.
    if (caster.kind === "pet" && aim.targetId && aim.targetId !== caster.id) {
      const target = this.world.fighter(aim.targetId);
      if (target && this.isEnemy(caster, target)) this.world.noteFight(caster, target.id, now);
    }
    this.world.writeTransform(caster);
    this.world.syncVitals(caster);

    const delivery = deliveryOf(skill);
    // How far along the aim the skill reaches: a circle's centre (0 on the caster), a cone's / line's length.
    const areaReach =
      delivery !== "area"
        ? skill.distance
        : areaShapeOf(skill) !== "circle"
          ? skill.distance
          : Math.hypot(aim.aimX - caster.x, aim.aimZ - caster.z);
    this.world.skillAction(caster, skill.id);
    this.world.events.emit("skillCast", { caster, skillId: skill.id, targetId: aim.targetId });
    this.world.emitCast(caster, skill.id, aim.targetId, aim.dx, aim.dz, skill.speed, areaReach, castTime);
    const aimed = aim.targetId && aim.targetId !== caster.id ? (this.world.fighter(aim.targetId) ?? null) : null;
    this.firePassives(caster, "cast", basic ? "basic" : "skill", aimed && this.isEnemy(caster, aimed) ? aimed : null);
    if (castTime > 0) this.pending.push({ at: now + castTime * 1000, caster, skill, ...aim });
    else this.launch(caster, skill, aim);
    return null;
  }

  private launch(caster: Unit, skill: SkillDef, aim: Aim) {
    if (caster.dead || !this.world.fighters.has(caster.id)) return;
    // "self" effects happen when the skill goes off, hit or miss.
    for (const effect of skill.effects) if (effect.target === "self") this.world.effects.apply(caster, caster, effect);
    const delivery = deliveryOf(skill);
    const support = isSupport(skill);
    const strike = (primaryId: string | null, x: number, z: number, area: boolean) =>
      this.queueHits(caster, skill, primaryId, x, z, area, support, aim.dx, aim.dz);

    if (support) {
      if (delivery === "self") return strike(caster.id, caster.x, caster.z, false);
      if (delivery === "area") return strike(null, aim.aimX, aim.aimZ, true);
      // A heal / buff whose ally left or walked out of range lands on the caster.
      let ally = this.world.fighter(aim.targetId) ?? caster;
      if (
        ally.dead ||
        !this.isAlly(caster, ally) ||
        Math.hypot(ally.x - caster.x, ally.z - caster.z) > skill.distance + this.cfg.combat.rangeTolerance
      )
        ally = caster;
      return strike(ally.id, ally.x, ally.z, skill.aoeRadius > 0);
    }
    switch (delivery) {
      case "target": {
        // Resolves on the target, re-checking the range when it goes off.
        const t = this.world.fighter(aim.targetId);
        if (
          t &&
          !t.dead &&
          this.isEnemy(caster, t) &&
          Math.hypot(t.x - caster.x, t.z - caster.z) <= skill.distance + this.cfg.combat.rangeTolerance
        )
          strike(t.id, t.x, t.z, skill.aoeRadius > 0);
        return;
      }
      case "area":
        return strike(null, aim.aimX, aim.aimZ, true);
      case "self":
        return strike(null, caster.x, caster.z, true);
      case "projectile":
        for (const dir of fanDirections(aim.dx, aim.dz, skill.projectiles, skill.spreadAngle))
          this.projectiles.push({
            ownerId: caster.id,
            fromPlayer: caster.kind === "pet",
            skillId: skill.id,
            x: caster.x + dir.dx * 0.5,
            z: caster.z + dir.dz * 0.5,
            dx: dir.dx,
            dz: dir.dz,
            speed: skill.speed,
            remaining: skill.distance,
            radius: skill.radius,
            pierce: skill.pierce,
            struck: new Set(),
            homingId: skill.homing ? aim.targetId : null,
          });
    }
  }

  /** Queues the hits of one strike: the first lands now, the next ones hitInterval apart. */
  private queueHits(
    caster: Unit,
    skill: SkillDef,
    primaryId: string | null,
    x: number,
    z: number,
    area: boolean,
    support: boolean,
    dx = 0,
    dz = 1,
  ) {
    const now = this.world.now();
    const affected = new Set<string>();
    for (let hit = 0; hit < skill.hits; hit++) {
      const pending: PendingHit = {
        at: now + hit * skill.hitInterval * 1000,
        caster,
        skill,
        primaryId,
        x,
        z,
        dx,
        dz,
        area,
        support,
        hit,
        hits: skill.hits,
        affected,
      };
      if (hit === 0) this.resolveHit(pending);
      else this.hits.push(pending);
    }
  }

  /** One hit lands: on the primary target (if still there) and, for areas, on everyone inside. */
  private resolveHit(pending: PendingHit) {
    const caster = pending.caster;
    // The rest of a combo is lost when its caster falls or leaves.
    if (caster.dead || !this.world.fighters.has(caster.id)) return;
    const primary = this.world.fighter(pending.primaryId);
    const targets: Unit[] = [];
    const accept = (other: Unit) => (pending.support ? this.isAlly(caster, other) : this.isEnemy(caster, other));
    if (primary && !primary.dead && accept(primary)) targets.push(primary);
    const shape = pending.area ? areaShapeOf(pending.skill) : "circle";
    if (shape !== "circle") {
      // Cones and lines start at the caster (where it stands now) along the cast direction.
      const skill = pending.skill;
      const reach = skill.distance + BODY_RADIUS;
      for (const id of this.world.grid.query(caster.x, caster.z, reach)) {
        const other = this.world.fighters.get(id);
        if (!other || other.dead || targets.includes(other) || (!pending.support && other === caster) || !accept(other))
          continue;
        const inside =
          shape === "cone"
            ? inCone(caster.x, caster.z, pending.dx, pending.dz, skill.distance, skill.coneAngle, other.x, other.z)
            : inLine(caster.x, caster.z, pending.dx, pending.dz, skill.distance, skill.width, other.x, other.z);
        if (inside) targets.push(other);
      }
    } else if (pending.area && pending.skill.aoeRadius > 0) {
      // The zone follows a living primary target, and a skill centred on its caster follows the caster.
      let cx = pending.x;
      let cz = pending.z;
      if (primary && !primary.dead) {
        cx = primary.x;
        cz = primary.z;
      } else if (!pending.primaryId && deliveryOf(pending.skill) === "area" && areaOnCaster(pending.skill)) {
        cx = caster.x;
        cz = caster.z;
      }
      const reach = pending.skill.aoeRadius + BODY_RADIUS;
      for (const id of this.world.grid.query(cx, cz, reach)) {
        const other = this.world.fighters.get(id);
        if (!other || other.dead || targets.includes(other) || (!pending.support && other === caster) || !accept(other))
          continue;
        if (Math.hypot(other.x - cx, other.z - cz) <= reach) targets.push(other);
      }
    }
    for (const target of targets) {
      const first = !pending.affected.has(target.id);
      pending.affected.add(target.id);
      if (pending.support) this.applySupport(caster, target, pending.skill, first);
      else this.applyHit(caster, target, pending.skill, pending.hit, pending.hits, first);
      if (caster.dead) return;
    }
  }

  isEnemy(fighter: Unit, other: Unit) {
    if (fighter.kind === "pet" && other.kind === "pet") return this.world.duel.areOpponents(fighter, other);
    if (fighter.kind === other.kind) return false; // no wild friendly fire
    if (other.kind === "wild" && other.spot.def.behavior === "Allied") return false;
    if (fighter.kind === "wild" && fighter.spot.def.behavior === "Allied") return false;
    return true;
  }

  /**
   * Who heals and buffs may target: itself, the same tamer's pets, group members' pets (not a duel opponent), wild
   * pets among themselves.
   */
  isAlly(fighter: Unit, other: Unit) {
    if (fighter === other) return true;
    if (fighter.kind === "pet" && other.kind === "pet")
      return (
        fighter.owner === other.owner ||
        (this.world.group.sameGroup(fighter.owner, other.owner) && !this.world.duel.areOpponents(fighter, other))
      );
    return fighter.kind === "wild" && other.kind === "wild";
  }

  /** Heal / buff on one ally: the heal on every hit, the effects once (or on every hit: everyHit). */
  private applySupport(caster: Unit, ally: Unit, skill: SkillDef, first: boolean) {
    if (skill.kind === "heal") {
      const amount = healAmount(skill, this.world.effects.stats(caster));
      const before = ally.hp;
      ally.hp = Math.min(ally.stats.maxHp, ally.hp + amount);
      this.world.syncVitals(ally);
      this.world.emitHealed(ally, caster.id, ally.hp - before, ally.hp);
    }
    for (const effect of skill.effects)
      if (effect.target === "target" && (first || effect.everyHit)) this.world.effects.apply(caster, ally, effect);
  }

  /* ------------------------------- tick -------------------------------- */

  tick(dt: number, now: number) {
    if (this.pending.length) {
      const due = this.pending.filter(cast => cast.at <= now);
      if (due.length) {
        this.pending = this.pending.filter(cast => cast.at > now);
        for (const cast of due) this.launch(cast.caster, cast.skill, cast);
      }
    }
    if (this.hits.length) {
      const due = this.hits.filter(hit => hit.at <= now);
      if (due.length) {
        this.hits = this.hits.filter(hit => hit.at > now);
        for (const hit of due) this.resolveHit(hit);
      }
    }
    for (const fighter of this.world.fighters.values()) {
      if (fighter.rootedUntil && now >= fighter.rootedUntil) {
        fighter.rootedUntil = 0;
        this.world.setFlag(fighter.net, EntityFlags.Rooted, false);
      }
    }
    if (!this.projectiles.length) return;
    const keep: Projectile[] = [];
    for (const projectile of this.projectiles) {
      if (this.stepProjectile(projectile, dt)) keep.push(projectile);
    }
    this.projectiles = keep;
  }

  /** Moves a projectile one tick. Returns false once it is spent. */
  private stepProjectile(projectile: Projectile, dt: number): boolean {
    const owner = this.world.fighter(projectile.ownerId);
    const skill = this.world.gd.skills.get(projectile.skillId);
    if (projectile.homingId) {
      const target = this.world.fighter(projectile.homingId);
      if (target && !target.dead) {
        const hx = target.x - projectile.x;
        const hz = target.z - projectile.z;
        const len = Math.hypot(hx, hz);
        if (len > 1e-3) {
          projectile.dx = hx / len;
          projectile.dz = hz / len;
        }
      } else projectile.homingId = null;
    }
    const step = Math.min(projectile.remaining, projectile.speed * dt);
    const hit = this.sweep(projectile, step, owner);
    if (hit) {
      projectile.struck.add(hit.fighter.id);
      if (owner && skill)
        this.queueHits(
          owner,
          skill,
          hit.fighter.id,
          hit.fighter.x,
          hit.fighter.z,
          skill.aoeRadius > 0,
          false,
          projectile.dx,
          projectile.dz,
        );
      if (projectile.pierce <= 0) return false;
      projectile.pierce--;
      // Carries on from the point of impact.
      projectile.x += projectile.dx * hit.t;
      projectile.z += projectile.dz * hit.t;
      projectile.remaining -= hit.t;
      return projectile.remaining > 0.01;
    }
    projectile.x += projectile.dx * step;
    projectile.z += projectile.dz * step;
    projectile.remaining -= step;
    if (projectile.remaining > 0.01 && this.world.map.inBounds(projectile.x, projectile.z)) return true;
    // Area projectiles that struck nobody explode where they stop.
    if (owner && skill && skill.aoeRadius > 0 && projectile.struck.size === 0)
      this.queueHits(owner, skill, null, projectile.x, projectile.z, true, false, projectile.dx, projectile.dz);
    return false;
  }

  /** First enemy (not struck yet) whose circle intersects the projectile segment this tick. */
  private sweep(projectile: Projectile, step: number, owner: Unit | undefined): { fighter: Unit; t: number } | null {
    const ex = projectile.x + projectile.dx * step;
    const ez = projectile.z + projectile.dz * step;
    let best: Unit | null = null;
    let bestT = Infinity;
    for (const id of this.world.grid.query(
      (projectile.x + ex) / 2,
      (projectile.z + ez) / 2,
      step / 2 + projectile.radius + 2,
    )) {
      if (id === projectile.ownerId || projectile.struck.has(id)) continue;
      const fighter = this.world.fighters.get(id);
      if (!fighter || fighter.dead) continue;
      // The caster still exists: same enemy rules as instant skills (duels included).
      // Recalled / despawned caster: the projectile keeps its side.
      if (
        owner ? !this.isEnemy(owner, fighter) : projectile.fromPlayer ? fighter.kind !== "wild" : fighter.kind !== "pet"
      )
        continue;
      if (fighter.kind === "wild" && fighter.spot.def.behavior === "Allied") continue;
      // closest point on segment
      const fx = fighter.x - projectile.x;
      const fz = fighter.z - projectile.z;
      const t = Math.max(0, Math.min(step, fx * projectile.dx + fz * projectile.dz));
      const cx = projectile.x + projectile.dx * t - fighter.x;
      const cz = projectile.z + projectile.dz * t - fighter.z;
      const rr = projectile.radius + BODY_RADIUS;
      if (cx * cx + cz * cz <= rr * rr && t < bestT) {
        bestT = t;
        best = fighter;
      }
    }
    return best ? { fighter: best, t: bestT } : null;
  }

  /* ------------------------------ damage ------------------------------- */

  /**
   * One hit of a damage skill on one target: element, buffs / debuffs of both sides, critical, shield.
   * `first` = the first hit of this skill on this target (once-per-skill effects roll then).
   */
  applyHit(attacker: Unit, target: Unit, skill: SkillDef, hit = 0, hits = 1, first = true) {
    if (skill.kind === "debuff") {
      this.applyDebuff(attacker, target, skill, first);
      return;
    }
    const cfg = this.cfg;
    const el = skill.elementId ? this.world.gd.elements.get(skill.elementId) : undefined;
    const mul = Rules.elementMultiplier(cfg, el, target.species.elements);
    // Buffs / debuffs of both sides change damage and defense.
    const res = Rules.damage(
      cfg,
      skill,
      this.world.effects.stats(attacker),
      this.world.effects.stats(target),
      mul,
      this.world.rng,
    );
    const now = this.world.now();
    const hpBefore = target.hp;
    const { toHp, absorbed } = this.world.effects.absorb(target, res.amount);
    target.hp = Math.max(0, target.hp - toHp);
    target.lastHitAt = now;
    attacker.lastHitAt = now;
    // A tamer's pet turns to whoever hits it.
    if (target.kind === "pet") this.world.noteFight(target, attacker.id, now);
    if (target.kind === "wild" && attacker.kind === "pet")
      target.damageBy.set(attacker.owner, (target.damageBy.get(attacker.owner) ?? 0) + toHp);
    this.noteFought(attacker, target, toHp);
    this.world.syncVitals(target);
    this.world.emitHit(target, attacker, res.amount, target.hp, res.crit, absorbed, {
      eff: effectiveness(mul),
      hit,
      hits,
      dot: 0,
    });
    this.world.events.emit("damaged", { target, source: attacker, amount: res.amount, crit: res.crit, absorbed });
    this.world.effects.onDamaged(target);

    if (target.kind === "wild") this.world.wild.onDamaged(target, attacker);
    // Fighting a species records it in the Monsterdex of both owners.
    if (attacker.kind === "pet") this.world.dex.seen(attacker.owner, target.species.id);
    if (target.kind === "pet") this.world.dex.seen(target.owner, attacker.species.id);
    // Passives: the attacker drinks part of the damage, the target sends part of it back.
    this.lifesteal(attacker, toHp);
    this.thorns(target, attacker, res.amount);
    if (target.hp <= 0) {
      // Duel knockout: the loser stays at 1 HP, no faint, no rewards.
      if (target.kind === "pet" && attacker.kind === "pet" && this.world.duel.onPetBeaten(target, attacker)) return;
      this.kill(target, attacker);
      return;
    }
    for (const effect of skill.effects)
      if (effect.target === "target" && (first || effect.everyHit)) this.world.effects.apply(attacker, target, effect);
    // Held item rolled on every hit (e.g. a poison barb).
    const held =
      attacker.kind === "pet" && attacker.model.heldItemId
        ? this.world.gd.items.get(attacker.model.heldItemId)?.held
        : null;
    if (held?.onHit) this.world.effects.apply(attacker, target, held.onHit);
    const source = skill.category === "basic" ? "basic" : "skill";
    this.firePassives(attacker, "hit", source, target);
    this.firePassives(target, "struck", source, attacker);
    this.checkLowHp(target, hpBefore);
  }

  /* ------------------------------ passives ------------------------------ */

  /**
   * Fires the passive triggers of `owner` for one event (see PassiveTriggerDef): each rolls its chance, waits for
   * its cooldown and applies its effect to the owner ("self") or to `other` ("target").
   */
  firePassives(owner: Unit, on: PassiveTriggerDef["on"], source: "basic" | "skill" | null, other: Unit | null) {
    if (owner.dead) return;
    const passives = this.passivesOf(owner);
    if (!passives.length) return;
    const now = this.world.now();
    for (const skill of passives) {
      const triggers = skill.passive?.triggers;
      if (!triggers?.length) continue;
      for (let i = 0; i < triggers.length; i++) {
        const trigger = triggers[i];
        if (trigger.on !== on) continue;
        if (source && trigger.source !== "any" && trigger.source !== source) continue;
        const onOther = trigger.effect.target === "target";
        const recipient = onOther ? other : owner;
        if (!recipient || recipient.dead || (onOther && recipient === owner)) continue;
        const key = `${skill.id}:${i}`;
        if (trigger.cooldown > 0 && now < (owner.passiveReadyAt?.get(key) ?? 0)) continue;
        if (trigger.effect.chance < 1 && this.world.rng() >= trigger.effect.chance) continue;
        if (trigger.cooldown > 0) (owner.passiveReadyAt ??= new Map()).set(key, now + trigger.cooldown * 1000);
        this.world.effects.apply(owner, recipient, { ...trigger.effect, chance: 1 });
        if (owner.dead) return;
      }
    }
  }

  /** Lifesteal: the attacker heals a share of the damage that reached the hit points (its species' HP leech plus
   * its passives'). */
  private lifesteal(attacker: Unit, toHp: number) {
    if (attacker.dead || toHp <= 0) return;
    let share = attacker.stats.hpLeech;
    for (const skill of this.passivesOf(attacker)) share += skill.passive?.lifesteal ?? 0;
    if (share <= 0 || attacker.hp >= attacker.stats.maxHp) return;
    const amount = Math.round(toHp * Math.min(1, share));
    if (amount <= 0) return;
    const before = attacker.hp;
    attacker.hp = Math.min(attacker.stats.maxHp, attacker.hp + amount);
    this.world.syncVitals(attacker);
    this.world.emitHealed(attacker, attacker.id, attacker.hp - before, attacker.hp);
  }

  /** Thorns passives: the target sends a share of a hit's damage back to its attacker. */
  private thorns(target: Unit, attacker: Unit, amount: number) {
    if (attacker.dead || attacker === target || amount <= 0) return;
    let share = 0;
    for (const skill of this.passivesOf(target)) share += skill.passive?.thorns ?? 0;
    if (share <= 0) return;
    this.applyTickDamage(target, attacker, Math.max(1, Math.round(amount * Math.min(1, share))));
  }

  /** lowHp passives: the fighter's HP just fell under its passives' threshold. */
  private checkLowHp(fighter: Unit, hpBefore: number) {
    if (fighter.dead || fighter.hp >= hpBefore) return;
    for (const skill of this.passivesOf(fighter)) {
      const passive = skill.passive;
      if (!passive?.triggers.some(trigger => trigger.on === "lowHp")) continue;
      const line = fighter.stats.maxHp * passive.lowHp;
      if (hpBefore >= line && fighter.hp < line) {
        this.firePassives(fighter, "lowHp", null, null);
        return;
      }
    }
  }

  /** A debuff skill lands: effects only, no damage (the target still fights back). */
  private applyDebuff(attacker: Unit, target: Unit, skill: SkillDef, first: boolean) {
    target.lastHitAt = this.world.now();
    attacker.lastHitAt = target.lastHitAt;
    this.noteFought(attacker, target, 0);
    if (target.kind === "wild") this.world.wild.onDamaged(target, attacker);
    if (attacker.kind === "pet") this.world.dex.seen(attacker.owner, target.species.id);
    if (target.kind === "pet") this.world.dex.seen(target.owner, attacker.species.id);
    for (const effect of skill.effects)
      if (effect.target === "target" && (first || effect.everyHit)) this.world.effects.apply(attacker, target, effect);
  }

  /**
   * Damage-over-time tick (and thorns). The source may be gone (recalled, despawned): no rewards then. Wakes a sleeping
   * target, except from its own sleep's ticks.
   */
  applyTickDamage(src: Unit | null, target: Unit, amount: number, statusId = "") {
    if (target.dead) return;
    const hpBefore = target.hp;
    const { toHp, absorbed } = this.world.effects.absorb(target, amount);
    target.hp = Math.max(0, target.hp - toHp);
    target.lastHitAt = this.world.now();
    if (target.kind === "wild" && src?.kind === "pet")
      target.damageBy.set(src.owner, (target.damageBy.get(src.owner) ?? 0) + toHp);
    if (src) this.noteFought(src, target, toHp);
    this.world.syncVitals(target);
    const bit = this.world.gd.statusBits.get(statusId);
    this.world.emitHit(target, src, amount, target.hp, false, absorbed, {
      eff: 0,
      hit: 0,
      hits: 1,
      dot: bit ? Math.log2(bit) + 1 : 0,
    });
    this.world.events.emit("damaged", { target, source: src, amount, crit: false, absorbed });
    this.world.effects.onDamaged(target, statusId);
    if (target.kind === "wild" && src) this.world.wild.onDamaged(target, src);
    if (target.hp > 0) {
      this.checkLowHp(target, hpBefore);
      return;
    }
    if (target.kind === "pet" && src?.kind === "pet" && this.world.duel.onPetBeaten(target, src)) return;
    this.kill(target, src);
  }

  private kill(target: Unit, killer: Unit | null) {
    target.dead = true;
    this.world.effects.clear(target);
    this.world.setFlag(target.net, EntityFlags.Dead, true);
    // A wild pet finished by a status whose caster was recalled (pet change) still rewards who fought it.
    if (target.kind === "wild" && killer?.kind !== "pet") killer = this.fallbackKiller(target) ?? killer;
    // A wild pet beaten by a player's pet may stay down, ready to be captured.
    let downed = false;
    if (target.kind === "wild" && killer?.kind === "pet") {
      const chance = this.world.gd.downedChanceOf(target.species);
      downed = chance > 0 && (chance >= 1 || this.world.rng() < chance);
    }
    this.world.emitDied(target, killer, downed);
    this.world.events.emit("fainted", { target, killer });
    if (killer && !killer.dead && killer !== target) this.firePassives(killer, "kill", null, null);

    if (target.kind === "pet") {
      target.order = null;
      // Fainted: persists at 0 HP, recalled shortly after so the death anim plays. The next pet may come out at once.
      target.model.hp = 0;
      target.owner.swapFree = true;
      target.owner.profile.markDirty();
      const owner = target.owner;
      this.world.schedule(1500, () => {
        if (owner.pet === target) {
          this.world.recall(owner);
          this.world.net.profileChanged(owner);
        }
      });
      return;
    }

    this.world.wild.onDied(target, downed && killer?.kind === "pet" ? killer.owner : null);
    if (downed)
      this.world.events.emit("wildDowned", { wild: target, by: killer?.kind === "pet" ? killer.owner : null });
    if (killer?.kind === "pet") this.rewardGroup(killer, target);
  }

  /** Remembers that a tamer's pet fought a wild pet, either way round (exp split, combat.expSplit). */
  private noteFought(one: Unit, other: Unit, damage: number) {
    let wild: WildPet;
    let pet: SummonedPet;
    if (one.kind === "pet" && other.kind === "wild") {
      pet = one;
      wild = other;
    } else if (one.kind === "wild" && other.kind === "pet") {
      wild = one;
      pet = other;
      damage = 0;
    } else return;
    pet.owner.lastFightAt = this.world.now();
    const entry = wild.fought.get(pet.model.id);
    if (entry) entry.damage += damage;
    else wild.fought.set(pet.model.id, { session: pet.owner, damage });
  }

  /** The pet out of the player who hurt a wild pet the most (and still has a pet out): its defeater. */
  private fallbackKiller(wild: WildPet): SummonedPet | null {
    let best: SummonedPet | null = null;
    let bestDamage = -1;
    for (const [session, damage] of wild.damageBy) {
      const pet = session.pet;
      if (!pet || pet.dead || damage <= bestDamage) continue;
      best = pet;
      bestDamage = damage;
    }
    return best;
  }

  /**
   * Splits a defeated wild pet's rewards among the killer's group members standing
   * near it (config.group): exp by mode (equal / level / damage) with a per-member
   * bonus, an optional killer bonus and an anti-carry level gap; gold split or full;
   * loot by mode (killer / roundRobin / random / personal). Solo = everything.
   */
  private rewardGroup(killer: SummonedPet, wild: WildPet) {
    const cfg = this.cfg.group;
    const group = this.world.group.of(killer.owner);
    const near = this.world.group
      .members(killer.owner)
      .filter(
        session =>
          session === killer.owner || Math.hypot(session.tamer.x - wild.x, session.tamer.z - wild.z) <= cfg.shareRadius,
      );
    for (const session of near) this.world.quests.onDefeated(session, wild.species.id);

    // Anti-carry: members far below the group's highest tamer get nothing (the killer always shares).
    const top = Math.max(...near.map(session => session.profile.character.level));
    const sharers =
      cfg.maxLevelGap > 0
        ? near.filter(session => session === killer.owner || top - session.profile.character.level <= cfg.maxLevelGap)
        : near;
    const mode = group?.expMode ?? cfg.expMode;
    const weights = sharers.map(session => {
      const weight =
        mode === "level"
          ? session.pet && !session.pet.dead
            ? session.pet.level
            : 1
          : mode === "damage"
            ? (wild.damageBy.get(session) ?? 0)
            : 1;
      return session === killer.owner ? weight * (1 + cfg.killerBonus) : weight;
    });
    const shares = Rules.expShares(weights, cfg.expBonusPerMember);
    sharers.forEach((session, i) =>
      this.reward(
        session,
        session.pet && !session.pet.dead ? session.pet : null,
        wild,
        shares[i],
        cfg.goldMode === "each" ? 1 : shares[i],
      ),
    );
    this.world.events.emit("wildDefeated", { wild, killer, sharers });

    // Loot.
    const tables = this.world.gd.dropTablesFor(wild.species, wild.spot.def.dropTableId);
    const roll = () =>
      Rules.rollDrops(wild.species.drops, tables, wild.level, this.world.rng, this.cfg.economy.dropRateMultiplier);
    const lootMode = group ? group.lootMode : "killer";
    if (lootMode === "personal") {
      for (const session of sharers) this.giveLoot(session, roll());
      return;
    }
    const items = roll();
    if (lootMode === "killer" || sharers.length === 1) {
      this.giveLoot(killer.owner, items);
      return;
    }
    const byMember = new Map<PlayerSession, RolledItem[]>();
    for (const it of items) {
      let to: PlayerSession;
      if (lootMode === "roundRobin") {
        to = sharers[group!.nextLoot % sharers.length];
        group!.nextLoot++;
      } else to = sharers[randomInt(this.world.rng, 0, sharers.length - 1)];
      let list = byMember.get(to);
      if (!list) byMember.set(to, (list = []));
      list.push(it);
    }
    for (const [session, list] of byMember) this.giveLoot(session, list);
  }

  private giveLoot(session: PlayerSession, items: RolledItem[]) {
    if (!items.length) return;
    const loot: { itemId: string; quantity: number; lost: boolean; mailed?: boolean }[] = [];
    for (const it of items)
      loot.push({ ...it, lost: !session.profile.addItem(this.world.gd, "bag", it.itemId, it.quantity) });
    session.profile.markDirty();
    // Bag full: the rest goes to the mailbox instead of being lost.
    const overflow = loot.filter(entry => entry.lost);
    if (overflow.length && this.cfg.mail.lootOverflow && this.cfg.features.mail) {
      for (const entry of overflow) {
        entry.lost = false;
        entry.mailed = true;
      }
      sendSystemMail(session.profile.character.id, {
        ...systemMailText("loot_overflow"),
        items: overflow.map(entry => ({ itemId: entry.itemId, quantity: entry.quantity })),
      }).catch(error => logger.error("loot overflow mail failed", error));
    }
    this.world.net.send(session, S2C.Loot, loot);
    const gained = loot
      .filter(entry => !entry.lost && !entry.mailed)
      .map(entry => ({ itemId: entry.itemId, quantity: entry.quantity }));
    if (gained.length) this.world.events.emit("itemsGained", { s: session, items: gained, source: "loot" });
    this.world.net.profileChanged(session);
  }

  /**
   * The tamer's pets that get a part of a defeated wild pet's exp, each with its part (summing to 1): by
   * combat.expSplit among the pets that fought it (still in the party; fainted ones only with combat.expFainted),
   * else all to the pet out.
   */
  private petShares(session: PlayerSession, pet: SummonedPet | null, wild: WildPet) {
    const combat = this.cfg.combat;
    const fought: { model: PetModel; damage: number }[] = [];
    if (combat.expSplit !== "active") {
      for (const [uid, entry] of wild.fought) {
        if (entry.session !== session) continue;
        const model = session.profile.pets.get(uid);
        if (!model || model.location !== "party") continue;
        const hp = pet && pet.model.id === uid ? pet.hp : model.hp;
        if (hp <= 0 && !combat.expFainted) continue;
        fought.push({ model, damage: entry.damage });
      }
    }
    if (!fought.length) return pet ? [{ model: pet.model, weight: 1 }] : [];
    const total = combat.expSplit === "damage" ? fought.reduce((sum, entry) => sum + entry.damage, 0) : 0;
    return fought.map(entry => ({
      model: entry.model,
      weight: total > 0 ? entry.damage / total : 1 / fought.length,
    }));
  }

  /** Exp and gold of one sharing member (share = fraction of the pool, already scaled by the party bonus). */
  private reward(session: PlayerSession, pet: SummonedPet | null, wild: WildPet, share: number, goldShare: number) {
    const gd = this.world.gd;
    const eco = this.cfg.economy;
    // The tamer's exp: the pool at the level of the pet out.
    const baseExp = Rules.expReward(wild.species.expYield, wild.level, pet ? pet.level : wild.level);
    const exp = share > 0 ? Math.max(1, Math.floor(baseExp * share * eco.expMultiplier)) : 0;
    // The pets' exp: each pet that fought gets its part, at its own level (combat.expSplit).
    const pets: { uid: string; exp: number; level: number; levelUp: boolean }[] = [];
    for (const { model, weight } of this.petShares(session, pet, wild)) {
      const species = gd.species.get(model.speciesId);
      if (!species || share <= 0 || weight <= 0) continue;
      const summoned = pet && pet.model.id === model.id ? pet : null;
      const petBase = Rules.expReward(wild.species.expYield, wild.level, summoned ? summoned.level : model.level);
      const petExp = Math.max(1, Math.floor(petBase * share * weight * eco.expMultiplier));
      const lv = { level: model.level, exp: model.exp };
      const ups = addExp(species, lv, petExp);
      if (ups > 0 && summoned) {
        const old = summoned.stats;
        model.level = lv.level;
        model.exp = lv.exp;
        summoned.level = model.level;
        summoned.stats = statsOf(gd, species, summoned.level, model);
        summoned.hp = Math.min(summoned.stats.maxHp, summoned.hp + (summoned.stats.maxHp - old.maxHp));
        summoned.mp = Math.min(summoned.stats.maxMp, summoned.mp + (summoned.stats.maxMp - old.maxMp));
        summoned.net.level = summoned.level;
        summoned.net.maxHp = summoned.stats.maxHp;
        summoned.net.maxMp = summoned.stats.maxMp;
        this.world.syncVitals(summoned);
      } else if (ups > 0) {
        // Resting in the party: its HP / MP grow with its maximums (a fainted pet stays at 0).
        const old = statsOf(gd, species, model.level, model);
        model.level = lv.level;
        model.exp = lv.exp;
        const grown = statsOf(gd, species, model.level, model);
        if (model.hp > 0) model.hp = Math.min(grown.maxHp, model.hp + Math.max(0, grown.maxHp - old.maxHp));
        model.mp = Math.min(grown.maxMp, model.mp + Math.max(0, grown.maxMp - old.maxMp));
      } else model.exp = lv.exp;
      pets.push({ uid: model.id, exp: petExp, level: model.level, levelUp: ups > 0 });
    }

    const character = session.profile.character;
    character.statDefeats++;
    const tamerExp = Math.floor(exp * this.cfg.combat.tamerExpShare);
    const tLv = { level: character.level, exp: character.exp };
    const tamerUps = addExp(gd.config.tamer, tLv, tamerExp);
    character.level = tLv.level;
    character.exp = tLv.exp;
    if (tamerUps > 0) session.tamer.net.level = character.level;
    for (const entry of pets) {
      const model = entry.levelUp ? session.profile.pets.get(entry.uid) : undefined;
      if (model) this.world.events.emit("petLevelUp", { s: session, pet: model, level: model.level });
    }
    if (tamerUps > 0) this.world.events.emit("tamerLevelUp", { s: session, level: character.level });

    const goldBase = wild.species.goldYield * wild.level * eco.goldMultiplier;
    const gold =
      goldBase > 0 && goldShare > 0
        ? Math.max(1, Math.round(goldBase * goldShare * (1 + (this.world.rng() * 2 - 1) * eco.goldVariance)))
        : 0;
    if (gold > 0) character.gold = Math.min(eco.maxGold, character.gold + gold);
    session.profile.markDirty();
    // The pet fields: the pet out's part (else the first one's).
    const main = pets.find(entry => pet && entry.uid === pet.model.id) ?? pets[0];
    this.world.net.send(session, S2C.Exp, {
      petUid: main?.uid ?? "",
      petExp: main?.exp ?? 0,
      petLevel: main?.level ?? 0,
      petLevelUp: main?.levelUp ?? false,
      tamerExp,
      tamerLevel: character.level,
      tamerLevelUp: tamerUps > 0,
      gold,
      pets,
    });
    this.world.net.profileChanged(session);
    this.world.events.emit("rewarded", { s: session, wild, petExp: main?.exp ?? 0, tamerExp, gold, pets });
  }

  /* ------------------------------- regen ------------------------------- */

  /**
   * HP and MP regeneration. In combat (hit or hitting within combat.regenDelay) only the HP regen stat (species,
   * passives) heals; out of combat at least combat.outOfCombatRegen (wild pets: wild.outOfCombatRegen) of the max
   * HP per second, and a tamer's pet at least combat.outOfCombatMpRegen of its max MP.
   */
  regen(fighter: Unit, dt: number, now: number) {
    if (fighter.dead) return;
    const combat = this.cfg.combat;
    const wild = fighter.kind === "wild";
    const inCombat = now - fighter.lastHitAt < combat.regenDelay * 1000;
    const max = fighter.stats.maxHp;
    if (fighter.hp < max) {
      const share = wild ? this.cfg.wild.outOfCombatRegen : combat.outOfCombatRegen;
      const perSecond = inCombat ? fighter.stats.hpRegen : Math.max(fighter.stats.hpRegen, max * share);
      if (perSecond > 0) fighter.hp = Math.min(max, fighter.hp + perSecond * dt);
    }
    if (fighter.mp < fighter.stats.maxMp) {
      const outShare = !inCombat && !wild ? combat.outOfCombatMpRegen : 0;
      const perSecond = Math.max(fighter.stats.mpRegen, 0.5, fighter.stats.maxMp * outShare);
      fighter.mp = Math.min(fighter.stats.maxMp, fighter.mp + perSecond * dt);
    }
    this.world.syncVitals(fighter);
  }
}
