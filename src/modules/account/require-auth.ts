import type { NextFunction, Request, Response } from "express";
import { sendError } from "../../shared/http/handler.js";
import { Revocation } from "./revocation.js";
import { verifyAccessToken, type AccessClaims } from "./tokens.js";

export type AuthedRequest = Request & { auth: AccessClaims };

const BEARER = "Bearer ";

/** Rejects requests without a valid, unrevoked access token; sets `req.auth` for the routes behind it. */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const claims = verifyAccessToken(header?.startsWith(BEARER) ? header.slice(BEARER.length) : null);
  if (!claims) {
    res.status(401).json({ error: "INVALID_TOKEN" });
    return;
  }
  // Signed-out devices and older token versions are refused at once (shared store).
  Revocation.isRevoked(claims).then(
    revoked => {
      if (revoked) {
        res.status(401).json({ error: "INVALID_TOKEN" });
        return;
      }
      (req as AuthedRequest).auth = claims;
      next();
    },
    error => sendError(res, error),
  );
}

/** The access token claims of a request that passed {@link requireAuth}. */
export const claimsOf = (req: Request): AccessClaims => (req as AuthedRequest).auth;
