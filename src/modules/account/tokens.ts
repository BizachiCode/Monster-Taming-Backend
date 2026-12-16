import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";

export interface AccessClaims {
  sub: number;
  ver: number;
  guest: boolean;
  /** Refresh token row of this login ("current session" in the session list). */
  sid?: number;
}

export function signAccessToken(claims: AccessClaims): string {
  return jwt.sign({ ver: claims.ver, guest: claims.guest, sid: claims.sid ?? 0, typ: "access" }, env.JWT_SECRET, {
    subject: String(claims.sub),
    expiresIn: env.JWT_ACCESS_TTL_SECONDS,
    algorithm: "HS256",
  });
}

/** Returns the claims, or null for anything invalid/expired. Never throws. */
export function verifyAccessToken(token: string | undefined | null): AccessClaims | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    if (payload.typ !== "access" || !payload.sub) return null;
    const sub = Number(payload.sub);
    if (!Number.isInteger(sub) || sub <= 0) return null;
    return { sub, ver: Number(payload.ver ?? 0), guest: !!payload.guest, sid: Number(payload.sid ?? 0) };
  } catch {
    return null;
  }
}

export function newRefreshToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(48).toString("base64url");
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
