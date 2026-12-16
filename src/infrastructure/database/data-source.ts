import "reflect-metadata";
import mysql, { type PoolOptions } from "mysql2";
import mysqlPromise, { type Connection, type RowDataPacket } from "mysql2/promise";
import { DataSource } from "typeorm";
import { env } from "../../config/env.js";
import { Account } from "./entities/Account.js";
import { RefreshToken } from "./entities/RefreshToken.js";
import { Character } from "./entities/Character.js";
import { PetInstance } from "./entities/PetInstance.js";
import { InventoryItem } from "./entities/InventoryItem.js";
import { CheatReport } from "./entities/CheatReport.js";
import { CharacterQuest } from "./entities/CharacterQuest.js";
import { Friendship } from "./entities/Friendship.js";
import { Block } from "./entities/Block.js";
import { PlayerReport } from "./entities/PlayerReport.js";
import { AccountCode } from "./entities/AccountCode.js";
import { Guild } from "./entities/Guild.js";
import { GuildMember } from "./entities/GuildMember.js";
import { GuildInvite } from "./entities/GuildInvite.js";
import { Mail } from "./entities/Mail.js";
import { MarketListing } from "./entities/MarketListing.js";
import { IapPurchase } from "./entities/IapPurchase.js";
import { AdminAccount } from "./entities/AdminAccount.js";
import { AdminAuditEntry } from "./entities/AdminAuditEntry.js";
import { AdminSetting } from "./entities/AdminSetting.js";
import { ensureSchema } from "./schema.js";

export const entities = [
  Account,
  RefreshToken,
  Character,
  PetInstance,
  InventoryItem,
  CheatReport,
  CharacterQuest,
  Friendship,
  Block,
  PlayerReport,
  AccountCode,
  Guild,
  GuildMember,
  GuildInvite,
  Mail,
  MarketListing,
  IapPurchase,
  AdminAccount,
  AdminAuditEntry,
  AdminSetting,
];

/** Where the database lives, from src/config (tests and tools may pass another database name). */
export interface DatabaseSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolSize: number;
  logging: boolean;
  /** Create the database when it does not exist (development and tests; production expects it). */
  createIfMissing: boolean;
}

export function databaseSettings(): DatabaseSettings {
  return {
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    poolSize: env.DB_POOL_SIZE,
    logging: env.DB_LOGGING,
    createIfMissing: env.NODE_ENV !== "production",
  };
}

/** The two servers the driver speaks to: TypeORM reads their catalogs (defaults, JSON columns) differently. */
export type ServerFlavor = "mysql" | "mariadb";

/** The database character set: every table is created in it, the pool talks it. */
const COLLATION = "utf8mb4_unicode_ci";

/**
 * mysql2 with every pooled connection switched to UTC before its first query: DATETIME columns, CURRENT_TIMESTAMP
 * defaults and the driver's `timezone: "Z"` all mean UTC, whatever the time zone of the database server.
 */
const utcDriver = {
  ...mysql,
  createPool(config: PoolOptions) {
    const pool = mysql.createPool(config);
    pool.on("connection", connection => connection.query("SET time_zone = '+00:00'"));
    return pool;
  },
};

/** Explains the connection failures a developer can fix (server down, credentials, missing database). */
function describeConnectionError(error: unknown, settings: DatabaseSettings): Error {
  const code = (error as { code?: string } | null)?.code ?? "";
  const target = `${settings.user}@${settings.host}:${settings.port}`;
  if (["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH"].includes(code)) {
    return new Error(
      `Cannot reach MySQL/MariaDB at ${settings.host}:${settings.port} (${code}). In development \`npm start\` ` +
        "starts a private database on that port; otherwise start your server or set DB_HOST / DB_PORT in .env.",
      { cause: error },
    );
  }
  if (code === "ER_ACCESS_DENIED_ERROR" || code === "ER_DBACCESS_DENIED_ERROR") {
    return new Error(`MySQL/MariaDB refused ${target}: check DB_USER / DB_PASSWORD in .env.`, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Connects to the server without a database: tells MySQL from MariaDB and creates the database (utf8mb4) when it is
 * missing and `createIfMissing` allows it.
 */
async function prepareServer(settings: DatabaseSettings): Promise<ServerFlavor> {
  let connection: Connection;
  try {
    connection = await mysqlPromise.createConnection({
      host: settings.host,
      port: settings.port,
      user: settings.user,
      password: settings.password,
      connectTimeout: 10_000,
    });
  } catch (error) {
    throw describeConnectionError(error, settings);
  }
  try {
    const [versionRows] = await connection.query<RowDataPacket[]>("SELECT VERSION() AS version");
    const flavor: ServerFlavor = /mariadb/i.test(String(versionRows[0]?.version)) ? "mariadb" : "mysql";
    const [schemaRows] = await connection.query<RowDataPacket[]>(
      "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
      [settings.database],
    );
    if (!schemaRows.length) {
      if (!settings.createIfMissing)
        throw new Error(`Database '${settings.database}' does not exist: create it (CHARACTER SET utf8mb4).`);
      await connection.query(`CREATE DATABASE IF NOT EXISTS ?? CHARACTER SET utf8mb4 COLLATE ${COLLATION}`, [
        settings.database,
      ]);
    }
    return flavor;
  } catch (error) {
    throw describeConnectionError(error, settings);
  } finally {
    await connection.end();
  }
}

function createDataSource(settings: DatabaseSettings, flavor: ServerFlavor): DataSource {
  return new DataSource({
    type: flavor,
    driver: utcDriver,
    host: settings.host,
    port: settings.port,
    username: settings.user,
    password: settings.password,
    database: settings.database,
    charset: COLLATION,
    timezone: "Z",
    entities,
    // The schema comes from ensureSchema (schema.ts), never from a silent synchronize.
    synchronize: false,
    logging: settings.logging,
    connectTimeout: 10_000,
    extra: { connectionLimit: settings.poolSize },
  });
}

let current: DataSource | null = null;

/**
 * Opens the pool (once): creates a missing database when allowed, then the tables of an empty database, and refuses a
 * database whose tables do not match the entities (see schema.ts).
 */
export async function initDatabase(settings: DatabaseSettings = databaseSettings()): Promise<DataSource> {
  if (current?.isInitialized) return current;
  const flavor = await prepareServer(settings);
  const source = createDataSource(settings, flavor);
  try {
    await source.initialize();
  } catch (error) {
    throw describeConnectionError(error, settings);
  }
  try {
    await ensureSchema(source, settings.database);
  } catch (error) {
    await source.destroy();
    throw error;
  }
  current = source;
  return source;
}

/** The open data source (after initDatabase). */
export function dataSource(): DataSource {
  if (!current?.isInitialized) throw new Error("Database not initialized");
  return current;
}

/** Closes the pool (shutdown, end of a test file). */
export async function closeDatabase(): Promise<void> {
  const source = current;
  current = null;
  if (source?.isInitialized) await source.destroy();
}
