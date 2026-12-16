import express, { type Request, type Response } from "express";
import { claimsOf, requireAuth } from "../account/require-auth.js";
import { jsonRoute } from "../../shared/http/handler.js";
import { rateLimit } from "../../shared/http/rate-limit.js";
import { gameData } from "../../config/catalog.js";

export interface HttpModuleContext {
  /** Signed-in account of the request (every route of a module requires a valid access token). */
  accountId(req: Request): number;
  /** Wraps an async handler: its result is sent as JSON, errors as { error } (no internals leak). */
  json(fn: (req: Request) => Promise<unknown> | unknown): (req: Request, res: Response) => void;
  /** config.modules[<name>] ({} when absent). */
  config(): Record<string, unknown>;
}

/**
 * REST routes of a game module (menus, web pages, tools): mounted at /api/m/<name>/…
 * behind the access token, a per-IP rate limit, and config.modules.<name>.enabled.
 *
 *   registerHttpModule({ name: "killStreak", setup(r, ctx) { r.get("/top", ctx.json(() => …)); } });
 */
export interface HttpModule {
  name: string;
  setup(router: express.Router, ctx: HttpModuleContext): void;
  /** Requests per minute per IP (default 60). */
  rateLimitPerMinute?: number;
}

const registry = new Map<string, HttpModule>();

export function registerHttpModule(module: HttpModule) {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(module.name))
    throw new Error(`http module name '${module.name}' is invalid`);
  if (registry.has(module.name)) throw new Error(`http module '${module.name}' is registered twice`);
  registry.set(module.name, module);
}

/** Router with every registered module (mounted at /api/m by app.config.ts). */
export function httpModulesRouter() {
  const root = express.Router();
  for (const module of registry.values()) {
    const config = () => (gameData().config.modules[module.name] ?? {}) as Record<string, unknown>;
    const router = express.Router();
    router.use(rateLimit({ windowMs: 60_000, max: module.rateLimitPerMinute ?? 60, key: `m:${module.name}` }));
    router.use((_req, res, next) => {
      if (config().enabled === false) {
        res.status(404).json({ error: "MODULE_DISABLED" });
        return;
      }
      next();
    });
    router.use(requireAuth);
    module.setup(router, {
      accountId: req => claimsOf(req).sub,
      json: handler => jsonRoute(handler),
      config,
    });
    root.use(`/${module.name}`, router);
  }
  return root;
}
