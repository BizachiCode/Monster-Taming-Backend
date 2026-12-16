import type { Request, Response } from "express";
import { AppError } from "../errors/app-error.js";
import { logger } from "../logging/logger.js";

/** Answers a failed request: an {@link AppError} with its status and code, anything else as a logged SERVER_ERROR. */
export function sendError(res: Response, error: unknown): void {
  if (error instanceof AppError) {
    res.status(error.status).json({ error: error.code, ...error.extra });
    return;
  }
  logger.error("unhandled http error", error);
  res.status(500).json({ error: "SERVER_ERROR" });
}

/** Wraps an async route: its result is sent as JSON (`{ ok: true }` when empty), errors through {@link sendError}. */
export function jsonRoute(handler: (req: Request) => Promise<unknown> | unknown) {
  return (req: Request, res: Response): void => {
    Promise.resolve()
      .then(() => handler(req))
      .then(
        result => res.json(result ?? { ok: true }),
        error => sendError(res, error),
      );
  };
}
