import { registerEffect } from "../modules/world/systems/effects.js";

/**
 * Example custom instant effect, usable by any skill as { type: "manaDrain", magnitude: 0.15 } (in Unity: SkillData ›
 * Effects › Custom Effect = manaDrain): takes magnitude x the target's max MP and gives it to the caster. Offline twin:
 * Assets/MonsterTaming/Core/Modules/ExtraEffectsOffline.cs (same id, same rule).
 */
registerEffect("manaDrain", ({ world, source, target, magnitude }) => {
  const amount = Math.min(target.mp, Math.round(target.stats.maxMp * magnitude));
  if (amount <= 0) return;
  target.mp -= amount;
  world.syncVitals(target);
  if (source && !source.dead) {
    source.mp = Math.min(source.stats.maxMp, source.mp + amount);
    world.syncVitals(source);
  }
});
