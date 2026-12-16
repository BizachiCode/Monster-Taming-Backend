import type { NextFunction, Request, Response } from "express";
import { env } from "../../config/env.js";
import { Shared } from "../cluster/shared-store.js";
import { logger } from "../logging/logger.js";

/**
 * Fixed-window per-IP limiter for the REST endpoints (login brute force,
 * account spam). The counters live in the shared store, so with several server
 * processes behind a balancer the limit holds for the whole cluster (Redis).
 */
export function rateLimit(opts: { windowMs: number; max: number; key?: string }) {
  const max = Math.max(1, Math.floor(opts.max * env.HTTP_RATE_LIMIT_MULTIPLIER));
  const name = opts.key ?? "default";
  const ttl = Math.ceil(opts.windowMs / 1000) + 1;

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    const window = Math.floor(now / opts.windowMs);
    Shared.store.hit(`rl:${name}:${window}`, ip, ttl).then(
      count => {
        if (count > max) {
          res.setHeader("Retry-After", Math.ceil(((window + 1) * opts.windowMs - now) / 1000));
          res.status(429).json({ error: "RATE_LIMITED" });
          return;
        }
        next();
      },
      error => {
        // The store is down: let the request through rather than lock everybody out.
        logger.warn("rate limiter store failed", error);
        next();
      },
    );
  };
}
