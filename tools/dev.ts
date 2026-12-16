/**
 * Development helpers run by npm scripts (never by the server itself):
 *
 *   tsx tools/dev.ts prepare   before `npm start` / `npm test`: writes .env from .env.example on the first run, then,
 *                              when DB_HOST is this machine and nothing answers on DB_PORT, starts the private database
 *   tsx tools/dev.ts stop      `npm run db:stop`: stops the private database
 *
 * Both do nothing with NODE_ENV=production. Settings: DB_* (src/config/env.ts), DEV_DB_DIR (folder of the private
 * database, default localdb) and DEV_DB_MYSQLD (the mysqld / mariadbd to run, default: found on this machine).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureEnvFile } from "./env-file.js";
import {
  findProgram,
  isListening,
  isLoopback,
  startPrivateDatabase,
  stopPrivateDatabase,
  type PrivateDatabase,
} from "./private-db.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const log = (line: string) => console.log(`[dev] ${line}`);

const NO_PROGRAM = `No MySQL or MariaDB server could be found to start a private development database.
Install one of them and run npm start again:
  - MySQL 8.4 LTS: https://dev.mysql.com/downloads/mysql/ (the default install path is found automatically)
  - MariaDB 10.6+: https://mariadb.org/download/
  - XAMPP: https://www.apachefriends.org/ (C:\\xampp\\mysql is found automatically)
Or set DEV_DB_MYSQLD in .env to the full path of mysqld / mariadbd,
or point DB_HOST / DB_PORT / DB_USER / DB_PASSWORD in .env at a MySQL or MariaDB server you already run.`;

/** The configuration the server will read (imported after .env exists, so it sees it). */
async function loadConfig() {
  const { env } = await import("../src/config/env.js");
  const database: PrivateDatabase = {
    dir: path.resolve(root, process.env.DEV_DB_DIR || "localdb"),
    port: env.DB_PORT,
  };
  return { env, database };
}

async function prepare() {
  const created = ensureEnvFile(root);
  if (created) log(`created ${created} from .env.example (with a new JWT_SECRET and ADMIN_API_KEY)`);
  const { env, database } = await loadConfig();
  if (env.NODE_ENV === "production") return;
  if (!isLoopback(env.DB_HOST) || (await isListening(env.DB_HOST, env.DB_PORT))) return;
  const program = findProgram(database, process.env.DEV_DB_MYSQLD);
  if (!program) {
    console.error(`\nNothing answers on ${env.DB_HOST}:${env.DB_PORT}. ${NO_PROGRAM}\n`);
    process.exit(1);
  }
  if (env.DB_USER !== "root" || env.DB_PASSWORD !== "")
    log(`note: the private database has root without a password; .env uses DB_USER=${env.DB_USER}`);
  await startPrivateDatabase(database, program, log);
}

async function stop() {
  const { env, database } = await loadConfig();
  if (env.NODE_ENV === "production") return;
  log((await stopPrivateDatabase(database, log)) ? "private database stopped" : "the private database is not running");
}

const commands: Record<string, () => Promise<void>> = { prepare, stop };
const command = commands[process.argv[2] ?? ""];
if (!command) {
  console.error(`usage: tsx tools/dev.ts <${Object.keys(commands).join(" | ")}>`);
  process.exit(2);
}
command().catch(error => {
  console.error(`[dev] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
