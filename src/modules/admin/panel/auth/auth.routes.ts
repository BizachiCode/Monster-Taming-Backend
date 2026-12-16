import express, { type Request } from "express";
import { z } from "zod";
import { AppError } from "../../../../shared/errors/app-error.js";
import { jsonRoute, sendError } from "../../../../shared/http/handler.js";
import { rateLimit } from "../../../../shared/http/rate-limit.js";
import { ipOf, principalOf, requirePrincipal } from "./access-guard.js";
import { AdminAuth, PASSWORD_MIN } from "./auth.service.js";
import {
  ADMIN_ROLES,
  EDITABLE_ROLES,
  PERMISSION_GROUPS,
  ROLE_INFO,
  type AdminRole,
  type EditableRole,
} from "./permissions.js";

/**
 * Staff sign-in and team management of the operator panel.
 *
 *   POST /admin/auth/login              { username, password } -> { token, expiresAt, me }
 *   GET  /admin/auth/me                 -> { me }   (session or master key)
 *   POST /admin/auth/password           { current, next } -> { token, expiresAt, me }
 *   POST /admin/auth/logout             -> audit only (the client drops the token)
 *   POST /admin/auth/logout-everywhere  -> revokes every session of the caller
 *   GET/PUT /admin/auth/prefs           -> personal panel preferences (card layout per page)
 *
 *   GET    /admin/api/team                          accounts + role matrix + catalog
 *   POST   /admin/api/team/accounts                 create (the temporary password is returned ONCE)
 *   PUT    /admin/api/team/accounts/:id             displayName / email / role / overrides
 *   POST   /admin/api/team/accounts/:id/lock        { locked, reason? }
 *   POST   /admin/api/team/accounts/:id/reset-password
 *   POST   /admin/api/team/accounts/:id/revoke-sessions
 *   DELETE /admin/api/team/accounts/:id
 *   PUT    /admin/api/team/roles/:role              { permissions: string[] }
 *   POST   /admin/api/team/roles/:role/reset
 *   POST   /admin/api/team/lock-all                 { reason? }  (emergency)
 *   GET    /admin/api/audit                         ?limit&beforeId&actorId&action&target
 *
 * Permissions are enforced by the access guard (team.manage for /api/team/*, audit.view for the audit, any signed-in
 * principal for /auth/*); the handlers only validate input.
 */

const roleSchema = z.enum(ADMIN_ROLES as [AdminRole, ...AdminRole[]]);
const editableRoleSchema = z.enum(EDITABLE_ROLES as [EditableRole, ...EditableRole[]]);
const permList = z.array(z.string().max(48)).max(100);
const emailSchema = z
  .union([z.email().max(120), z.literal("")])
  .nullable()
  .optional();

const createSchema = z.object({
  username: z.string().trim().min(3).max(48),
  displayName: z.string().trim().max(64).optional(),
  email: emailSchema,
  role: roleSchema,
  password: z.string().min(PASSWORD_MIN).max(200).optional(),
});
const updateSchema = z.object({
  displayName: z.string().trim().max(64).optional(),
  email: emailSchema,
  role: roleSchema.optional(),
  overrides: z.object({ allow: permList.optional(), deny: permList.optional() }).optional(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new AppError("VALIDATION_ERROR");
  return parsed.data;
}

function idParam(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("INVALID_ID");
  return id;
}

const num = (value: unknown) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};

export function adminAuthRouter() {
  const router = express.Router();
  const loginLimiter = rateLimit({ windowMs: 60_000, max: 10, key: "admin-login" });

  // ── sign-in ──
  router.post("/admin/auth/login", loginLimiter, (req, res) => {
    const { username, password } = req.body ?? {};
    res.setHeader("Cache-Control", "no-store");
    if (typeof username !== "string" || typeof password !== "string") {
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
    AdminAuth.login(username, password, ipOf(req)).then(
      result => res.json(result),
      error => sendError(res, error),
    );
  });

  router.use("/admin/auth", (req, res, next) => (req.path === "/logout" ? next() : requirePrincipal(req, res, next)));
  router.get(
    "/admin/auth/me",
    jsonRoute(req => ({ me: AdminAuth.describe(principalOf(req)) })),
  );
  router.post(
    "/admin/auth/password",
    loginLimiter,
    jsonRoute(req => {
      const { current, next } = req.body ?? {};
      return AdminAuth.changeOwnPassword(principalOf(req), String(current ?? ""), String(next ?? ""), ipOf(req));
    }),
  );
  router.post(
    "/admin/auth/logout",
    jsonRoute(async req => {
      const principal = req.adminPrincipal;
      if (principal)
        await AdminAuth.audit({
          actor: principal.id,
          actorName: principal.username,
          actorRole: principal.role,
          action: "auth.logout",
          target: null,
          detail: null,
          ip: ipOf(req),
        });
      return { ok: true };
    }),
  );
  router.post(
    "/admin/auth/logout-everywhere",
    jsonRoute(async req => {
      const principal = principalOf(req);
      if (principal.kind !== "staff") throw new AppError("ROOT_HAS_NO_SESSIONS");
      await AdminAuth.revokeSessions(principal.id, principal, ipOf(req));
      return { ok: true };
    }),
  );
  router.get(
    "/admin/auth/prefs",
    jsonRoute(async req => ({ prefs: await AdminAuth.getPrefs(principalOf(req)) })),
  );
  router.put(
    "/admin/auth/prefs",
    jsonRoute(async req => {
      await AdminAuth.setPrefs(principalOf(req), req.body?.prefs);
      return { ok: true };
    }),
  );

  // ── team ──
  router.use("/admin/api/team", requirePrincipal);
  router.get(
    "/admin/api/team",
    jsonRoute(async () => {
      const [accounts, matrix] = await Promise.all([AdminAuth.listAccounts(), AdminAuth.getRoleMatrix(true)]);
      return {
        accounts,
        matrix,
        roles: ADMIN_ROLES.map(role => ({ key: role, ...ROLE_INFO[role] })),
        groups: PERMISSION_GROUPS,
        ...AdminAuth.catalog(),
      };
    }),
  );
  router.post(
    "/admin/api/team/accounts",
    jsonRoute(req => {
      const body = parse(createSchema, req.body);
      return AdminAuth.createAccount(
        { ...body, email: body.email || null, displayName: body.displayName || body.username },
        principalOf(req),
        ipOf(req),
      );
    }),
  );
  router.put(
    "/admin/api/team/accounts/:id",
    jsonRoute(async req => {
      const body = parse(updateSchema, req.body);
      return {
        account: await AdminAuth.updateAccount(
          idParam(req),
          {
            ...body,
            email: body.email === undefined ? undefined : body.email || null,
            overrides: body.overrides
              ? { allow: body.overrides.allow ?? [], deny: body.overrides.deny ?? [] }
              : undefined,
          },
          principalOf(req),
          ipOf(req),
        ),
      };
    }),
  );
  router.post(
    "/admin/api/team/accounts/:id/lock",
    jsonRoute(async req => {
      const locked = req.body?.locked === true;
      const reason = typeof req.body?.reason === "string" ? req.body.reason : null;
      return { account: await AdminAuth.setLocked(idParam(req), locked, reason, principalOf(req), ipOf(req)) };
    }),
  );
  router.post(
    "/admin/api/team/accounts/:id/reset-password",
    jsonRoute(req => AdminAuth.resetPassword(idParam(req), principalOf(req), ipOf(req))),
  );
  router.post(
    "/admin/api/team/accounts/:id/revoke-sessions",
    jsonRoute(async req => {
      await AdminAuth.revokeSessions(idParam(req), principalOf(req), ipOf(req));
      return { ok: true };
    }),
  );
  router.delete(
    "/admin/api/team/accounts/:id",
    jsonRoute(async req => {
      await AdminAuth.deleteAccount(idParam(req), principalOf(req), ipOf(req));
      return { ok: true };
    }),
  );
  router.put(
    "/admin/api/team/roles/:role",
    jsonRoute(async req => {
      const role = parse(editableRoleSchema, req.params.role);
      const permissions = parse(permList, req.body?.permissions ?? []);
      return { matrix: await AdminAuth.setRolePermissions(role, permissions, principalOf(req), ipOf(req)) };
    }),
  );
  router.post(
    "/admin/api/team/roles/:role/reset",
    jsonRoute(async req => {
      const role = parse(editableRoleSchema, req.params.role);
      return { matrix: await AdminAuth.resetRolePermissions(role, principalOf(req), ipOf(req)) };
    }),
  );
  router.post(
    "/admin/api/team/lock-all",
    jsonRoute(async req => {
      const reason = typeof req.body?.reason === "string" ? req.body.reason : null;
      return { locked: await AdminAuth.lockAllStaff(reason, principalOf(req), ipOf(req)) };
    }),
  );

  // ── audit ──
  router.get(
    "/admin/api/audit",
    requirePrincipal,
    jsonRoute(async req => ({
      entries: await AdminAuth.listAudit({
        limit: num(req.query.limit),
        beforeId: num(req.query.beforeId),
        actorId: num(req.query.actorId),
        action: typeof req.query.action === "string" && req.query.action ? req.query.action.slice(0, 64) : undefined,
        target: typeof req.query.target === "string" && req.query.target ? req.query.target.slice(0, 128) : undefined,
      }),
    })),
  );
  return router;
}
