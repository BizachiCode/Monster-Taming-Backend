import "./_setup.js";
import mysql from "mysql2/promise";
import { databaseSettings, initDatabase } from "../src/infrastructure/database/data-source.js";

/**
 * Starts a test file on a fresh database: drops the test database (TEST_DB_NAME, default monster_taming_test) and
 * boots it like the server does (created, then its tables from the entities). Close it with closeDatabase().
 */
export async function openTestDatabase() {
  const settings = databaseSettings();
  const connection = await mysql.createConnection({
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
  });
  try {
    await connection.query("DROP DATABASE IF EXISTS ??", [settings.database]);
  } finally {
    await connection.end();
  }
  return initDatabase(settings);
}
