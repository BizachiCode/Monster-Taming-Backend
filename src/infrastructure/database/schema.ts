import { createHash } from "node:crypto";
import type { DataSource } from "typeorm";

/** How many of the pending statements a schema mismatch error shows. */
const SHOWN_DIFFERENCES = 5;

/** Table a CREATE TABLE / CREATE INDEX statement of the schema builder is about, or null for any other statement. */
function createdTable(query: string): string | null {
  const match = /^CREATE TABLE `([^`]+)`/.exec(query) ?? /^CREATE (?:UNIQUE )?INDEX `[^`]+` ON `([^`]+)`/.exec(query);
  return match ? match[1] : null;
}

/**
 * The TypeORM entities are the schema. An empty database receives every table on first boot, and a table added by a
 * template update (a new entity) is created on the next boot. Tables that already exist must match the entities
 * exactly, otherwise the server refuses to start instead of altering player data. A named lock (GET_LOCK) keeps
 * several processes booting at once from creating the tables twice.
 */
export async function ensureSchema(source: DataSource, database: string): Promise<void> {
  const lock = source.createQueryRunner();
  const name = "monster-taming-schema-" + createHash("sha256").update(database).digest("hex").slice(0, 32);
  await lock.connect();
  try {
    const rows = await lock.query("SELECT GET_LOCK(?, 60) AS acquired", [name]);
    if (Number(rows[0]?.acquired) !== 1) throw new Error("Timed out waiting for the schema lock of " + database);
    try {
      const tableNames = source.entityMetadatas.map(metadata => metadata.tableName);
      const present: { name: string }[] = await lock.query(
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?)",
        [database, tableNames],
      );
      if (present.length === 0) await source.synchronize();
      let pending = (await source.driver.createSchemaBuilder().log()).upQueries;
      // New tables only (never an ALTER of a table that holds data): created here.
      const missing = new Set(tableNames.filter(table => !present.some(row => row.name === table)));
      if (
        present.length &&
        pending.length &&
        pending.every(statement => missing.has(createdTable(statement.query) ?? ""))
      ) {
        for (const statement of pending) await lock.query(statement.query);
        pending = (await source.driver.createSchemaBuilder().log()).upQueries;
      }
      if (pending.length) {
        const shown = pending.slice(0, SHOWN_DIFFERENCES).map(statement => "  " + statement.query);
        throw new Error(
          `The tables of database '${database}' do not match the entities (${pending.length} difference(s)):\n` +
            shown.join("\n") +
            "\nThe server never alters existing tables: start on an empty database, or apply the change yourself.",
        );
      }
    } finally {
      await lock.query("SELECT RELEASE_LOCK(?)", [name]);
    }
  } finally {
    await lock.release();
  }
}
