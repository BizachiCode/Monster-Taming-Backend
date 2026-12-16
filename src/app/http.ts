import express, { type Application } from "express";
import { env } from "../config/env.js";
import { accountRouter } from "../modules/account/account.routes.js";
import { adminPanel } from "../modules/admin/panel/panel.js";
import { httpModulesRouter } from "../modules/extensions/http-module.js";
import { iapRouter } from "../modules/iap/iap.routes.js";
import { playerRouter } from "../modules/player/player.routes.js";
import { OnlineRegistry, PROCESS_ID } from "../modules/presence/online-registry.js";

/** Mounts the middleware and the REST routers, in order, on the Express app Colyseus serves. */
export function configureHttp(app: Application) {
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  // Before the 16 kB body parser: store receipts are bigger (the router parses its own bodies).
  app.use("/api/iap", iapRouter());
  app.use(express.json({ limit: "16kb" }));
  app.use("/auth", accountRouter());
  app.use("/api/m", httpModulesRouter());
  app.use("/api", playerRouter());
  // Operator panel (/admin pages, staff sign-in) and the operator REST API.
  if (env.ADMIN_API_KEY) app.use(adminPanel());
  app.get("/health", async (_req, res) => {
    res.json({
      ok: true,
      process: PROCESS_ID,
      online: OnlineRegistry.localCount(),
      onlineCluster: await OnlineRegistry.globalCount(),
      env: env.NODE_ENV,
    });
  });
}
