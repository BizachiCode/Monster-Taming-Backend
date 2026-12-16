import fs from "node:fs";
import path from "node:path";
import express, { type Request, type Response } from "express";
import { rateLimit } from "../../../shared/http/rate-limit.js";
import { logger } from "../../../shared/logging/logger.js";
import { adminRouter } from "../admin.routes.js";
import { adminAccessGuard } from "./auth/access-guard.js";
import { adminAuthRouter } from "./auth/auth.routes.js";
import { adminPanelApiRouter } from "./gm/gm.routes.js";
import { renderAdminGmHtml } from "./pages/gm.js";
import {
  renderAdminAntiCheatHtml,
  renderAdminChatHtml,
  renderAdminMailHtml,
  renderAdminReportsHtml,
} from "./pages/moderation.js";
import { renderAdminAuditHtml, renderAdminDashboardHtml, renderAdminServerHtml } from "./pages/overview.js";
import { renderAdminTeamHtml } from "./pages/team.js";
import { sendAdminPage } from "./ui/shell.js";

/** Page shells: HTML only (the sign-in and every fetch run client-side, each checked by its own route). */
const PAGES: [string, () => string][] = [
  ["/admin/dashboard", renderAdminDashboardHtml],
  ["/admin/gm", renderAdminGmHtml],
  ["/admin/moderation", renderAdminReportsHtml],
  ["/admin/anticheat", renderAdminAntiCheatHtml],
  ["/admin/chat", renderAdminChatHtml],
  ["/admin/mailbox", renderAdminMailHtml],
  ["/admin/system/server", renderAdminServerHtml],
  ["/admin/system/audit", renderAdminAuditHtml],
  ["/admin/team", renderAdminTeamHtml],
];

/**
 * Game art of the panel (icons/manifest.json + WebP files exported by the Unity editor into Server/admin-assets).
 * Public on purpose: <img> tags cannot send credentials, and it is the art every player has.
 */
const ASSETS_DIR = path.resolve("admin-assets");
const ASSET_FILE = /\.(webp|png|json)$/i;

/**
 * The operator panel (/admin): staff sign-in with roles, the pages, their JSON API and the operator REST API of
 * admin.routes.ts, all behind one access guard. Mounted only when ADMIN_API_KEY is set (it signs the sessions).
 */
export function adminPanel() {
  const router = express.Router();
  const pageLimiter = rateLimit({ windowMs: 60_000, max: 240, key: "admin-page" });
  const apiLimiter = rateLimit({ windowMs: 60_000, max: 1200, key: "admin-api" });

  router.use("/admin", adminAccessGuard());
  router.use(["/admin/api", "/admin/auth"], apiLimiter, (_req: Request, res: Response, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  router.use(adminAuthRouter());
  router.use(adminPanelApiRouter());

  for (const [pagePath, render] of PAGES)
    router.get(pagePath, pageLimiter, (req: Request, res: Response) => sendAdminPage(req, res, pagePath, render));
  router.get(["/admin", "/admin/"], (_req: Request, res: Response) => res.redirect(302, "/admin/dashboard"));

  if (!fs.existsSync(ASSETS_DIR)) logger.info(`admin panel: no ${ASSETS_DIR}, the panel shows placeholder icons`);
  router.use(
    "/admin-assets",
    rateLimit({ windowMs: 60_000, max: 3000, key: "admin-assets" }),
    (req: Request, res: Response, next) => {
      let file = "";
      try {
        file = decodeURIComponent(req.path || "");
      } catch {
        res.status(400).end();
        return;
      }
      if ((req.method !== "GET" && req.method !== "HEAD") || !ASSET_FILE.test(file) || /\.\.|\\|\0/.test(file)) {
        res.status(404).end();
        return;
      }
      next();
    },
    express.static(ASSETS_DIR, {
      index: false,
      redirect: false,
      dotfiles: "deny",
      fallthrough: false,
      maxAge: 7 * 24 * 3_600_000,
      setHeaders: (res, filePath) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (filePath.toLowerCase().endsWith(".json")) res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );

  router.use("/admin", adminRouter());
  return router;
}
