import type { ZodType } from "zod";
import type { GameData } from "../../domain/catalog/GameData.js";
import type { LimitKind } from "../../domain/anticheat/TokenBucket.js";
import type { GameEventMap, GameEventName } from "../world/game-events.js";
import type { Reply } from "../world/protocol.js";
import type { PlayerSession } from "../world/runtime.js";
import type { World } from "../world/world.js";

/** Settings of a module without a schema: config.modules[<name>] as exported. */
export type RawModuleConfig = Record<string, unknown>;

/**
 * What a module gets in `setup`, once per map channel (room).
 * Everything registered here lives as long as that room.
 */
export interface ModuleContext<C = RawModuleConfig> {
  readonly world: World;
  /**
   * This module's settings: config.modules[<name>] of the game data, parsed by the module's `config` schema (defaults
   * filled in) when it has one, else as exported ({} when absent).
   */
  readonly config: C;
  /**
   * Adds a request (client: room.Request / IWorldRoom.RequestAsync). Same treatment as
   * the core ones: rate limit category, plain-object payload, errors logged and
   * answered SERVER_ERROR, `saveNow: true` in the reply saves the player.
   */
  request(
    type: string,
    handler: (session: PlayerSession, payload: Record<string, unknown>) => Reply | Promise<Reply>,
    kind?: LimitKind,
  ): void;
  /** Subscribes to a simulation event (captures, defeats, level ups…). */
  on<K extends GameEventName>(name: K, handler: (event: GameEventMap[K]) => void): void;
  /** Called on every simulation tick (dt and server time in ms). */
  tick(fn: (dtMs: number, now: number) => void): void;
  /** Repeating timer on the room clock. */
  every(ms: number, fn: () => void): void;
  /** Sends a message to one player (client: IWorldRoom.Subscribe(type, …)). */
  send(session: PlayerSession, type: string, message: unknown): void;
  /** Marks the player's profile changed (pushed to the client, saved by the next flush). */
  profileChanged(session: PlayerSession): void;
  /**
   * This module's saved state for a player (character.moduleData[<name>], created empty).
   * Change it in place, then call saveLater(s); it is written with the profile.
   */
  state(session: PlayerSession): Record<string, unknown>;
  /** Marks the profile dirty: saved by the next periodic flush or on leave. */
  saveLater(session: PlayerSession): void;
}

/**
 * A self-contained feature: requests, event handlers, ticks and its own config, in
 * one file, without touching the core. The file registers it (src/game-modules/<name>.ts):
 *
 *   export const killStreakModule: WorldModule = {
 *     name: "killStreak",
 *     setup(ctx) { ctx.on("wildDefeated", …); ctx.request("killStreak.get", …); },
 *   };
 *   registerModule(killStreakModule);
 *
 * and src/game-modules/index.ts imports that file (one line). A module is on unless
 * config.modules.<name>.enabled is false. Offline twin: an IOfflineModule with the same name
 * (Assets/MonsterTaming/Core/Modules, listed in OfflineModuleList.cs).
 */
export interface WorldModule<C = RawModuleConfig> {
  name: string;
  /**
   * Schema of config.modules.<name> (zod). Give every field a default so a game without this config still boots;
   * `enabled` is read before parsing and need not be declared. Invalid config stops the boot (checkModuleConfigs).
   * Defaults never name items or species: content comes from the game's export (Unity ModuleConfigAsset), and a
   * default id missing from the catalog would stop the boot.
   */
  config?: ZodType<C>;
  /**
   * Checks the parsed config against the catalog (unknown item ids, species…): every string returned is a problem,
   * and problems stop the boot like broken game data does.
   */
  validate?(config: C, gd: GameData): string[];
  setup(ctx: ModuleContext<C>): void;
}

const registry = new Map<string, WorldModule<unknown>>();

export function registerModule<C = RawModuleConfig>(module: WorldModule<C>) {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(module.name)) throw new Error(`module name '${module.name}' is invalid`);
  if (registry.has(module.name)) throw new Error(`module '${module.name}' is registered twice`);
  registry.set(module.name, module as WorldModule<unknown>);
}

export function unregisterModule(name: string) {
  registry.delete(name);
}

export function registeredModules(): WorldModule<unknown>[] {
  return [...registry.values()];
}

/** config.modules[<name>] as exported ({} when absent). */
export const rawModuleConfig = (gd: GameData, name: string): RawModuleConfig => gd.config.modules[name] ?? {};

/** Whether config.modules.<name>.enabled leaves the module on (it is on unless that is false). */
export const moduleEnabled = (gd: GameData, name: string) => rawModuleConfig(gd, name).enabled !== false;

/** A module's settings parsed by its schema (defaults filled in), or the problems that made them invalid. */
export function parseModuleConfig<C>(
  module: WorldModule<C>,
  gd: GameData,
): { ok: true; config: C } | { ok: false; problems: string[] } {
  const raw = rawModuleConfig(gd, module.name);
  if (!module.config) return { ok: true, config: raw as C };
  const parsed = module.config.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      problems: parsed.error.issues.map(
        issue => `config.modules.${module.name}.${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`,
      ),
    };
  return { ok: true, config: parsed.data };
}

/**
 * Checks the config of every registered, enabled module against its schema and the catalog. Called at boot after the
 * game data loaded (src/index.ts): a non-empty list stops the server, like broken game data.
 */
export function checkModuleConfigs(gd: GameData): string[] {
  const problems: string[] = [];
  for (const module of registry.values()) {
    if (!moduleEnabled(gd, module.name)) continue;
    const parsed = parseModuleConfig(module, gd);
    if (!parsed.ok) {
      problems.push(...parsed.problems);
      continue;
    }
    for (const problem of module.validate?.(parsed.config, gd) ?? [])
      problems.push(`config.modules.${module.name}: ${problem}`);
  }
  return problems;
}
