import express, { type NextFunction, type Request, type Response } from "express";
import { jsonRoute } from "../../shared/http/handler.js";
import { rateLimit } from "../../shared/http/rate-limit.js";
import { auditWrite, requirePrincipal } from "./panel/auth/access-guard.js";
import { AdminService } from "./admin.service.js";

const MAX_PAGE = 200;
const DEFAULT_PAGE = 50;

const pageSize = (raw: unknown) => Math.min(MAX_PAGE, Math.max(1, Number(raw ?? DEFAULT_PAGE) || DEFAULT_PAGE));

/** Every write of the operator API goes to the audit log (who: the master key or the staff account). */
function auditApiCall(req: Request, _res: Response, next: NextFunction) {
  if (req.method !== "GET") {
    const body = req.body ?? {};
    const target =
      body.accountId !== undefined ? "#" + body.accountId : body.characterName ? String(body.characterName) : null;
    auditWrite(req, "api" + req.path.replace(/\//g, "."), target, body);
  }
  next();
}

/**
 * Operator REST API for scripts (disabled unless ADMIN_API_KEY is set). Authorized by the panel's access guard: the
 * master key in X-Admin-Key, or a staff session with the route's permission (panel/auth/permissions.ts). Every write
 * is audited.
 *   GET  /admin/players?name=…            lookup
 *   POST /admin/ban     {accountId|characterName, reason, hours?}   (hours omitted = permanent)
 *   POST /admin/unban   {accountId|characterName}
 *   POST /admin/kick    {accountId|characterName, reason?}
 *   POST /admin/grant   {accountId|characterName, gold?, items?: [{itemId, quantity}]}
 *   POST /admin/mail    {characterName, subject, body?, from?, gold?, items?}
 *   GET  /admin/cheat-reports?accountId=…&limit=50
 *   POST /admin/mute    {accountId|characterName, minutes, reason?}  (applies live, any process)
 *   POST /admin/unmute  {accountId|characterName}
 *   GET  /admin/reports?status=open&limit=50   player reports (with the reported chat lines)
 *   POST /admin/reports/resolve {id, resolution, muteMinutes?, banHours?}
 */
export function adminRouter() {
  const router = express.Router();
  // Only the routes below: the panel's pages and JSON API live under /admin too (panel/panel.ts).
  const guard = [rateLimit({ windowMs: 60_000, max: 120, key: "admin" }), requirePrincipal, auditApiCall];
  const body = (req: Request) => req.body ?? {};

  router.get(
    "/players",
    ...guard,
    jsonRoute(req => AdminService.findPlayers(String(req.query.name ?? ""))),
  );
  router.post(
    "/ban",
    ...guard,
    jsonRoute(req => AdminService.ban(body(req), body(req).reason, body(req).hours)),
  );
  router.post(
    "/unban",
    ...guard,
    jsonRoute(req => AdminService.unban(body(req))),
  );
  router.post(
    "/kick",
    ...guard,
    jsonRoute(req => AdminService.kick(body(req), body(req).reason)),
  );
  router.post(
    "/grant",
    ...guard,
    jsonRoute(req => AdminService.grant(body(req), body(req).gold, body(req).items)),
  );
  router.post(
    "/mail",
    ...guard,
    jsonRoute(req => AdminService.mail(body(req))),
  );
  router.post(
    "/mute",
    ...guard,
    jsonRoute(req => AdminService.mute(body(req), body(req).minutes, body(req).reason)),
  );
  router.post(
    "/unmute",
    ...guard,
    jsonRoute(req => AdminService.unmute(body(req))),
  );
  router.get(
    "/reports",
    ...guard,
    jsonRoute(req =>
      AdminService.reports(req.query.status === "resolved" ? "resolved" : "open", pageSize(req.query.limit)),
    ),
  );
  router.post(
    "/reports/resolve",
    ...guard,
    jsonRoute(req =>
      AdminService.resolveReport(body(req).id, body(req).resolution, body(req).muteMinutes, body(req).banHours),
    ),
  );
  router.get(
    "/cheat-reports",
    ...guard,
    jsonRoute(req =>
      AdminService.cheatReports(req.query.accountId ? Number(req.query.accountId) : null, pageSize(req.query.limit)),
    ),
  );
  return router;
}
