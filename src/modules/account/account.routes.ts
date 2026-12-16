import express, { type Request } from "express";
import { jsonRoute } from "../../shared/http/handler.js";
import { rateLimit } from "../../shared/http/rate-limit.js";
import { AccountService } from "./account.service.js";
import { AuthService, type ClientMeta } from "./auth.service.js";
import { claimsOf, requireAuth } from "./require-auth.js";

const clientMeta = (req: Request): ClientMeta => ({ userAgent: req.get("user-agent") ?? null, ip: req.ip ?? null });

/** /auth: sign-in (email, guest, refresh) and the account self-service routes (each acts on the caller only). */
export function accountRouter() {
  const router = express.Router();
  const strict = rateLimit({ windowMs: 60_000, max: 10, key: "auth-strict" });
  const normal = rateLimit({ windowMs: 60_000, max: 30, key: "auth" });
  const body = (req: Request) => req.body ?? {};

  router.post(
    "/register",
    strict,
    jsonRoute(req => AuthService.register(body(req).email, body(req).password, clientMeta(req))),
  );
  router.post(
    "/login",
    strict,
    jsonRoute(req => AuthService.login(body(req).email, body(req).password, clientMeta(req))),
  );
  router.post(
    "/guest",
    normal,
    jsonRoute(req => AuthService.guest(body(req).deviceId, clientMeta(req))),
  );
  router.post(
    "/refresh",
    normal,
    jsonRoute(req => AuthService.refresh(body(req).refreshToken, clientMeta(req))),
  );
  router.post(
    "/link",
    strict,
    requireAuth,
    jsonRoute(req => AuthService.linkEmail(claimsOf(req).sub, body(req).email, body(req).password, clientMeta(req))),
  );
  router.post(
    "/logout",
    normal,
    jsonRoute(async req => {
      await AuthService.logout(body(req).refreshToken);
      return { ok: true };
    }),
  );

  router.get(
    "/account",
    normal,
    requireAuth,
    jsonRoute(req => AccountService.me(claimsOf(req).sub)),
  );
  router.post(
    "/password/change",
    strict,
    requireAuth,
    jsonRoute(req =>
      AccountService.changePassword(claimsOf(req), body(req).currentPassword, body(req).newPassword, clientMeta(req)),
    ),
  );
  router.post(
    "/email/change",
    strict,
    requireAuth,
    jsonRoute(req => AccountService.changeEmail(claimsOf(req), body(req).password, body(req).email)),
  );
  router.post(
    "/email/verify/request",
    strict,
    requireAuth,
    jsonRoute(req => AccountService.requestVerification(claimsOf(req).sub)),
  );
  router.post(
    "/email/verify",
    strict,
    requireAuth,
    jsonRoute(req => AccountService.verifyEmail(claimsOf(req).sub, body(req).code)),
  );
  router.post(
    "/password/forgot",
    strict,
    jsonRoute(req => AccountService.forgotPassword(body(req).email)),
  );
  router.post(
    "/password/reset",
    strict,
    jsonRoute(req => AccountService.resetPassword(body(req).email, body(req).code, body(req).newPassword)),
  );
  router.get(
    "/sessions",
    normal,
    requireAuth,
    jsonRoute(async req => ({ sessions: await AccountService.sessions(claimsOf(req)) })),
  );
  router.post(
    "/sessions/revoke",
    normal,
    requireAuth,
    jsonRoute(req => AccountService.revokeSession(claimsOf(req), body(req).id)),
  );
  router.post(
    "/logout-all",
    strict,
    requireAuth,
    jsonRoute(req => AccountService.logoutAll(claimsOf(req).sub)),
  );
  router.post(
    "/account/delete",
    strict,
    requireAuth,
    jsonRoute(req => AccountService.requestDeletion(claimsOf(req), body(req))),
  );
  return router;
}
