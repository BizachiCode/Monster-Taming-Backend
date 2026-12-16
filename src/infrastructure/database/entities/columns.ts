import type { ColumnOptions } from "typeorm";

/**
 * A point in time: DATETIME(3) holding UTC (every pooled connection runs on time_zone +00:00, see data-source.ts),
 * read back as a Date.
 */
export const TIMESTAMP = { type: "datetime", precision: 3 } as const satisfies ColumnOptions;

/** Set by the database when the row is inserted. */
export const CREATED_AT = { ...TIMESTAMP, default: () => "CURRENT_TIMESTAMP(3)" } as const satisfies ColumnOptions;

/** Set by the database when the row is inserted, then on every update. */
export const UPDATED_AT = {
  ...CREATED_AT,
  onUpdate: "CURRENT_TIMESTAMP(3)",
} as const satisfies ColumnOptions;

/** A JSON document (MySQL JSON; MariaDB keeps it as LONGTEXT checked by JSON_VALID). Always written by the code. */
export const JSON_DOCUMENT = { type: "json" } as const satisfies ColumnOptions;

/** A server generated UUID (crypto.randomUUID), stored as text so MySQL and MariaDB agree on its type. */
export const UUID = { type: "char", length: 36 } as const satisfies ColumnOptions;
