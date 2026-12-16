import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FOLLOW,
  deltaAngle,
  followSlot,
  followStep,
  newFollowState,
  turnTowards,
} from "../src/domain/rules/FollowRules.js";

const open = () => true;

/** Walks a tamer (speed m/s along yaw) for `seconds`; returns the pet's ticks. */
function walk(seconds: number, speed: number, yaw: number, from = { x: 0, z: 0 }) {
  const dt = 0.05;
  const state = newFollowState();
  const slot = followSlot(from.x, from.z, yaw, 2.5, open)!;
  let pet = { x: slot.x, z: slot.z, yaw };
  let tamer = { ...from };
  const ticks: { pet: typeof pet; tamer: typeof tamer; anim: string; speed: number }[] = [];
  for (let t = 0; t < seconds; t += dt) {
    const rad = (yaw * Math.PI) / 180;
    tamer = { x: tamer.x + Math.sin(rad) * speed * dt, z: tamer.z + Math.cos(rad) * speed * dt };
    const step = followStep(state, {
      petX: pet.x,
      petZ: pet.z,
      petYaw: pet.yaw,
      tamerX: tamer.x,
      tamerZ: tamer.z,
      tamerYaw: yaw,
      followDistance: 2.5,
      maxSpeed: 6,
      walkSpeed: 3,
      dt,
      walkable: open,
      config: DEFAULT_FOLLOW,
    });
    pet = { x: step.x, z: step.z, yaw: step.yaw };
    ticks.push({ pet, tamer, anim: step.anim, speed: state.speed });
  }
  return ticks;
}

test("follow: a walking tamer's pet keeps pace beside it (no stop-and-go)", () => {
  const ticks = walk(5, 3, 0);
  const steady = ticks.slice(20); // after the first second
  assert.ok(
    steady.every(t => t.anim === "walk"),
    `anims: ${[...new Set(steady.map(t => t.anim))]}`,
  );
  for (const t of steady) assert.ok(Math.abs(t.speed - 3) < 0.4, `speed ${t.speed}`);
  // Beside (right) and a little behind: out of the line a camera behind the tamer looks along.
  const last = steady[steady.length - 1];
  assert.ok(last.pet.x - last.tamer.x > 1.4, `side offset ${last.pet.x - last.tamer.x}`);
  assert.ok(last.pet.z < last.tamer.z, "behind");
});

test("follow: the pet settles when its tamer stops and stays still", () => {
  const dt = 0.05;
  const state = newFollowState();
  let pet = { x: 0, z: -6, yaw: 0 };
  const anims: string[] = [];
  for (let t = 0; t < 4; t += dt) {
    const step = followStep(state, {
      petX: pet.x,
      petZ: pet.z,
      petYaw: pet.yaw,
      tamerX: 0,
      tamerZ: 0,
      tamerYaw: 0,
      followDistance: 2.5,
      maxSpeed: 6,
      walkSpeed: 3,
      dt,
      walkable: open,
      config: DEFAULT_FOLLOW,
    });
    pet = { x: step.x, z: step.z, yaw: step.yaw };
    anims.push(step.anim);
  }
  const tail = anims.slice(-40); // the last 2 s
  assert.ok(
    tail.every(anim => anim === "idle"),
    `settled: ${tail.join(",")}`,
  );
  const slot = followSlot(0, 0, 0, 2.5, open)!;
  assert.ok(Math.hypot(pet.x - slot.x, pet.z - slot.z) < 0.35, "at its slot");
  // Once settled it faces the way the tamer looks.
  assert.ok(Math.abs(deltaAngle(pet.yaw, 0)) < 1, `yaw ${pet.yaw}`);
});

test("follow: no walkable slot beside the tamer → on the line to it (or stays put)", () => {
  const onlyBehind = (x: number) => Math.abs(x) < 0.5; // a narrow path along z
  const slot = followSlot(0, 0, 0, 2.5, onlyBehind)!;
  assert.ok(Math.abs(slot.x) < 1e-9 && slot.z < 0, "straight behind on a narrow path");
  assert.equal(
    followSlot(0, 0, 0, 2.5, () => false),
    null,
  );
});

test("follow: angles turn the short way and stay in [-180, 180)", () => {
  assert.equal(turnTowards(170, -170, 5), 175);
  assert.equal(turnTowards(170, -170, 30), -170);
  assert.equal(deltaAngle(350, 10), 20);
  assert.equal(turnTowards(180, 180, 10), -180);
});
