import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError } from "../../../../shared/errors/app-error.js";
import { logger } from "../../../../shared/logging/logger.js";
import { AdminAuth, type AdminPrincipal } from "./auth.service.js";
import { requiredPermission } from "./permissions.js";

/**
 * THE authorization point of /admin, mounted before every operator route:
 *
 *   1. who is calling: the master key (X-Admin-Key or Bearer) -> root, or a staff session (X-Admin-Session) -> a
 *      staff principal; stored on req.adminPrincipal;
 *   2. what the route needs: requiredPermission(method, path), the table in permissions.ts (no rule = denied to
 *      staff accounts);
 *   3. allow, or answer 401 SESSION_EXPIRED / 403 FORBIDDEN / 403 PASSWORD_CHANGE_REQUIRED.
 *
 * Requests with NO credentials pass through untouched: page shells carry no data, and every JSON route answers 401
 * on its own (requirePrincipal).
 */
export const ADMIN_SESSION_HEADER = "x-admin-session";

declare module "express-serve-static-core" {
  interface Request {
    /** Set by adminAccessGuard once the caller is authenticated AND authorized for this route. */
    adminPrincipal?: AdminPrincipal;
  }
}

function readMasterKey(req: Request): string | undefined {
  const header = req.header("x-admin-key")?.trim();
  if (header) return header;
  const auth = req.header("authorization")?.trim() ?? "";
  return auth.startsWith("Bearer ") ? auth.slice(7).trim() || undefined : undefined;
}

export function adminAccessGuard(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    (async () => {
      const path = (req.originalUrl || req.url).split("?")[0];
      const key = readMasterKey(req);
      const sessionToken = req.header(ADMIN_SESSION_HEADER)?.trim();

      let principal: AdminPrincipal | null = null;
      if (key) {
        if (!AdminAuth.isMasterKey(key)) {
          res.status(401).json({ error: "UNAUTHORIZED" });
          return;
        }
        principal = AdminAuth.rootPrincipal();
      } else if (sessionToken) {
        principal = await AdminAuth.verifySession(sessionToken);
        if (!principal) {
          res.status(401).json({ error: "SESSION_EXPIRED" });
          return;
        }
      }
      if (!principal) {
        next();
        return;
      }
      if (principal.kind === "root") {
        req.adminPrincipal = principal;
        next();
        return;
      }
      const need = requiredPermission(req.method, path);
      if (need === "@any") {
        req.adminPrincipal = principal;
        next();
        return;
      }
      if (principal.mustChangePassword) {
        res.status(403).json({ error: "PASSWORD_CHANGE_REQUIRED" });
        return;
      }
      if (need === null || need === "@root" || !principal.permissions.has(need)) {
        res.status(403).json({ error: "FORBIDDEN", permission: need === "@root" ? "master-key" : need });
        return;
      }
      req.adminPrincipal = principal;
      next();
    })().catch(next);
  };
}

/** For JSON routes: answers 401 when the guard found no principal. */
export function requirePrincipal(req: Request, res: Response, next: NextFunction) {
  if (!req.adminPrincipal) {
    res.status(401).json({ error: "UNAUTHORIZED" });
    return;
  }
  next();
}

/** The caller of a guarded route (requirePrincipal ran before). */
export function principalOf(req: Request): AdminPrincipal {
  if (!req.adminPrincipal) throw new AppError("UNAUTHORIZED", 401);
  return req.adminPrincipal;
}

export const ipOf = (req: Request) => (req.ip || req.socket.remoteAddress || "unknown").slice(0, 64);

/**
 * Display label of the operator behind a write: the staff account, or the name a master-key user typed in the
 * panel (body `moderator`, display-only: the key is the credential).
 */
export function moderatorOf(req: Request): string {
  const principal = req.adminPrincipal;
  if (principal?.kind === "staff") return principal.displayName.slice(0, 64) || principal.username;
  const raw = typeof req.body?.moderator === "string" ? req.body.moderator : "";
  const clean = raw
    // eslint-disable-next-line no-control-regex -- strip control characters from a log / label field
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 64);
  return clean || "admin";
}

/** One audit entry per operator write: a log line and a row in admin_audit_log, with who did it. */
export function auditWrite(req: Request, action: string, target: string | null, detail: unknown): void {
  const principal = req.adminPrincipal;
  const moderator = moderatorOf(req);
  const body = detail && typeof detail === "object" ? { ...(detail as Record<string, unknown>) } : detail;
  if (body && typeof body === "object") delete (body as Record<string, unknown>).moderator;
  logger.info(
    `[admin] ${action} target=${target ?? "-"} by=${principal ? principal.username + "/" + principal.role : "?"} ` +
      `mod=${moderator} ${JSON.stringify(body ?? {})}`,
  );
  void AdminAuth.audit({
    actor: principal?.id ?? null,
    actorName: principal ? (principal.kind === "root" ? `master-key (${moderator})` : principal.username) : moderator,
    actorRole: principal?.role ?? "?",
    action,
    target,
    detail: body,
    ip: ipOf(req),
  });
}
