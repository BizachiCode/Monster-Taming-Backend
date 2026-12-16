/**
 * Writes test/module-defaults/<name>.json: the defaults of every game module's config schema (WorldModule.config),
 * what a game without config.modules.<name> plays with. Compare them with the offline twin's config class
 * (IOfflineModuleConfig.ConfigType in C#): both must have the same defaults.
 *   npm run module-defaults            every module
 *   npm run module-defaults -- summon  one module
 */
import fs from "node:fs";
import path from "node:path";
import "../src/game-modules/index.js";
import { registeredModules } from "../src/modules/extensions/world-module.js";

const only = new Set(process.argv.slice(2));
const dir = path.resolve("test/module-defaults");
fs.mkdirSync(dir, { recursive: true });
let written = 0;
for (const module of registeredModules()) {
  if (!module.config || (only.size && !only.has(module.name))) continue;
  const defaults = module.config.parse({});
  fs.writeFileSync(path.join(dir, `${module.name}.json`), JSON.stringify(defaults, null, 2) + "\n");
  written++;
}
console.log(`module defaults: ${written} module(s) written to ${dir}`);
