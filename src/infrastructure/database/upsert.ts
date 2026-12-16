import type { EntityTarget, ObjectLiteral, QueryDeepPartialEntity } from "typeorm";
import { db } from "./unit-of-work.js";

/**
 * INSERT … ON DUPLICATE KEY UPDATE: a row whose unique key (`keyColumns`) already exists gets every other column it
 * carries overwritten. The rows are written as they are (nothing is read back), in the open transaction if any.
 */
export async function upsertRows<Entity extends ObjectLiteral>(
  target: EntityTarget<Entity>,
  rows: QueryDeepPartialEntity<Entity>[],
  keyColumns: string[],
): Promise<void> {
  if (!rows.length) return;
  const overwritten = Object.keys(rows[0]).filter(column => !keyColumns.includes(column));
  await db()
    .createQueryBuilder()
    .insert()
    .into(target)
    .values(rows)
    .orUpdate(overwritten, keyColumns)
    .updateEntity(false)
    .execute();
}
