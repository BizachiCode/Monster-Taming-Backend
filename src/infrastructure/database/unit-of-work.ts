import { AsyncLocalStorage } from "node:async_hooks";
import type { EntityManager } from "typeorm";
import { dataSource } from "./data-source.js";

/** The entity manager of the transaction open in this async context, if any. */
const openTransaction = new AsyncLocalStorage<EntityManager>();

/**
 * The entity manager repositories must use: the one of the open transaction (so a use case commits or rolls back as
 * a whole), or the shared one outside a transaction. A callback that outlives its transaction (a timer started inside
 * it) falls back to the shared manager instead of a released connection.
 */
export function db(): EntityManager {
  const manager = openTransaction.getStore();
  if (manager && !manager.queryRunner?.isReleased) return manager;
  return dataSource().manager;
}

/**
 * Transaction boundary of the application services: every repository called inside `work` joins it automatically.
 * Nested calls join the outer transaction. A throw inside `work` rolls everything back. READ COMMITTED: a read sees
 * what other transactions committed so far, and conditional updates and row locks decide the races.
 */
export function transaction<T>(work: () => Promise<T>): Promise<T> {
  if (openTransaction.getStore() && !openTransaction.getStore()?.queryRunner?.isReleased) return work();
  return dataSource().transaction("READ COMMITTED", manager => openTransaction.run(manager, work));
}

/** MySQL / MariaDB error number of a duplicate key in a unique index (ER_DUP_ENTRY). */
const DUPLICATE_ENTRY = 1062;

/** True when `error` is a unique index violation (a concurrent insert won). */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { errno?: unknown } | null)?.errno === DUPLICATE_ENTRY;
}
