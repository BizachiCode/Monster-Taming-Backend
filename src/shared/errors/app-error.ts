/**
 * An expected failure with a stable code: a refused request, not a server fault. The HTTP layer answers it with its
 * status and `{ error: code, ...extra }` without logging it; the world room answers `{ ok: false, reason: code }`.
 * Any other thrown value is a fault, logged and answered SERVER_ERROR. `message` is the code, so tests and logs can
 * match on it.
 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    /** HTTP status of the failure. */
    readonly status = 400,
    /** Extra fields for the client (ban reason, retry date…); never internals such as SQL or stack traces. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = "AppError";
  }
}

/** True for an {@link AppError}, optionally with the given code. */
export function isAppError(error: unknown, code?: string): error is AppError {
  return error instanceof AppError && (code === undefined || error.code === code);
}
