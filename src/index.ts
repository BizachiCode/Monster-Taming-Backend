import "reflect-metadata";
import path from "node:path";
import { createServer } from "./app/server.js";
import { startWorker } from "./app/worker.js";
import { loadGameData, setGameData } from "./config/catalog.js";
import { env } from "./config/env.js";
import { initDatabase } from "./infrastructure/database/data-source.js";
import { checkModuleConfigs } from "./modules/extensions/world-module.js";
import { logger } from "./shared/logging/logger.js";

/** Boot: catalog (refuses broken data and module config), database (tables checked), game server, background jobs. */
async function main() {
  const gameDataDir = path.resolve(env.GAMEDATA_DIR);
  const catalog = loadGameData(gameDataDir);
  // The game modules registered themselves when app/server.ts imported src/game-modules.
  const moduleProblems = checkModuleConfigs(catalog);
  if (moduleProblems.length) throw new Error("Invalid module config:\n  " + moduleProblems.join("\n  "));
  setGameData(catalog);
  logger.info(
    `game data v${catalog.file.version}: ${catalog.species.size} species, ${catalog.skills.size} skills, ` +
      `${catalog.items.size} items, ${catalog.maps.size} maps (${gameDataDir})`,
  );

  const database = await initDatabase();
  logger.info(`database ready: ${database.options.type} ${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME}`);

  const server = createServer();
  await server.listen(env.PORT);
  logger.info(`listening on port ${env.PORT} (ws://127.0.0.1:${env.PORT} on this machine)`);
  startWorker();
}

main().catch(error => {
  logger.error(error);
  process.exit(1);
});
